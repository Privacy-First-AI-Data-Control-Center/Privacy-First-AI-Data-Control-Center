import { describe, expect, it } from 'vitest';
import { ConfigService } from '../../src/config/config.service.js';
import { PolicyEngineService } from '../../src/policy/policy-engine.service.js';
import { buildServer } from '../../src/server/http-server.js';

describe('PolicyEngineService & Multi-AI PreToolUse Blocking', () => {
  const webhookToken = 'test-webhook-token-1234567890';

  const makeTestConfig = () =>
    new ConfigService({
      skipDotenv: true,
      env: {
        NODE_ENV: 'test',
        HOST: '127.0.0.1',
        PORT: '43127',
        LOG_LEVEL: 'silent',
        LOCAL_WEBHOOK_TOKEN: webhookToken,
      },
    });

  const makePolicyEngine = () => {
    const engine = new PolicyEngineService();
    engine.setPolicies([
      {
        id: 9,
        workspaceId: 10,
        name: 'Block Secret & Env Files',
        priority: 100,
        status: 'ACTIVE',
        policyVersionId: 11,
        versionNumber: 1,
        rules: [
          {
            id: 23,
            ruleType: 'SENSITIVE_DATA',
            condition: {
              filePatterns: ['.env', '.pem', 'id_rsa'],
              commandPatterns: ['cat .env', 'rm -rf'],
            },
            effect: 'BLOCK',
            actionConfig: {
              reason: 'Blocked by Privacy Policy: Access to .env or secret files is prohibited',
            },
            enabled: true,
            position: 1,
          },
        ],
      },
    ]);
    return engine;
  };

  it('blocks .env reads on /hooks/cursor, /hooks/claude-code, and /hooks/antigravity', async () => {
    const app = await buildServer({
      configService: makeTestConfig(),
      policyEngine: makePolicyEngine(),
    });

    for (const route of ['/hooks/cursor', '/hooks/claude-code', '/hooks/antigravity']) {
      const res = await app.inject({
        method: 'POST',
        url: route,
        headers: { 'x-webhook-token': webhookToken },
        payload: {
          hook_event_name: 'PreToolUse',
          session_id: `sess-${route}`,
          tool_name: 'Read',
          tool_input: { file_path: '/project/.env' },
        },
      });

      expect(res.statusCode).toBe(200);
      const body = res.json();
      expect(body.status).toBe('blocked');
      expect(body.decision).toBe('block');
      expect(body.policyName).toBe('Block Secret & Env Files');
      expect(body.hookSpecificOutput?.permissionDecision).toBe('deny');
    }

    await app.close();
  });

  it('allows normal files like README.md on /hooks/cursor', async () => {
    const app = await buildServer({
      configService: makeTestConfig(),
      policyEngine: makePolicyEngine(),
    });

    const res = await app.inject({
      method: 'POST',
      url: '/hooks/cursor',
      headers: { 'x-webhook-token': webhookToken },
      payload: {
        hook_event_name: 'PreToolUse',
        session_id: 'sess-allow-cursor',
        tool_name: 'Read',
        tool_input: { file_path: '/project/README.md' },
      },
    });

    expect(res.statusCode).toBe(202);
    expect(res.json().status).toBe('accepted');

    await app.close();
  });

  it('blocks dangerous bash commands like rm -rf on /hooks/cursor', async () => {
    const app = await buildServer({
      configService: makeTestConfig(),
      policyEngine: makePolicyEngine(),
    });

    const res = await app.inject({
      method: 'POST',
      url: '/hooks/cursor',
      headers: { 'x-webhook-token': webhookToken },
      payload: {
        hook_event_name: 'PreToolUse',
        session_id: 'sess-bash-block',
        tool_name: 'Bash',
        tool_input: { command: 'rm -rf /tmp/test' },
      },
    });

    expect(res.statusCode).toBe(200);
    expect(res.json().decision).toBe('block');

    await app.close();
  });

  it('enforces REQUIRE_APPROVAL lifecycle: denies unapproved, allows exact approved fingerprint once, denies replay/modified/expired/offline', async () => {
    let fakeNow = Date.parse('2026-11-28T00:00:00.000Z');
    const engine = new PolicyEngineService({
      deviceId: 'dev-approval-01',
      now: () => fakeNow,
    });
    engine.setPolicies([
      {
        id: 20,
        workspaceId: 10,
        name: 'Approve Production Deploy',
        priority: 80,
        status: 'ACTIVE',
        policyVersionId: 5,
        versionNumber: 1,
        rules: [
          {
            id: 201,
            ruleType: 'COMMAND_CONTROL',
            condition: { commandPatterns: ['deploy-prod'] },
            effect: 'REQUIRE_APPROVAL',
            enabled: true,
            position: 1,
          },
        ],
      },
    ]);

    const payload = {
      hook_event_name: 'PreToolUse' as const,
      tool_name: 'Bash',
      tool_input: { command: 'deploy-prod --target=web' },
    };

    // 1. Unapproved -> REQUIRE_APPROVAL (deny)
    const denied = engine.evaluateHook(payload, 'claude-code');
    expect(denied.decision).toBe('REQUIRE_APPROVAL');
    expect(denied.reasonCode).toBe('APPROVAL_REQUIRED');
    expect(denied.approvalId).toBeTruthy();
    expect(denied.actionFingerprint).toBeTruthy();

    // 2. Approve it, then try with modified command -> APPROVAL_INVALID
    engine.getApprovalService().approve(denied.approvalId!, 'admin@example.com');
    const modifiedResult = engine.evaluateHook(
      {
        hook_event_name: 'PreToolUse',
        tool_name: 'Bash',
        tool_input: { command: 'deploy-prod --target=db' },
      },
      'claude-code',
      { approvalId: denied.approvalId },
    );
    expect(modifiedResult.decision).toBe('REQUIRE_APPROVAL');
    expect(modifiedResult.reasonCode).toBe('APPROVAL_INVALID');

    // 3. Offline cannot verify -> REQUIRE_APPROVAL
    const offlineResult = engine.evaluateHook(payload, 'claude-code', {
      approvalId: denied.approvalId,
      isOffline: true,
    });
    expect(offlineResult.decision).toBe('REQUIRE_APPROVAL');
    expect(offlineResult.reasonCode).toBe('APPROVAL_REQUIRED');

    // 4. Exact fingerprint online -> ALLOW (consumed)
    const allowed = engine.evaluateHook(payload, 'claude-code', {
      approvalId: denied.approvalId,
    });
    expect(allowed.decision).toBe('ALLOW');

    // 5. Replay same approvalId -> APPROVAL_INVALID
    const replayed = engine.evaluateHook(payload, 'claude-code', {
      approvalId: denied.approvalId,
    });
    expect(replayed.decision).toBe('REQUIRE_APPROVAL');
    expect(replayed.reasonCode).toBe('APPROVAL_INVALID');

    // 6. Expired approval -> APPROVAL_INVALID
    const pending2 = engine.evaluateHook(payload, 'claude-code');
    engine.getApprovalService().approve(pending2.approvalId!, 'admin@example.com');
    fakeNow += 10 * 60 * 1000; // advance 10 minutes past 5-minute TTL
    const expired = engine.evaluateHook(payload, 'claude-code', {
      approvalId: pending2.approvalId,
    });
    expect(expired.decision).toBe('REQUIRE_APPROVAL');
    expect(expired.reasonCode).toBe('APPROVAL_INVALID');
  });

  it('fails closed on REDACT when connector does not support input rewriting, and sanitizes with residual verification when supported', async () => {
    const redactPolicy = [
      {
        id: 30,
        workspaceId: 10,
        name: 'Redact Tokens in Bash',
        priority: 90,
        status: 'ACTIVE',
        policyVersionId: 7,
        versionNumber: 1,
        rules: [
          {
            id: 301,
            ruleType: 'SECRET_EXPOSURE',
            condition: { commandPatterns: ['sk-ant-'] },
            effect: 'REDACT' as const,
            enabled: true,
            position: 1,
          },
        ],
      },
    ];

    const secretPayload = {
      hook_event_name: 'PreToolUse' as const,
      tool_name: 'Bash',
      tool_input: {
        command: 'echo sk-ant-api03-secretvalue1234567890',
      },
    };

    // Default connector capabilities: canRewriteInput = false -> fails closed to BLOCK (never silently ALLOW)
    const strictEngine = new PolicyEngineService();
    strictEngine.setPolicies(redactPolicy);
    const strictRes = strictEngine.evaluateHook(secretPayload, 'claude-code');
    expect(strictRes.decision).toBe('BLOCK');
    expect(strictRes.reasonCode).toBe('REDACTION_UNSUPPORTED');

    // Explicitly enabled input rewrite capability -> REDACT with zero residual secret
    const rewriteEngine = new PolicyEngineService({
      connectorCapabilities: {
        'claude-code': { canRewriteInput: true },
      },
    });
    rewriteEngine.setPolicies(redactPolicy);
    const redactRes = rewriteEngine.evaluateHook(secretPayload, 'claude-code');
    expect(redactRes.decision).toBe('REDACT');
    expect(redactRes.reasonCode).toBe('SECRET_REDACTED');
    expect(redactRes.redactedCount).toBeGreaterThanOrEqual(1);
    expect(JSON.stringify(redactRes.redactedToolInput)).not.toContain(
      'sk-ant-api03-secretvalue1234567890',
    );
    expect(JSON.stringify(redactRes.redactedToolInput)).toContain(
      '[REDACTED:ANTHROPIC_API_KEY]',
    );
  });

  it('enforces strict precedence (BLOCK > WARN) and rejects unknown effects, catastrophic regex, and expired snapshots without overwriting last-known-good', () => {
    let fakeNow = Date.parse('2026-11-28T00:00:00.000Z');
    const engine = new PolicyEngineService({ now: () => fakeNow });

    // Higher-priority policy has WARN, lower-priority has BLOCK -> BLOCK must win
    engine.setPolicies(
      [
        {
          id: 40,
          name: 'Warn Rule',
          priority: 200,
          status: 'ACTIVE',
          rules: [
            {
              id: 401,
              ruleType: 'SENSITIVE_DATA',
              condition: { keywords: ['secret-trigger'] },
              effect: 'WARN',
              enabled: true,
              position: 1,
            },
          ],
        },
        {
          id: 41,
          name: 'Block Rule',
          priority: 50,
          status: 'ACTIVE',
          rules: [
            {
              id: 402,
              ruleType: 'SENSITIVE_DATA',
              condition: { keywords: ['secret-trigger'] },
              effect: 'BLOCK',
              enabled: true,
              position: 1,
            },
          ],
        },
      ],
      { expiresAt: '2026-11-28T01:00:00.000Z' },
    );

    const precedenceRes = engine.evaluateHook(
      {
        hook_event_name: 'PreToolUse',
        tool_name: 'Bash',
        tool_input: { command: 'echo secret-trigger' },
      },
      'claude-code',
    );
    expect(precedenceRes.decision).toBe('BLOCK');

    // Reject unknown effect and preserve previous snapshot
    const badEffect = engine.trySetPolicies([
      {
        id: 99,
        name: 'Malformed',
        priority: 100,
        status: 'ACTIVE',
        rules: [
          {
            id: 999,
            ruleType: 'SENSITIVE_DATA',
            condition: { keywords: ['foo'] },
            effect: 'SILENT_IGNORE',
            enabled: true,
            position: 1,
          },
        ],
      },
    ]);
    expect(badEffect.ok).toBe(false);
    expect(badEffect.errorCode).toBe('POLICY_SCHEMA_INVALID');
    expect(engine.getCachedPolicies().total).toBe(2);

    // Reject catastrophic ReDoS regex pattern
    const redosResult = engine.trySetPolicies([
      {
        id: 100,
        name: 'Catastrophic Regex',
        priority: 100,
        status: 'ACTIVE',
        rules: [
          {
            id: 1001,
            ruleType: 'SENSITIVE_DATA',
            condition: { regex: ['/(a+)+$/i'] },
            effect: 'BLOCK',
            enabled: true,
            position: 1,
          },
        ],
      },
    ]);
    expect(redosResult.ok).toBe(false);
    expect(redosResult.errorCode).toBe('POLICY_PATTERN_INVALID');
    expect(engine.getCachedPolicies().total).toBe(2);

    // Expired snapshot must fail closed (BLOCK with POLICY_INVALID, never ALLOW)
    fakeNow = Date.parse('2026-11-28T02:00:00.000Z');
    const expiredRes = engine.evaluateHook(
      {
        hook_event_name: 'PreToolUse',
        tool_name: 'Read',
        tool_input: { file_path: '/project/README.md' },
      },
      'claude-code',
    );
    expect(expiredRes.decision).toBe('BLOCK');
    expect(expiredRes.reasonCode).toBe('POLICY_INVALID');
  });
});
