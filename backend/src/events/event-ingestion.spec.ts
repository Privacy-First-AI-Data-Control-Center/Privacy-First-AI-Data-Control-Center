import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { SafeEventMetadataDto } from './dto/normalized-agent-event.dto.js';
import { describe, expect, it, vi } from 'vitest';
import { EventsService } from './events.service.js';

const auth = {
  workspaceId: 7,
  deviceId: 42,
  deviceName: 'shared-name',
  installationId: 'test',
  credentialId: 1,
};
const event = {
  eventId: '71d9037a-d710-4b6e-818c-99033ac29c9e',
  dedupeKey: 'a'.repeat(64),
  occurredAt: '2026-12-10T00:00:00.000Z',
  source: {
    sourceKind: 'connector_hook',
    connectorVersion: '1.0.0',
    integration: 'cursor',
    deviceId: 'untrusted',
  },
  eventType: 'file.read',
  category: 'file_access',
  confidence: 'HIGH',
  severity: 'HIGH',
  summary: 'raw-canary',
};
function setup() {
  const repo = (row: unknown = null) => ({
    findOne: vi.fn().mockResolvedValue(row),
    create: vi.fn((x) => x),
    save: vi.fn(async (x) => x),
  });
  const events = repo(),
    sources = repo(),
    integrations = repo(),
    decisions = repo(),
    actions = repo(),
    versions = repo({ id: 9 }),
    alerts = { createAlert: vi.fn() };
  const repos = [
    events,
    repo(),
    sources,
    repo(),
    repo({ id: 7 }),
    repo({ id: 42 }),
    integrations,
    repo({ id: 2, displayName: 'Cursor' }),
    decisions,
    actions,
    versions,
    repo(),
    repo(),
    repo(),
    repo(),
    repo(),
    repo({}),
    alerts,
  ];
  const service = new EventsService(
    ...(repos as unknown as ConstructorParameters<typeof EventsService>),
  );
  const ingest = (metadata: Record<string, unknown>, item = event) =>
    service.processBatch(
      { deviceId: 'untrusted', sentAt: event.occurredAt, events: [{ ...item, metadata }] },
      auth,
    );
  return {
    service,
    ingest,
    events,
    sources,
    integrations,
    decisions,
    actions,
    versions,
    alerts,
    repos,
  };
}

describe('Agent ingestion', () => {
  it('requires the exact version and policy in the authenticated workspace, never falls back on mismatch', async () => {
    const { versions, ingest, decisions } = setup();
    versions.findOne.mockResolvedValue(null);
    await ingest({ policyDecision: 'BLOCK', policyVersionId: 9, policyId: 8, ruleId: 11 });
    expect(versions.findOne).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 9, policy: { id: 8, workspace: { id: 7 } } } }),
    );
    expect(versions.findOne).toHaveBeenCalledTimes(1);
    expect(decisions.save).not.toHaveBeenCalled();
  });
  it('scopes policy-only fallback, integration and source by authenticated identities', async () => {
    const { ingest, versions, integrations, sources, events, decisions } = setup();
    await ingest({ policyDecision: 'BLOCK', policyId: 8 });
    expect(versions.findOne).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { policy: { id: 8, workspace: { id: 7 } } },
        order: { versionNumber: 'DESC' },
      }),
    );
    expect(decisions.save).toHaveBeenCalledOnce();
    expect(integrations.findOne).toHaveBeenCalledWith({
      where: { workspace: { id: 7 }, connectorType: { id: 2 }, deviceId: '42' },
    });
    expect(sources.findOne.mock.calls[0][0].where).toMatchObject({ sourceInstance: '7:42:cursor' });
    expect(events.save.mock.calls[0][0].deviceId).toBe('42');
  });
});

const policyVersion = 'v321-0123456789abcdef';
const decision = {
  policyVersion,
  policyId: 8,
  policyVersionId: 9,
  ruleId: 11,
  policyDecision: 'BLOCK',
  reasonCode: 'SENSITIVE_FILE_DENIED',
  phase: 'pre_execution',
  outcome: 'pending',
  pathClass: 'ENV_FILE',
  toolName: 'Read',
  errorCode: 'NONE',
  enforcement: 'monitor_only',
};
const fields = (
  attrs: Array<{
    attributeKey: string;
    stringValue?: string;
    numericValue?: number;
    booleanValue?: boolean;
  }>,
) =>
  Object.fromEntries(
    attrs.map((a) => [a.attributeKey, a.stringValue ?? a.numericValue ?? a.booleanValue]),
  );
