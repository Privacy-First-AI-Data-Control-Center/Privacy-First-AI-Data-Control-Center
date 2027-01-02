import { createHash } from 'node:crypto';
import type { ConnectorCapabilityOverrides } from '../policy/connector-capabilities.js';
import { SnapshotStore } from '../policy/snapshot-store.js';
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
  type KeyProvider,
  InMemoryKeyProvider,
  OsCredentialKeyProvider,
} from '../security/key-provider.js';
import { RedactionService } from '../security/redaction.service.js';
import { registerClaudeCodeRoute } from './routes/claude-code.route.js';
import { createWebhookAuthPreHandler } from '../security/webhook-auth.js';
import { registerHealthRoute } from './routes/health.route.js';

import { ProtectedProject } from '../policy/protected-project.js';
import type {ActivityScanner} from '../events/model-audit.js';
export interface BuildServerOptions {
  protectedRoot?:string;
  selective?:boolean;
  vault?:import('../policy/private-view.js').TokenSink;
  strictWrites?: boolean;
  activityScanner?:ActivityScanner;
  connectorCapabilities?: ConnectorCapabilityOverrides;
  keyProvider?: KeyProvider;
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

  const managed = Boolean(config.agentCredentialToken || config.agentWorkspaceId);

  if ((options.strictWrites || options.protectedRoot !== undefined) && !managed) throw Error('Strict writes require a managed agent');
  if(options.selective && !options.protectedRoot)throw Error('Select a protected project');
  const scope = createHash('sha256').update(JSON.stringify([
    config.backendBaseUrl, config.agentWorkspaceId, resolvedDeviceId,
  ])).digest('hex');
  const dir=process.env.PFAI_STATE_DIR;
  const owner=managed&&dir&&config.agentWorkspaceId&&config.agentDeviceId?{dir,scope}:undefined;
  const project=options.protectedRoot===undefined?undefined:new ProtectedProject(options.protectedRoot,options.selective,options.vault,owner);
  const memory = (config.isTest && !options.keyProvider && !options.queueService) || config.sqliteDbPath === ':memory:';
  // Never drain an old account's backlog under a new identity.
  const dbPath = memory ? ':memory:' : managed ? `${config.sqliteDbPath}.${scope.slice(0, 32)}` : config.sqliteDbPath;
  const keyProvider = options.keyProvider ?? (memory ? new InMemoryKeyProvider() : new OsCredentialKeyProvider());
  const queueService = options.queueService ?? new QueueService({
      dbPath, keyProvider,
      installationId: managed ? scope : resolvedDeviceId,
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
        deviceId: resolvedDeviceId, queueScope: managed ? scope : undefined,
      }),
      queueService,
    });

  const hookHandler =
    options.hookHandler ??
    new ClaudeCodeHookHandler({
      eventProcessor, managed,
    });

  const loggerOptions: FastifyServerOptions['logger'] =
    config.logLevel === 'silent' && !options.loggerStream
      ? false
      : {
          level: config.logLevel === 'silent' ? 'info' : config.logLevel,
          ...(options.loggerStream ? { stream: options.loggerStream } : {}),
          redact: {
            paths: [
              'url', 'req.url', 'req.headers.authorization',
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
    logController: new Fastify.LogController({ disableRequestLogging: true }),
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
    queueScope: scope,
    onRevoked: () => {
      try { store?.invalidate(); } catch { server.log.error('Cannot invalidate policy cache'); }
    },
  });

  let store: SnapshotStore | undefined;
  if (managed && !memory) {
    try {
      const id = queueService.getActiveKeyId();
      // The desktop can supply an already-unlocked queue backed by its private
      // OS adapter. In that case use the OS-held 256-bit device credential as
      // HKDF input; never generate a replacement queue key or touch another vault.
      const token = config.agentCredentialToken;
      const key = options.queueService && !options.keyProvider
        ? id && queueService.getLockState().state === 'UNLOCKED' && token && /^pfai_dev_[a-f0-9]{64}$/i.test(token)
          ? { keyId: id, masterSecret: Buffer.from(token.slice('pfai_dev_'.length), 'hex') } : null
        : id && keyProvider.loadKeyById(id);
      if (key) store = new SnapshotStore(`${dbPath}.policy`, scope, key);
    } catch {
      server.log.error('Policy credential store unavailable');
    }
  }
  const policyEngine =
    options.policyEngine ??
    new PolicyEngineService({
      backendClient, managed, store, deviceId: resolvedDeviceId, workspaceId: config.agentWorkspaceId,
      connectorCapabilities: options.connectorCapabilities,
      storageLocked: managed && !memory && !store,
    });

  if(options.vault)Object.defineProperty(server,'vaultActive',{value:()=>!backendClient.revoked&&policyEngine.status().sync==='applied'&&project?.active()===true});
  let flushing: ReturnType<BackendClient['flushPendingQueueBatch']> | undefined;
  function flush(limit: number) {
    return flushing ??= backendClient.flushPendingQueueBatch(queueService, limit)
      .finally(() => { flushing = undefined; });
  }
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
    } catch {
      server.log.warn('Policy sync failed');
    }
  };

  const triggerBackgroundFlush = async (): Promise<void> => {
    // Do not exhaust per-event retry budgets during a prolonged policy outage.
    if (flushing || !managed || policyEngine.status().sync !== 'applied') return;
    const stats = queueService.getStats();
    if (stats.pendingCount === 0) return;

    try {
      const outcome = await flush(20);
      if (outcome.deliveredCount > 0) {
        server.log.info(
          { delivered: outcome.deliveredCount, remaining: queueService.getStats().pendingCount },
          'Flushed queued events to NestJS backend (Supabase)',
        );
      }
    } catch {
      server.log.warn('Background queue flush failed');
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
    project?.close();
    options.activityScanner?.close();
    if (policySyncTimer) {
      clearInterval(policySyncTimer);
    }
    if (flushTimer) {
      clearInterval(flushTimer);
    }
    await flushing?.catch(() => undefined);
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
    project,
    configService: config,
    hookHandler,
    strictWrites: options.strictWrites,
    activityScanner:options.activityScanner,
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
  server.get('/policies', { preHandler: requireToken }, async () => ({...policyEngine.status(),detector:options.activityScanner?.ready===true}));
  server.post('/policies/sync', { preHandler: requireToken }, async () => {
    const result = await policyEngine.syncFromBackend();
    return {
      ...result,
      ...policyEngine.status(),
      detector:options.activityScanner?.ready===true,
    };
  });
  server.post('/sync', { preHandler: requireToken }, async () => {
    const flushResult = await flush(50);
    return {
      ...flushResult,
      enrollmentState: agentAuthService.getEnrollmentState(),
      queue: queueService.getStats(),
    };
  });

  server.post('/enroll', { preHandler: requireToken }, async (request, reply) => {
    if (managed || agentAuthService.isAuthenticated()) return reply.code(409).send({ error: 'RESTART_REQUIRED' });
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
    // The old queue and policy are not transferable to the issued identity.
    policyEngine.requireRestart();
    return reply.code(200).send({
      status: 'enrolled',
      enrollmentState: agentAuthService.getEnrollmentState(),
      deviceId: agentAuthService.getDeviceId(),
      note: 'Restart with the issued device, workspace and credential from secure storage. Previous events will not transfer.',
      backendResponse: result.data,
    });
  });

  return server;
}