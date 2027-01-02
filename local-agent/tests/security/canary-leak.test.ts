import { mkdtempSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Writable } from 'node:stream';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { AgentAuthService } from '../../src/backend/agent-auth.service.js';
import { BackendClient } from '../../src/backend/backend-client.js';
import { ConfigService } from '../../src/config/config.service.js';
import { EventNormalizer } from '../../src/events/event-normalizer.js';
import { EventProcessor } from '../../src/events/event-processor.js';
import { PolicyEngineService } from '../../src/policy/policy-engine.service.js';
import { QueueService } from '../../src/queue/queue.service.js';
import { RedactionService } from '../../src/security/redaction.service.js';
import { buildServer } from '../../src/server/http-server.js';

describe('Phase 1 Gate: Zero-Leak Canary Verification Suite', () => {
  const CANARY = 'CANARY_SECRET_9F8A7B6C4D2E';
  const WEBHOOK_TOKEN = 'canary-test-webhook-token-1234567890';
  let server: FastifyInstance | null = null;
  let queueService: QueueService | null = null;
  let tempDir: string | null = null;

  afterEach(async () => {
    if (server) {
      await server.close();
      server = null;
    }
    if (queueService) {
      queueService.close();
      queueService = null;
    }
    if (tempDir && existsSync(tempDir)) {
      rmSync(tempDir, { recursive: true, force: true });
      tempDir = null;
    }
  });

  it('prevents synthetic canary from leaking into Pino logs, responses, normalized events, SQLite DB/WAL, or outbound HTTP sync', async () => {
    tempDir = mkdtempSync(join(tmpdir(), 'local-agent-canary-'));
    const dbPath = join(tempDir, 'canary-queue.db');

    const logChunks: string[] = [];
    const logStream = new Writable({
      write(chunk, _encoding, callback) {
        logChunks.push(chunk.toString('utf8'));
        callback();
      },
    });

    const configService = new ConfigService({
      skipDotenv: true,
      env: {
        NODE_ENV: 'test',
        HOST: '127.0.0.1',
        PORT: '43127',
        LOG_LEVEL: 'info',
        LOCAL_WEBHOOK_TOKEN: WEBHOOK_TOKEN,
        SQLITE_DB_PATH: dbPath,
        AGENT_DEVICE_ID: 'canary-device-01',
      },
    });

    queueService = new QueueService({ dbPath });
    const eventProcessor = new EventProcessor({
      redactionService: new RedactionService(),
      eventNormalizer: new EventNormalizer({ deviceId: 'canary-device-01' }),
      queueService,
    });

    const policyEngine = new PolicyEngineService();
    policyEngine.setPolicies([
      {
        id: 1,
        workspaceId: 10,
        name: 'Block Protected Canary Pattern',
        priority: 100,
        status: 'ACTIVE',
        policyVersionId: 1,
        versionNumber: 1,
        rules: [
          {
            id: 10,
            ruleType: 'SENSITIVE_DATA',
            condition: {
              filePatterns: ['protected-vault'],
              commandPatterns: ['dump-secrets'],
            },
            effect: 'BLOCK',
            enabled: true,
            position: 1,
          },
          {
            id: 11,
            ruleType: 'SENSITIVE_DATA',
            condition: {
              keywords: ['warn-trigger'],
            },
            effect: 'WARN',
            enabled: true,
            position: 2,
          },
        ],
      },
    ]);

    server = await buildServer({
      configService,
      queueService,
      eventProcessor,
      policyEngine,
      loggerStream: logStream,
    });

    const payloads = [
      // 1. Blocked PreToolUse file read containing canary in path, cwd, transcript_path
      {
        hook_event_name: 'PreToolUse',
        session_id: 'sess-canary-1',
        cwd: `/home/dev/${CANARY}/repo`,
        transcript_path: `/tmp/${CANARY}/transcript.jsonl`,
        tool_name: 'Read',
        tool_use_id: 'toolu_canary_1',
        tool_input: {
          file_path: `/home/dev/protected-vault/${CANARY}.txt`,
        },
      },
      // 2. Blocked PreToolUse Bash command containing canary in command and description
      {
        hook_event_name: 'PreToolUse',
        session_id: 'sess-canary-2',
        cwd: `/home/dev/${CANARY}/repo`,
        tool_name: 'Bash',
        tool_use_id: 'toolu_canary_2',
        tool_input: {
          command: `dump-secrets --token=${CANARY}`,
          description: `Export ${CANARY}`,
        },
      },
      // 3. Warned PreToolUse Grep search containing canary in path and pattern
      {
        hook_event_name: 'PreToolUse',
        session_id: 'sess-canary-3',
        tool_name: 'Grep',
        tool_use_id: 'toolu_canary_3',
        tool_input: {
          path: `/home/dev/${CANARY}`,
          pattern: `warn-trigger-${CANARY}`,
        },
      },
      // 4. Allowed PostToolUse WebFetch containing canary in URL and query
      {
        hook_event_name: 'PostToolUse',
        session_id: 'sess-canary-4',
        tool_name: 'WebFetch',
        tool_use_id: 'toolu_canary_4',
        tool_input: {
          url: `https://api.example.com/v1/export?apiKey=${CANARY}`,
          query: `lookup ${CANARY}`,
        },
      },
      // 5. PostToolUseFailure with canary inside raw error string and custom tool input
      {
        hook_event_name: 'PostToolUseFailure',
        session_id: 'sess-canary-5',
        tool_name: 'CustomMcpTool',
        tool_use_id: 'toolu_canary_5',
        error: `EACCES: permission denied opening /secret/${CANARY}`,
        tool_input: {
          nested: { secretValue: CANARY },
        },
      },
    ];

    const responses: string[] = [];
    for (const payload of payloads) {
      const res = await server.inject({
        method: 'POST',
        url: '/hooks/claude-code',
        headers: {
          'content-type': 'application/json',
          'x-webhook-token': WEBHOOK_TOKEN,
        },
        payload,
      });
      expect([200, 202]).toContain(res.statusCode);
      responses.push(res.body);
    }

    // 6. Trigger validation error path with canary in invalid field
    const invalidRes = await server.inject({
      method: 'POST',
      url: '/hooks/claude-code',
      headers: {
        'content-type': 'application/json',
        'x-webhook-token': WEBHOOK_TOKEN,
      },
      payload: {
        hook_event_name: 'PreToolUse',
        tool_input: { secret: CANARY },
      },
    });
    expect(invalidRes.statusCode).toBe(400);
    responses.push(invalidRes.body);

    // Flush queue to mock outbound HTTP backend
    const outboundBodies: string[] = [];
    const authService = new AgentAuthService({
      deviceId: 'canary-device-01',
      credentialToken: 'device-cred-canary-01',
    });
    const backendClient = new BackendClient({
      baseUrl: 'http://127.0.0.1:3001/api/v1',
      agentAuthService: authService,
      fetchImpl: vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
        outboundBodies.push(String(init?.body ?? ''));
        return new Response(JSON.stringify({ success: true }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }) as unknown as typeof fetch,
    });

    const flushResult = await backendClient.flushPendingQueueBatch(queueService, 50);
    expect(flushResult.deliveredCount).toBe(5);

    // Surface 1: Pino logs must never contain canary or webhook token
    const allLogs = logChunks.join('');
    expect(allLogs.length).toBeGreaterThan(0);
    expect(allLogs).not.toContain(CANARY);
    expect(allLogs).not.toContain(WEBHOOK_TOKEN);

    // Surface 2: All HTTP responses must never contain canary
    expect(responses.join('\n')).not.toContain(CANARY);

    // Surface 3: All normalized queued events must never contain canary or forbidden raw keys
    const recent = queueService.listRecent(50);
    expect(recent).toHaveLength(5);
    const serializedRecent = JSON.stringify(recent);
    expect(serializedRecent).not.toContain(CANARY);
    for (const item of recent) {
      const meta = item.event.metadata as Record<string, unknown>;
      expect(meta).not.toHaveProperty('command');
      expect(meta).not.toHaveProperty('filePath');
      expect(meta).not.toHaveProperty('targetPath');
      expect(meta).not.toHaveProperty('pattern');
      expect(meta).not.toHaveProperty('url');
      expect(meta).not.toHaveProperty('query');
      expect(meta).not.toHaveProperty('workingDirectory');
      expect(meta).not.toHaveProperty('matchedValue');
      expect(meta).not.toHaveProperty('policyReason');
      expect(meta).not.toHaveProperty('error');
    }

    // Surface 4: Outbound HTTP backend sync payload must never contain canary
    expect(outboundBodies.length).toBe(1);
    expect(outboundBodies[0]).not.toContain(CANARY);

    // Surface 5: SQLite main DB, WAL, and SHM raw bytes on disk must never contain canary
    for (const suffix of ['', '-wal', '-shm']) {
      const filePath = `${dbPath}${suffix}`;
      if (existsSync(filePath)) {
        const raw = readFileSync(filePath);
        expect(raw.includes(Buffer.from(CANARY, 'utf8'))).toBe(false);
      }
    }
  });
});