it('accepts structured agent receipts, rejects malformed snapshots and unknown metadata', () => {
  const validate = (data: object) =>
    validateSync(plainToInstance(SafeEventMetadataDto, data), {
      whitelist: true,
      forbidNonWhitelisted: true,
    }).map((err) => err.property);
  expect(validate({ ...decision, reasonCode: 'APPROVAL_CONSUMED' })).toEqual([]);
  expect(validate({ policyVersion: 'bad', enforcement: 'blocked', command: 'raw' })).toEqual(
    expect.arrayContaining(['policyVersion', 'enforcement', 'command']),
  );
});
it('projects trusted codes before persistence, alerts and decision side effects; observation is not prevention', async () => {
  const { ingest, events, repos, alerts, actions, decisions } = setup();
  const raw = 'raw-canary';
  await ingest(
    {
      ...decision,
      connector: 'codex',
      policyName: raw,
      command: raw,
      toolUseId: raw,
      permissionMode: raw,
      hookEventName: raw,
      categories: ['PRIVATE_KEY', raw],
      tool: raw,
      nested: { raw },
    },
    { ...event, correlationId: raw } as typeof event,
  );
  const saved = events.save.mock.calls[0][0];
  expect(fields(saved.attributes)).toEqual({
    ...decision,
    connector: 'cursor',
    categories: '["PRIVATE_KEY"]',
  });
  expect(
    JSON.stringify([
      ...repos.map((r) => ('save' in r ? r.save.mock.calls : null)),
      alerts.createAlert.mock.calls,
    ]),
  ).not.toContain(raw);
  expect(saved.summary).toMatch(/observed/i);
  expect(decisions.save).toHaveBeenCalledOnce();
  expect(actions.save).not.toHaveBeenCalled();
});
it('recovers only exact receipt suffixes from current agent wire format, not a successful block', async () => {
  const { ingest, events, actions } = setup();
  await ingest(
    {
      policyDecision: 'BLOCK',
      policyVersionId: 9,
      reasonCode: 'raw-canary',
      pathClass: 'raw-canary',
      errorCode: 'raw-canary',
    },
    { ...event, summary: `raw-canary · deny_requested · ${policyVersion}` },
  );
  const saved = events.save.mock.calls[0][0];
  expect(fields(saved.attributes)).toEqual({
    policyDecision: 'BLOCK',
    policyVersionId: 9,
    connector: 'cursor',
    policyVersion,
    enforcement: 'deny_requested',
  });
  expect(saved.summary).toMatch(/deny requested/i);
  expect(actions.save).not.toHaveBeenCalled();
});

