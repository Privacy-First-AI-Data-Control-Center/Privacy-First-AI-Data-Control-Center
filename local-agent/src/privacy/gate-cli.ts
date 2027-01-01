// One request per private stdin pipe, or framed requests with --worker.
// No file contents are sent to the backend.
import { readFileSync } from 'node:fs';
import { parse } from 'dotenv';
import { ConfigService } from '../config/config.service.js';
import { resolveLocalDeviceId } from '../config/device-identity.js';
import { AgentAuthService } from '../backend/agent-auth.service.js';
import { BackendClient } from '../backend/backend-client.js';
import { PolicyEngineService } from '../policy/policy-engine.service.js';
import { inspectContent } from './gate.js';
import { runWorker } from './gate-worker.js';

async function loadEngine() {
  const file = parse(readFileSync('.env'));
  const env = { ...file, ...process.env };
  const config = new ConfigService({ env });
  const credential = config.agentCredentialToken;
  if (!credential) {
    if (
      file.AGENT_CREDENTIAL_TOKEN ||
      config.nodeEnv === 'production' ||
      file.NODE_ENV === 'production'
    ) {
      throw new Error('Missing enrollment');
    }
    return new PolicyEngineService();
  }
  const url = new URL(config.backendBaseUrl);
  if (
    url.protocol !== 'https:' &&
    !['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname)
  ) {
    throw new Error('Insecure policy transport');
  }
  const deviceId = resolveLocalDeviceId(config.agentDeviceId);
  const backendClient = new BackendClient({
    baseUrl: config.backendBaseUrl,
    workspaceId: config.agentWorkspaceId,
    fetchImpl: (url, init) => fetch(url, { ...init, redirect: 'error' }),
    timeoutMs: Math.min(5000, config.backendTimeoutMs),
    agentAuthService: new AgentAuthService({
      deviceId,
      credentialToken: credential,
    }),
  });
  const snapshot = await backendClient.fetchActivePolicies();
  if (!snapshot.ok || !snapshot.data) throw new Error('Policy sync failed');
  const { policies, workspaceId, expiresAt } = snapshot.data;
  if (
    (config.agentWorkspaceId && workspaceId !== config.agentWorkspaceId) ||
    typeof workspaceId !== 'number' ||
    typeof expiresAt !== 'string' ||
    !expiresAt ||
    !Array.isArray(policies) ||
    policies.some((p) => p.workspaceId != null && p.workspaceId !== workspaceId)
  ) {
    throw new Error('Invalid snapshot');
  }
  const engine = new PolicyEngineService({ deviceId });
  engine.setPolicies(policies, {
    workspaceId: config.agentWorkspaceId,
    expiresAt,
  });
  return engine;
}

if (process.argv.includes('--worker')) {
  // Frames own stdout. Silence incidental console output so it cannot corrupt
  // framing or carry payload data into diagnostics.
  const out = process.stdout.write.bind(process.stdout);
  for (const level of ['log', 'info', 'warn', 'error', 'debug', 'trace'] as const) {
    console[level] = () => {};
  }
  runWorker({
    input: process.stdin,
    write: (frame) => {
      out(frame);
    },
    loadEngine,
    onFatal: () => process.exit(3),
  });
} else {
  // One-shot compatibility: one request per process.
  let policyReady = false;
  try {
    const input = JSON.parse(readFileSync(0, 'utf8'));
    const engine = await loadEngine();
    policyReady = true;
    process.stdout.write(JSON.stringify(inspectContent(input, engine)));
  } catch {
    process.exitCode = policyReady ? 1 : 2;
  }
}
