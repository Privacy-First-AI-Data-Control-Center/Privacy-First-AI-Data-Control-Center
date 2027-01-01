import Fastify, {
  type FastifyError,
  type FastifyInstance,
  type FastifyServerOptions,
} from 'fastify';
import { AgentAuthService } from '../backend/agent-auth.service.js';
import { BackendClient } from '../backend/backend-client.js';
import { ConfigService, getConfigService } from '../config/config.service.js';
import { resolveLocalDeviceId } from '../config/device-identity.js';
import { ClaudeCodeHookHandler } from '../connectors/claude-code/hook-handler.js';
import { EventNormalizer } from '../events/event-normalizer.js';
import { EventProcessor } from '../events/event-processor.js';
import { HealthService } from '../health/health.service.js';
import { PolicyEngineService } from '../policy/policy-engine.service.js';
import { QueueService } from '../queue/queue.service.js';
import {
  InMemoryKeyProvider,
  OsCredentialKeyProvider,
} from '../security/key-provider.js';
import { RedactionService } from '../security/redaction.service.js';
import { registerClaudeCodeRoute } from './routes/claude-code.route.js';
import { createWebhookAuthPreHandler } from '../security/webhook-auth.js';
import { registerHealthRoute } from './routes/health.route.js';

export interface BuildServerOptions {
  configService?: ConfigService;
  healthService?: HealthService;
  queueService?: QueueService;
  eventProcessor?: EventProcessor;
  hookHandler?: ClaudeCodeHookHandler;
  policyEngine?: PolicyEngineService;
  loggerStream?: NodeJS.WritableStream;
}