it('returns only reprojected legacy attributes on all drilldown routes and scopes integration filters', async () => {
  const { service, events } = setup();
  const raw = 'raw-canary';
  const row = {
    ...event,
    deviceId: '42',
    occurredAt: new Date(),
    receivedAt: new Date(),
    eventType: { code: 'file.read', category: 'file_access', description: raw },
    eventSource: { sourceKind: 'connector_hook', sourceInstance: raw },
    payloadReference: raw,
    correlationId: raw,
    attributes: [
      { id: 1, attributeKey: 'connector', valueType: 'string', stringValue: 'cursor' },
      { id: 2, attributeKey: 'policyVersion', valueType: 'string', stringValue: policyVersion },
      { id: 3, attributeKey: 'ruleId', valueType: 'number', numericValue: 11, stringValue: raw },
      { id: 4, attributeKey: 'command', valueType: 'string', stringValue: raw },
      { id: 5, attributeKey: 'reasonCode', valueType: 'string', stringValue: raw },
      {
        id: 6,
        attributeKey: 'categories',
        valueType: 'json',
        stringValue: '["PRIVATE_KEY","raw-canary"]',
      },
      { id: 7, attributeKey: 'tool', valueType: 'string', stringValue: 'Read', isSensitive: true },
    ],
  };
  events.findOne.mockResolvedValue(row);
  const qb = {
    leftJoinAndSelect: vi.fn().mockReturnThis(),
    where: vi.fn().mockReturnThis(),
    andWhere: vi.fn().mockReturnThis(),
    orderBy: vi.fn().mockReturnThis(),
    skip: vi.fn().mockReturnThis(),
    take: vi.fn().mockReturnThis(),
    getManyAndCount: vi.fn().mockResolvedValue([[row], 1]),
  };
  Object.assign(events, { createQueryBuilder: () => qb });
  const list = await service.findAll(7, { integrationId: 4 });
  const detail = await service.findOne(7, event.eventId);
  const attrs = await service.getEventAttributes(7, event.eventId);
  expect(JSON.stringify([list, detail, attrs]).includes(raw)).toBe(false);
  for (const values of [list.data[0].attributes, detail.attributes, attrs]) {
    expect(fields(values)).toEqual({
      connector: 'cursor',
      policyVersion,
      ruleId: 11,
      categories: '["PRIVATE_KEY"]',
    });
    expect(values[0].id).toBe(1);
  }
  expect(qb.leftJoinAndSelect).toHaveBeenCalledWith('event.attributes', 'attributes');
  expect(qb.andWhere).toHaveBeenCalledWith(expect.stringContaining('integrationId'), {
    integrationId: 4,
  });
});

it('does not store untrusted envelope labels, source, or dedupe text or default to Claude', async () => {
  const { ingest, events, integrations, sources } = setup();
  const raw = 'raw-canary-123456789';
  await ingest(
    { policyDecision: 'ALLOW', phase: 'completed', outcome: 'success' },
    {
      ...event,
      dedupeKey: raw,
      severity: raw,
      confidence: raw,
      eventType: raw,
      category: raw,
      source: { ...event.source, sourceKind: raw, integration: raw, connectorVersion: raw },
    },
  );
  const saved = events.save.mock.calls[0][0];
  expect(JSON.stringify([saved, sources.save.mock.calls]).includes(raw)).toBe(false);
  expect(integrations.save).not.toHaveBeenCalled();
  expect(fields(saved.attributes)).toEqual({
    policyDecision: 'ALLOW',
    phase: 'completed',
    outcome: 'success',
  });
  expect(saved.dedupeKey).toMatch(/^[a-f0-9]{64}$/);
});
it('keeps retry detection scoped and normalizes agent severity for live filtering', async () => {
  const { ingest, events } = setup();
  await ingest({}, { ...event, severity: 'high' });
  const saved = events.save.mock.calls[0][0];
  expect(saved.severity).toBe('HIGH');
  expect(events.findOne.mock.calls[0][0].where).toMatchObject({
    workspace: { id: 7 },
    deviceId: '42',
  });
  events.findOne.mockResolvedValue(saved);
  expect(await ingest({})).toMatchObject({ duplicateCount: 1, acceptedCount: 0 });
});

it('recognizes pre-upgrade retries by workspace event UUID before insert', async () => {
  const { events, ingest } = setup();
  events.findOne.mockImplementation(async ({ where }) =>
    where.workspace?.id === 7 && where.eventId === event.eventId
      ? { eventId: event.eventId }
      : null,
  );
  expect(await ingest({})).toMatchObject({ duplicateCount: 1 });
  expect(events.save).not.toHaveBeenCalled();
});
it('does not link disconnected integrations or fabricate secret-file findings from a monitored command', async () => {
  const { events, integrations, ingest, alerts, repos } = setup();
  integrations.findOne.mockResolvedValue({ id: 5, status: 'DISCONNECTED' });
  await ingest({
    policyDecision: 'BLOCK',
    enforcement: 'monitor_only',
    operation: 'execute',
    reasonCode: 'DANGEROUS_COMMAND_DENIED',
  });
  expect(events.save.mock.calls[0][0].integration).toBeUndefined();
  expect(integrations.save).not.toHaveBeenCalled();
  expect(alerts.createAlert.mock.calls[0][1].title).toMatch(/observed/i);
  expect((repos[15] as typeof events).save).not.toHaveBeenCalled();
});
