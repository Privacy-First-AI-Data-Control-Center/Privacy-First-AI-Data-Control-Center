import { describe, expect, it, vi } from 'vitest';
import { PolicyService } from './policy.service.js';
import { PolicyStatus } from './enums/policy-status.enum.js';
import { RuleEffect, RuleType } from './enums/policy-rule.enum.js';

describe('PolicyService test & workspace simulator', () => {
  const makeService = (policies: unknown[], versionsByPolicyId: Record<number, unknown>) => {
    const policyRepo = {
      find: vi.fn(async () => policies),
      findOne: vi.fn(async ({ where }: { where: { id: number } }) =>
        policies.find((p: any) => p.id === where.id) ?? null,
      ),
      save: vi.fn(async () => ({id:1})),
      update: vi.fn(),
      softDelete: vi.fn(),
    };
    const versionRepo = {
      findOne: vi.fn(async ({ where }: { where: { policy?: { id: number }; id?: number } }) => {
        if (where.policy?.id) {
          return versionsByPolicyId[where.policy.id] ?? null;
        }
        return Object.values(versionsByPolicyId).find((v: any) => v.id === where.id) ?? null;
      }),
      save: vi.fn(async () => ({id:3})),
      findOneOrFail: vi.fn(async () => ({id:3})),
    };
    const ruleRepo = {
      save: vi.fn(),
      delete: vi.fn(),
    };
    const emailService = { sendMail: vi.fn() };

    return {
      service: new PolicyService(
        policyRepo as never,
        versionRepo as never,
        ruleRepo as never,
        emailService as never,
      ),
      policyRepo,
      versionRepo,
      ruleRepo,
    };
  };

  it.each(['create','update','enable','rollback'])('rejects incompatible metadata before %s publishes a version', async action => {
    const status = PolicyStatus.ACTIVE;
    const rule = { ruleType: RuleType.SENSITIVE_DATA, effect: RuleEffect.BLOCK,
      condition: action === 'create' ? {pathClass:'ENV_FILE'} : action === 'update' ? {commandRiskLevels:['high']} :
        action === 'enable' ? {pathClasses:['ENV_FILE']} : {commandRiskLevel:'high'} };
    const latest = {id:2, versionNumber:2, policy_rules:[rule]};
    const {service,policyRepo,versionRepo} = makeService([{id:1,status:action==='enable'?PolicyStatus.DISABLED:status}],{1:latest});
    vi.spyOn(service,'findOneVersion').mockResolvedValue({...latest,id:1} as never);
    const pending = action==='create' ? service.create(5,{name:'Test',description:'',priority:0,status,rules:[rule]},3)
      : action==='update' ? service.update(5,1,{rules:[rule]},3)
      : action==='enable' ? service.enable(5,1) : service.activeVersion(5,1,1,3);
    await expect(pending).rejects.toThrow(/connected agent/);
    expect(policyRepo.save).not.toHaveBeenCalled();
    expect(policyRepo.update).not.toHaveBeenCalled();
    expect(versionRepo.save).not.toHaveBeenCalled();
  });

  it.each([
    {paths:Array(100).fill('demo'), keywords:'extra'}, {commandPattern:'a'.repeat(257)},
    {regex:'  '}, {blockedFiles:[]}, {pattern:42},
  ])('refuses invalid pattern dimensions before publishing %#', async condition => {
    const {service,policyRepo} = makeService([{id:1,status:PolicyStatus.DISABLED}],{1:{policy_rules:[{condition}]}});
    await expect(service.enable(5,1)).rejects.toThrow(/100 patterns/);
    expect(policyRepo.update).not.toHaveBeenCalled();
  });

  it('accepts exactly 100 patterns of 256 characters', async () => {
    const condition = {patterns:Array(100).fill('a'.repeat(256))};
    const {service,policyRepo} = makeService([{id:1,status:PolicyStatus.DISABLED}],{1:{policy_rules:[{condition}]}});
    await service.enable(5,1);
    expect(policyRepo.update).toHaveBeenCalled();
  });

  it('publishes supported rules alongside disabled metadata rules', async () => {
    const {service,policyRepo} = makeService([{id:1,status:PolicyStatus.DISABLED}],{1:{policy_rules:[
      {enabled:true,condition:{sensitiveTypes:['ENV_FILE']}}, {enabled:false,condition:{pathClass:'ENV_FILE'}},
    ]}});
    await service.enable(5,1);
    expect(policyRepo.update).toHaveBeenCalledWith(1,{status:PolicyStatus.ACTIVE});
  });

  it('evaluates synthetic metadata against all active policies and returns highest-precedence decision without persistence', async () => {
    const activePolicies = [
      { id: 101, name: 'Warn on Claude Code Tool Use', priority: 10, status: PolicyStatus.ACTIVE },
      { id: 102, name: 'Block Secret Files & Keys', priority: 20, status: PolicyStatus.ACTIVE },
    ];
    const versions = {
      101: {
        id: 1001,
        versionNumber: 1,
        policy_rules: [
          {
            id: 501,
            ruleType: RuleType.INTEGRATION,
            condition: { connectors: ['claude-code'] },
            effect: RuleEffect.WARN,
            enabled: true,
            position: 0,
          },
        ],
      },
      102: {
        id: 1002,
        versionNumber: 2,
        policy_rules: [
          {
            id: 502,
            ruleType: RuleType.SENSITIVE_DATA,
            condition: { sensitiveTypes: ['API_KEY', 'SECRET_FILE'], pathClasses: ['env_file'] },
            effect: RuleEffect.BLOCK,
            enabled: true,
            position: 0,
          },
        ],
      },
    };

    const { service, policyRepo, versionRepo, ruleRepo } = makeService(activePolicies, versions);

    const result = await service.simulate(7, {
      connector: 'claude-code',
      eventType: 'file_read',
      toolName: 'Read',
      pathClass: 'env_file',
      commandRiskLevel: 'high',
      categories: ['SECRET_FILE'],
    });

    expect(result).toEqual({
      decision: RuleEffect.BLOCK,
      matchedPolicyId: 102,
      matchedPolicyName: 'Block Secret Files & Keys',
      matchedRuleId: 502,
      reasonCode: 'POLICY_SENSITIVE_DATA_BLOCK',
      categories: ['SECRET_FILE'],
    });

    // Must not persist anything
    expect(policyRepo.save).not.toHaveBeenCalled();
    expect(versionRepo.save).not.toHaveBeenCalled();
    expect(ruleRepo.save).not.toHaveBeenCalled();
  });

  it('respects tools scope and never lets higher priority approval override a matching block', async () => {
    const base = { enabled: true, ruleType: RuleType.INTEGRATION, condition: { connectors: ['codex'] } };
    const { service } = makeService([{ id: 1, priority: 10 }, { id: 2, priority: 1 }], {
      1: { policy_rules: [{ ...base, id: 1, effect: RuleEffect.REQUIRE_APPROVAL }] },
      2: { policy_rules: [{ ...base, id: 2, effect: RuleEffect.BLOCK,
        condition: { ...base.condition, tools: ['Edit'] } }] },
    });
    expect((await service.simulate(5, { connector: 'codex', toolName: 'Read' })).decision)
      .toBe(RuleEffect.REQUIRE_APPROVAL);
    expect((await service.simulate(5, { connector: 'codex', toolName: 'edit' })).decision)
      .toBe(RuleEffect.BLOCK);
  });

  it('reports local pattern rules as unevaluated rather than matching on device alone', async () => {
    const base = { enabled: true, ruleType: RuleType.INTEGRATION, effect: RuleEffect.BLOCK };
    const { service } = makeService([{ id: 1, name: 'Synthetic' }], {
      1: { policy_rules: [
        { ...base, id: 1, condition: { deviceIds: ['7'], filePatterns: ['*.fixture'] } },
        { ...base, id: 2, condition: { commandPatterns: ['fixture'] } },
        { ...base, id: 3, enabled: false, condition: { regex: 'fixture' } },
        { ...base, id: 4, effect: RuleEffect.WARN, condition: { deviceIds: ['7'] } },
      ] },
    });
    expect(await service.simulate(5, { deviceId: '7' })).toMatchObject({
      decision: RuleEffect.WARN, matchedRuleId: 4, skippedPatternRules: 2,
    });
    expect(await service.simulate(5, { deviceId: '8' })).toMatchObject({
      matchedRuleId: null, skippedPatternRules: 2,
    });
  });

  it('returns ALLOW with null match metadata when no active policy rule matches', async () => {
    const activePolicies = [
      { id: 102, name: 'Block Secret Files', priority: 20, status: PolicyStatus.ACTIVE },
    ];
    const versions = {
      102: {
        id: 1002,
        versionNumber: 1,
        policy_rules: [
          {
            id: 502,
            ruleType: RuleType.SENSITIVE_DATA,
            condition: { sensitiveTypes: ['SSH_KEY'] },
            effect: RuleEffect.BLOCK,
            enabled: true,
            position: 0,
          },
          {
            id: 503,
            ruleType: RuleType.EVENT_TYPE,
            condition: { eventTypes: ['file_read'] },
            effect: RuleEffect.BLOCK,
            enabled: false, // disabled rule must be ignored
            position: 1,
          },
        ],
      },
    };

    const { service } = makeService(activePolicies, versions);

    const result = await service.simulate(7, {
      connector: 'cursor',
      eventType: 'file_read',
      toolName: 'Read',
      pathClass: 'source_code',
      commandRiskLevel: 'low',
      categories: [],
    });

    expect(result).toEqual({
      decision: RuleEffect.ALLOW,
      matchedPolicyId: null,
      matchedPolicyName: null,
      matchedRuleId: null,
      reasonCode: 'NO_ACTIVE_POLICY_RULE_MATCHED',
      categories: [],
    });
  });

  it('matches a singular connector only for the selected integration in a version preview', async () => {
    const { service } = makeService([{ id: 10 }], {
      10: { id: 55, policy_rules: [{ id: 99, enabled: true, ruleType: RuleType.INTEGRATION,
        condition: { connector: 'codex' }, effect: RuleEffect.BLOCK }] },
    });
    expect((await service.test(1, 10, { versionId: 55, integration: 'other' })).decision).toBe(RuleEffect.ALLOW);
    expect((await service.test(1, 10, { versionId: 55, integration: 'Codex' })).decision).toBe(RuleEffect.BLOCK);
  });

  it('supports both sensitiveTypes and sensitiveType in PolicyService.test', async () => {
    const policies = [{ id: 10, name: 'Sensitive Guard', priority: 1, status: PolicyStatus.ACTIVE }];
    const versions = {
      10: {
        id: 55,
        versionNumber: 1,
        policy_rules: [
          {
            id: 99,
            ruleType: RuleType.SENSITIVE_DATA,
            condition: { sensitiveTypes: ['API_KEY'] },
            effect: RuleEffect.REDACT,
            enabled: true,
            position: 0,
          },
        ],
      },
    };

    const { service } = makeService(policies, versions);

    const withPlural = await service.test(1, 10, { sensitiveTypes: ['API_KEY'] });
    expect(withPlural.decision).toBe(RuleEffect.REDACT);

    const withSingular = await service.test(1, 10, { sensitiveType: ['API_KEY'] });
    expect(withSingular.decision).toBe(RuleEffect.REDACT);
  });
});