export async function buildServer(
  options: BuildServerOptions = {},
): Promise<FastifyInstance> {
  const config = options.configService ?? getConfigService();
  const resolvedDeviceId = resolveLocalDeviceId(config.agentDeviceId);

  const dbPath = config.isTest ? ':memory:' : config.sqliteDbPath;
  const queueService =
    options.queueService ??
    new QueueService({
      dbPath,
      keyProvider:
        dbPath === ':memory:' || config.isTest
          ? new InMemoryKeyProvider()
          : new OsCredentialKeyProvider(),
      installationId: resolvedDeviceId,
      maxCapacity: config.queueMaxCapacity,
    });

  const healthService =
    options.healthService ??
    new HealthService({
      version: '1.0.0',
      getQueueStats: () => queueService.getStats(),
    });

  const eventProcessor =
    options.eventProcessor ??
    new EventProcessor({
      redactionService: new RedactionService(),
      eventNormalizer: new EventNormalizer({
        deviceId: resolvedDeviceId,
      }),
      queueService,
    });

  const hookHandler =
    options.hookHandler ??
    new ClaudeCodeHookHandler({
      eventProcessor,
    });

  const loggerOptions: FastifyServerOptions['logger'] =
    config.logLevel === 'silent' && !options.loggerStream
      ? false
      : {
          level: config.logLevel === 'silent' ? 'info' : config.logLevel,
          ...(options.loggerStream ? { stream: options.loggerStream } : {}),
          redact: {
            paths: [
              'req.headers.authorization',
              'req.headers["x-webhook-token"]',
              'req.headers["x-agent-token"]',
              'req.body',
              'body',
              'headers.authorization',
              'headers["x-webhook-token"]',
              'headers["x-agent-token"]',
              '*.password',
              '*.secret',
              '*.token',
              '*.matchedValue',
              '*.tool_input',
            ],
            censor: '[REDACTED]',
          },
        };

  const server = Fastify({
    logger: loggerOptions,
    bodyLimit: config.maxBodyBytes,
  });

  server.addHook('onSend', async (request, reply, payload) => {
    reply.header('x-request-id', request.id);
    reply.header('x-content-type-options', 'nosniff');
    reply.header('cache-control', 'no-store');
    return payload;
  });

  const agentAuthService = new AgentAuthService({
    deviceId: resolvedDeviceId,
    credentialToken: config.agentCredentialToken,
  });

  const resolvedHealthService =
    options.healthService ??
    new HealthService({
      version: '1.0.0',
      getQueueStats: () => queueService.getStats(),
      getEnrollmentState: () => agentAuthService.getEnrollmentState(),
    });

  const backendClient = new BackendClient({
    baseUrl: config.backendBaseUrl,
    agentAuthService,
    workspaceId: config.agentWorkspaceId,
    timeoutMs: config.backendTimeoutMs,
  });

  const policyEngine =
    options.policyEngine ??
    new PolicyEngineService({
      backendClient,
    });

  let isFlushing = false;
  let flushTimer: NodeJS.Timeout | null = null;
  let policySyncTimer: NodeJS.Timeout | null = null;

  const triggerPolicySync = async (): Promise<void> => {
    try {
      const outcome = await policyEngine.syncFromBackend();
      if (outcome.ok) {
        server.log.info(
          { activePolicies: outcome.total },
          'Synced active privacy policies from NestJS backend',
        );
      } else {
        server.log.warn(
          { error: outcome.errorMessage },
          'Could not sync active policies from NestJS backend (using cached policies)',
        );
      }
    } catch (err) {
      server.log.warn({ err }, 'Policy sync failed');
    }
  };

  const triggerBackgroundFlush = async (): Promise<void> => {
    if (isFlushing) return;
    const stats = queueService.getStats();
    if (stats.pendingCount === 0) return;

    isFlushing = true;
    try {
      const outcome = await backendClient.flushPendingQueueBatch(queueService, 20);
      if (outcome.deliveredCount > 0) {
        server.log.info(
          { delivered: outcome.deliveredCount, remaining: queueService.getStats().pendingCount },
          'Flushed queued events to NestJS backend (Supabase)',
        );
      }
    } catch (err) {
      server.log.warn({ err }, 'Background queue flush failed');
    } finally {
      isFlushing = false;
    }
  };

  if (!config.isTest) {
    void triggerPolicySync();
    policySyncTimer = setInterval(() => {
      void triggerPolicySync();
    }, 15000);
    policySyncTimer.unref();

    flushTimer = setInterval(() => {
      void triggerBackgroundFlush();
    }, 5000);
    flushTimer.unref();
  }

  server.addHook('onClose', async () => {
    if (policySyncTimer) {
      clearInterval(policySyncTimer);
    }
    if (flushTimer) {
      clearInterval(flushTimer);
    }
    queueService.close();
  });

  server.setErrorHandler(async (error: FastifyError, request, reply) => {
    if (error.code === 'FST_ERR_CTP_BODY_TOO_LARGE' || error.statusCode === 413) {
      request.log.warn(
        { requestId: request.id, maxBodyBytes: config.maxBodyBytes, errorCode: 'PAYLOAD_TOO_LARGE' },
        'Rejected oversized request payload',
      );
      return reply.code(413).send({
        status: 'error',
        error: 'PAYLOAD_TOO_LARGE',
        message: `Request body exceeds maximum allowed size of ${config.maxBodyBytes} bytes.`,
      });
    }

    if (
      error.code === 'FST_ERR_CTP_INVALID_JSON_BODY' ||
      error.code === 'FST_ERR_CTP_EMPTY_JSON_BODY' ||
      error.code === 'FST_ERR_CTP_INVALID_MEDIA_TYPE'
    ) {
      return reply.code(400).send({
        status: 'error',
        error: 'INVALID_JSON_REQUEST',
        message: 'Request must contain a valid application/json body.',
      });
    }

    request.log.error(
      {
        requestId: request.id,
        errorCode: error.code ?? 'INTERNAL_SERVER_ERROR',
        statusCode: error.statusCode ?? 500,
      },
      'Unhandled server error',
    );
    return reply.code(error.statusCode ?? 500).send({
      status: 'error',
      error: 'INTERNAL_SERVER_ERROR',
      message: 'An unexpected error occurred.',
    });
  });

  const requireToken = createWebhookAuthPreHandler(config.localWebhookToken);
  await registerHealthRoute(server, {
    requireToken,
    healthService: options.healthService ?? resolvedHealthService ?? healthService,
    queueService,
  });
  await registerClaudeCodeRoute(server, {
    configService: config,
    hookHandler,
    policyEngine,
  });

  const lockState = queueService.getLockState();
  if (lockState.state === 'LOCKED') {
    server.log.error(
      { reason: lockState.reason },
      'Encrypted local SQLite queue is LOCKED — hook events cannot be enqueued or synced until OS credential storage is unlocked',
    );
  }
  if (!agentAuthService.isAuthenticated()) {
    server.log.warn(
      { enrollmentState: agentAuthService.getEnrollmentState(), backendBaseUrl: config.backendBaseUrl },
      'Local agent is UNENROLLED — events are queued locally on disk until AGENT_CREDENTIAL_TOKEN is configured or POST /enroll (with x-webhook-token) completes',
    );
  }
  server.get('/policies', { preHandler: requireToken }, async () => policyEngine.getCachedPolicies());
  server.post('/policies/sync', { preHandler: requireToken }, async () => {
    const result = await policyEngine.syncFromBackend();
    return {
      ...result,
      ...policyEngine.getCachedPolicies(),
    };
  });
  server.post('/sync', { preHandler: requireToken }, async () => {
    const flushResult = await backendClient.flushPendingQueueBatch(queueService, 50);
    return {
      ...flushResult,
      enrollmentState: agentAuthService.getEnrollmentState(),
      queue: queueService.getStats(),
    };
  });

  server.post('/enroll', { preHandler: requireToken }, async (request, reply) => {
    const body = (request.body ?? {}) as {
      enrollmentToken?: string;
      deviceName?: string;
      installationId?: string;
      deviceId?: number;
    };
    const enrollmentToken = typeof body.enrollmentToken === 'string' ? body.enrollmentToken.trim() : '';
    if (!enrollmentToken) {
      return reply.code(400).send({
        status: 'error',
        error: 'INVALID_ENROLLMENT_REQUEST',
        message: 'enrollmentToken is required.',
      });
    }
    const result = await backendClient.completeEnrollment({
      enrollmentToken,
      deviceName: body.deviceName?.trim() || resolvedDeviceId,
      agentVersion: '1.0.0',
      installationId: body.installationId?.trim() || `agent-${resolvedDeviceId}`,
    });
    if (!result.ok) {
      return reply.code(result.statusCode || 502).send(
        result.data ?? {
          status: 'error',
          error: 'ENROLLMENT_FAILED',
          message: result.errorMessage ?? 'Backend enrollment failed.',
        },
      );
    }
    void triggerPolicySync();
    void triggerBackgroundFlush();
    return reply.code(200).send({
      status: 'enrolled',
      enrollmentState: agentAuthService.getEnrollmentState(),
      deviceId: agentAuthService.getDeviceId(),
      note: 'Save the issued agentCredential to AGENT_CREDENTIAL_TOKEN in local-agent/.env for persistence across restarts.',
      backendResponse: result.data,
    });
  });

  return server;
}
