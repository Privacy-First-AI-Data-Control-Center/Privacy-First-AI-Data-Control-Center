import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Policies } from './entities/policy.entity.js';
import { PolicyVersions } from './entities/policy-version.entity.js';
import { PolicyRules } from './entities/policy-rule.entity.js';
import { CreatePolicyDto } from './dto/create-policy.dto.js';
import { PolicyStatus } from './enums/policy-status.enum.js';
import { CreatePolicyRuleDto } from './dto/create-policy-rule.dto.js';
import { UpdatePolicyRuleDto } from './dto/update-policy-rule.dto.js';
import { TestPolicyDto } from './dto/test-policy.dto.js';
import { SimulatePolicyDto } from './dto/simulate-policy.dto.js';
import { RuleEffect, RuleType } from './enums/policy-rule.enum.js';
import { partialUpdatePolicyDto } from './dto/partial-update-policy.dto.js';
import { EmailService } from '../email/email.service.js';

const EFFECT_SEVERITY_ORDER: RuleEffect[] = [
  RuleEffect.ALLOW,
  RuleEffect.WARN,
  RuleEffect.REDACT,
  RuleEffect.REQUIRE_APPROVAL,
  RuleEffect.BLOCK,
];

export interface PolicySimulationResult {
  skippedPatternRules?: number;
  decision: RuleEffect;
  matchedPolicyId: number | null;
  matchedPolicyName: string | null;
  matchedRuleId: number | null;
  reasonCode: string;
  categories: string[];
}

function toNormalizedStringList(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value
      .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
      .map((item) => item.trim().toLowerCase());
  }
  if (typeof value === 'string' && value.trim().length > 0) {
    return [value.trim().toLowerCase()];
  }
  return [];
}

const localPatterns = [
  'filePatterns', 'filePattern', 'blockedFiles', 'paths', 'commandPatterns',
  'commandPattern', 'blockedCommands', 'pattern', 'patterns', 'regex', 'keywords',
];

@Injectable()
export class PolicyService {
  private readonly logger = new Logger(PolicyService.name);

  constructor(
    @InjectRepository(Policies) private policyRepo: Repository<Policies>,
    @InjectRepository(PolicyVersions) private versionRepo: Repository<PolicyVersions>,
    @InjectRepository(PolicyRules) private ruleRepo: Repository<PolicyRules>,
    private readonly emailService: EmailService,
  ) {}

  private checkPublication(status: PolicyStatus, rules: Pick<CreatePolicyRuleDto, 'enabled' | 'condition'>[]) {
    if (status !== PolicyStatus.ACTIVE) return;
    for (const [index, rule] of rules.entries()) {
      if (rule.enabled === false) continue;
      let total = 0;
      for (const key of localPatterns) {
        if (!Object.prototype.hasOwnProperty.call(rule.condition, key)) continue;
        const raw = rule.condition[key];
        const values = Array.isArray(raw) ? raw : [raw];
        total += values.length;
        if (!values.length || total > 100 || values.some(value =>
          typeof value !== 'string' || !value.trim() || value.trim().length > 256)) {
          throw new BadRequestException(
            `Rule #${index + 1} allows up to 100 patterns across all groups. Each supplied group needs text patterns of 1–256 characters.`,
          );
        }
      }
    }
    const unsupported = ['pathClass', 'pathClasses', 'commandRiskLevel', 'commandRiskLevels'];
    const index = rules.findIndex(rule => rule.enabled !== false &&
      unsupported.some(key => Object.prototype.hasOwnProperty.call(rule.condition, key)));
    if (index !== -1) {
      throw new BadRequestException(
        `Rule #${index + 1} cannot be published. The connected agent does not support path class or command risk filters. Edit the rule before publishing.`,
      );
    }
  }

  async create(
    worksapceId: number,
    dto: CreatePolicyDto,
    userId: number,
  ): Promise<Policies & { currentVersion: PolicyVersions }> {
    this.checkPublication(dto.status, dto.rules ?? []);
    const policy = await this.policyRepo.save({
      workspace: { id: worksapceId },
      Users: { id: userId },
      name: dto.name,
      description: dto.description,
      priority: dto.priority ?? 0,
      ...(dto.status && { status: dto.status }),
    });
    await this.createVersion(policy.id, 1, dto.rules ?? [], userId);
    return this.findOne(worksapceId, policy.id);
  }

  async findAll(workspaceId: number, status?: PolicyStatus): Promise<Policies[]> {
    return this.policyRepo.find({
      where: { workspace: { id: workspaceId }, ...(status && { status }) },
      order: { priority: 'DESC', createdAt: 'DESC' },
    });
  }

  async findOne(
    worksapceId: number,
    policyId: number,
  ): Promise<Policies & { currentVersion: PolicyVersions }> {
    const policy = await this.policyRepo.findOne({
      where: { id: policyId, workspace: { id: worksapceId } },
    });
    if (!policy) {
      throw new NotFoundException('Policy not Found');
    }
    const currv = await this.getLatestVersion(policyId);
    return { ...policy, currentVersion: currv };
  }

  async update(
    worksapceId: number,
    policyId: number,
    dto: partialUpdatePolicyDto,
    userId: number,
  ): Promise<PolicyVersions> {
    const policy = await this.findOne(worksapceId, policyId);
    if (policy.status === PolicyStatus.ARCHIVED) {
      throw new BadRequestException('Policy is archived');
    }
    const { rules, ...fields } = dto;
    const latest = policy.currentVersion;
    const newRules = rules ?? this.copyRules(latest?.policy_rules ?? []);
    this.checkPublication(fields.status ?? policy.status, newRules);
    await this.policyRepo.save({ id: policyId, ...fields });
    return this.createVersion(policyId, (latest?.versionNumber ?? 0) + 1, newRules, userId);
  }

  async delete(worksapceId: number, policyId: number): Promise<void> {
    await this.findOne(worksapceId, policyId);
    await this.policyRepo.update(policyId, { status: PolicyStatus.ARCHIVED });
    await this.policyRepo.softDelete(policyId);
  }

  async archive(
    worksapceId: number,
    policyId: number,
  ): Promise<Policies & { currentVersion: PolicyVersions | null }> {
    await this.findOne(worksapceId, policyId);
    await this.policyRepo.update(policyId, { status: PolicyStatus.ARCHIVED });
    return this.findOne(worksapceId, policyId);
  }

  async enable(
    worksapceId: number,
    policyId: number,
  ): Promise<Policies & { currentVersion: PolicyVersions | null }> {
    const policy = await this.findOne(worksapceId, policyId);
    if (policy.status === PolicyStatus.ARCHIVED) {
      throw new BadRequestException('Policy is archived');
    }
    this.checkPublication(PolicyStatus.ACTIVE, policy.currentVersion.policy_rules);
    await this.policyRepo.update(policyId, { status: PolicyStatus.ACTIVE });
    return this.findOne(worksapceId, policyId);
  }

  async disable(
    worksapceId: number,
    policyId: number,
  ): Promise<Policies & { currentVersion: PolicyVersions | null }> {
    const policy = await this.findOne(worksapceId, policyId);
    if (policy.status === PolicyStatus.ARCHIVED) {
      throw new BadRequestException('Policy is archived');
    }
    await this.policyRepo.update(policyId, { status: PolicyStatus.DISABLED });
    return this.findOne(worksapceId, policyId);
  }

  // versions
  async findVersions(worksapceId: number, policyId: number): Promise<PolicyVersions[]> {
    try {
      return await this.versionRepo.find({
        where: { policy: { id: policyId, workspace: { id: worksapceId } } },
        order: { versionNumber: 'DESC' },
      });
    } catch {
      throw new BadRequestException();
    }
  }

  async findOneVersion(
    worksapceId: number,
    policyId: number,
    VersionId: number,
  ): Promise<PolicyVersions> {
    const version = await this.versionRepo.findOne({
      where: { id: VersionId, policy: { id: policyId, workspace: { id: worksapceId } } },
      relations: { policy_rules: true },
      order: { policy_rules: { position: 'ASC' } },
    });
    if (!version) {
      throw new NotFoundException('Policy Version can not be Found');
    }
    return version;
  }

  async activeVersion(
    workspaceId: number,
    policyId: number,
    versionId: number,
    userId: number,
  ): Promise<PolicyVersions> {
    const policy = await this.findOne(workspaceId, policyId);
    if (policy.status == PolicyStatus.ARCHIVED) {
      throw new BadRequestException('Policy is archived');
    }
    const version = await this.findOneVersion(workspaceId, policyId, versionId);
    const latest = policy.currentVersion;
    if (latest.id == version.id) return latest;
    this.checkPublication(policy.status, version.policy_rules);
    const newVersion = await this.createVersion(
      policyId,
      latest.versionNumber + 1,
      this.copyRules(version.policy_rules),
      userId,
    );
    try {
      const pwo = await this.policyRepo.findOne({
        where: { id: policyId },
        relations: { workspace: { ownerUser: true } },
      });
      const owner = pwo?.workspace?.ownerUser;
      if (owner && owner.id !== userId) {
        await this.emailService.sendMail(
          owner.email,
          `Policy version changed: ${policy.name}`,
          `Hi ${owner.displayName},<br><br>
          Policy <b>${policy.name}</b> was restored to version ${version.versionNumber}.
          It is now version ${newVersion.versionNumber}.`,
        );
      }
    } catch {
      this.logger.error(`Email failed for policy ${policyId}`);
    }
    return newVersion;
  }

  async test(
    worksapceId: number,
    policyId: number,
    dto: TestPolicyDto,
  ): Promise<{
    versionId: number;
    decision: RuleEffect;
    reason: string;
    matchedRuleIds?: number[];
  }> {
    const policy = await this.findOne(worksapceId, policyId);
    const version = dto.versionId
      ? await this.findOneVersion(worksapceId, policyId, dto.versionId)
      : policy.currentVersion;
    if (!version) {
      throw new BadRequestException('No Version Exists!');
    }
    const matched = (version.policy_rules ?? []).filter(
      (rule) => rule.enabled && this.matches(rule, dto),
    );
    if (matched.length === 0) {
      return { versionId: version.id, decision: RuleEffect.ALLOW, reason: 'No rule matched' };
    }
    const winner = matched.reduce((a, b) =>
      EFFECT_SEVERITY_ORDER.indexOf(b.effect) > EFFECT_SEVERITY_ORDER.indexOf(a.effect) ? b : a,
    );
    return {
      versionId: version.id,
      decision: winner.effect,
      reason: `Rule ${winner.id} (${winner.ruleType}) matched`,
      matchedRuleIds: matched.map((r) => r.id),
    };
  }

  /**
   * Workspace-level synthetic policy simulator.
   * Evaluates synthetic metadata inputs against ALL active workspace policies
   * without persisting any events/decisions or touching real secrets.
   */
  async simulate(
    workspaceId: number,
    dto: SimulatePolicyDto,
  ): Promise<PolicySimulationResult> {
    const categories = Array.from(
      new Set(
        (dto.categories ?? [])
          .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
          .map((item) => item.trim()),
      ),
    );

    const activePolicies = await this.policyRepo.find({
      where: {
        workspace: { id: workspaceId },
        status: PolicyStatus.ACTIVE,
      },
      order: { priority: 'DESC', createdAt: 'DESC' },
    });

    let winner: { policy: Policies; rule: PolicyRules } | null = null;
    let skippedPatternRules = 0;

    for (const policy of activePolicies) {
      const latestVersion = await this.versionRepo.findOne({
        where: { policy: { id: policy.id } },
        relations: { policy_rules: true },
        order: { versionNumber: 'DESC', policy_rules: { position: 'ASC' } },
      });

      if (!latestVersion?.policy_rules?.length) {
        continue;
      }

      const enabledRules = [...latestVersion.policy_rules]
        .filter((rule) => rule.enabled)
        .sort((a, b) => (a.position ?? 0) - (b.position ?? 0));

      for (const rule of enabledRules) {
        // A device match alone cannot establish a file or command match.
        if (localPatterns.some(key => toNormalizedStringList(rule.condition?.[key]).length)) {
          skippedPatternRules++;
          continue;
        }
        if (!this.matchesSimulation(rule, dto, categories)) {
          continue;
        }

        if (
          winner === null ||
          EFFECT_SEVERITY_ORDER.indexOf(rule.effect) >
            EFFECT_SEVERITY_ORDER.indexOf(winner.rule.effect)
        ) {
          winner = { policy, rule };
        }
      }
    }

    const coverage = skippedPatternRules ? { skippedPatternRules } : {};
    if (!winner) {
      return {
        ...coverage,
        decision: RuleEffect.ALLOW,
        matchedPolicyId: null,
        matchedPolicyName: null,
        matchedRuleId: null,
        reasonCode: 'NO_ACTIVE_POLICY_RULE_MATCHED',
        categories,
      };
    }

    return {
      ...coverage,
      decision: winner.rule.effect,
      matchedPolicyId: winner.policy.id,
      matchedPolicyName: winner.policy.name,
      matchedRuleId: winner.rule.id,
      reasonCode: `POLICY_${winner.rule.ruleType}_${winner.rule.effect}`,
      categories,
    };
  }

  // rules
  async findRules(
    worksapceId: number,
    policyId: number,
    versionId: number,
  ): Promise<PolicyRules[]> {
    const version = await this.findOneVersion(worksapceId, policyId, versionId);
    return version.policy_rules;
  }

  async addRule(
    workspaceId: number,
    policyId: number,
    versionId: number,
    dto: CreatePolicyRuleDto,
  ): Promise<PolicyRules> {
    const version = await this.findOneVersion(workspaceId, policyId, versionId);
    await this.checkEditable(workspaceId, policyId, versionId);
    const rule = await this.ruleRepo.save({
      ...dto,
      position: dto.position ?? version.policy_rules.length,
      policyVersion: { id: versionId },
    });
    await this.saveSnapshot(versionId);
    return rule;
  }

  async updateRule(
    workspaceId: number,
    policyId: number,
    ruleId: number,
    dto: UpdatePolicyRuleDto,
  ): Promise<PolicyRules> {
    const rule = await this.findRule(workspaceId, policyId, ruleId);
    await this.checkEditable(workspaceId, policyId, rule.policyVersion.id);
    const srule = await this.ruleRepo.save({ ...rule, ...dto });
    await this.saveSnapshot(rule.policyVersion.id);
    return srule;
  }

  async removeRule(
    workspaceId: number,
    policyId: number,
    ruleId: number,
  ): Promise<{ deleted: boolean }> {
    const rule = await this.findRule(workspaceId, policyId, ruleId);
    await this.checkEditable(workspaceId, policyId, rule.policyVersion.id);
    await this.ruleRepo.delete(ruleId);
    await this.saveSnapshot(rule.policyVersion.id);
    return { deleted: true };
  }

  // extras
  private async getLatestVersion(policyId: number): Promise<PolicyVersions> {
    const version = await this.versionRepo.findOne({
      where: { policy: { id: policyId } },
      relations: { policy_rules: true },
      order: { versionNumber: 'DESC', policy_rules: { position: 'ASC' } },
    });
    if (!version) {
      throw new NotFoundException();
    }
    return version;
  }

  private async checkEditable(
    worksapceId: number,
    policyId: number,
    versionId: number,
  ): Promise<void> {
    const policy = await this.findOne(worksapceId, policyId);
    if (policy.status !== PolicyStatus.DISABLED) {
      throw new ConflictException('Disable the policy first');
    }
    if (policy.currentVersion?.id !== versionId) {
      throw new ConflictException('Only the Latest version can be changed');
    }
  }

  private async createVersion(
    policyId: number,
    versionNumber: number,
    rules: CreatePolicyRuleDto[],
    userId: number,
  ): Promise<PolicyVersions> {
    const version = await this.versionRepo.save({
      policy: { id: policyId },
      versionNumber,
      Users: { id: userId },
      definitionSnapshot: { rules },
    });
    await this.ruleRepo.save(
      rules.map((rule, index) => ({
        ...rule,
        position: rule.position ?? index,
        policyVersion: { id: version.id },
      })),
    );
    return this.versionRepo.findOneOrFail({
      where: { id: version.id },
      relations: { policy_rules: true },
    });
  }

  private async saveSnapshot(versionId: number): Promise<void> {
    const rules = await this.ruleRepo.find({
      where: { policyVersion: { id: versionId } },
      order: { position: 'ASC' },
    });
    await this.versionRepo.save({ id: versionId, definitionSnapshot: { rules } });
  }

  private async findRule(
    worksapceId: number,
    policyId: number,
    ruleId: number,
  ): Promise<PolicyRules> {
    const rule = await this.ruleRepo.findOne({
      where: {
        id: ruleId,
        policyVersion: { policy: { id: policyId, workspace: { id: worksapceId } } },
      },
      relations: { policyVersion: true },
    });
    if (!rule) {
      throw new NotFoundException();
    }
    return rule;
  }

  private copyRules(rules: PolicyRules[]): CreatePolicyRuleDto[] {
    return rules.map((r) => ({
      ruleType: r.ruleType,
      condition: r.condition,
      effect: r.effect,
      actionConfig: r.actionConfig ?? undefined,
      enabled: r.enabled,
      position: r.position,
    }));
  }

  private matches(rule: PolicyRules, input: TestPolicyDto): boolean {
    const cond = rule.condition ?? {};
    if (rule.ruleType === RuleType.SENSITIVE_DATA) {
      const ruleTypes = [
        ...toNormalizedStringList(cond.sensitiveTypes),
        ...toNormalizedStringList(cond.sensitiveType),
        ...toNormalizedStringList(cond.categories),
      ];
      const inputTypes = [
        ...toNormalizedStringList(input.sensitiveTypes),
        ...toNormalizedStringList(input.sensitiveType),
      ];
      return inputTypes.some((type) => ruleTypes.includes(type));
    }
    if (rule.ruleType === RuleType.EVENT_TYPE) {
      const eventTypes = [
        ...toNormalizedStringList(cond.eventTypes),
        ...toNormalizedStringList(cond.eventType),
      ];
      return Boolean(input.eventType && eventTypes.includes(input.eventType.trim().toLowerCase()));
    }
    const integrations = [
      ...toNormalizedStringList(cond.integrations),
      ...toNormalizedStringList(cond.connectors),
      ...toNormalizedStringList(cond.connector),
    ];
    const targetIntegration = input.integration ?? input.connector ?? '';
    return Boolean(
      targetIntegration && integrations.includes(targetIntegration.trim().toLowerCase()),
    );
  }

  private matchesSimulation(
    rule: PolicyRules,
    input: SimulatePolicyDto,
    categories: string[],
  ): boolean {
    const cond = rule.condition ?? {};

    const condSensitive = [
      ...toNormalizedStringList(cond.sensitiveTypes),
      ...toNormalizedStringList(cond.sensitiveType),
      ...toNormalizedStringList(cond.categories),
    ];
    const condEvents = [
      ...toNormalizedStringList(cond.eventTypes),
      ...toNormalizedStringList(cond.eventType),
    ];
    const condIntegrations = [
      ...toNormalizedStringList(cond.integrations),
      ...toNormalizedStringList(cond.connectors),
      ...toNormalizedStringList(cond.connector),
    ];
    const condToolNames = [
      ...toNormalizedStringList(cond.tools),
      ...toNormalizedStringList(cond.toolNames),
      ...toNormalizedStringList(cond.toolName),
    ];
    const condPathClasses = [
      ...toNormalizedStringList(cond.pathClasses),
      ...toNormalizedStringList(cond.pathClass),
    ];
    const condCommandRisks = [
      ...toNormalizedStringList(cond.commandRiskLevels),
      ...toNormalizedStringList(cond.commandRiskLevel),
    ];

    const normalizedCategories = categories.map((c) => c.toLowerCase());
    const normalizedPathClass = input.pathClass?.trim().toLowerCase();
    const normalizedEventType = input.eventType?.trim().toLowerCase();
    const normalizedConnector = input.connector?.trim().toLowerCase();
    const normalizedToolName = input.toolName?.trim().toLowerCase();
    const normalizedCommandRisk = input.commandRiskLevel?.trim().toLowerCase();

    let checkedConstraintCount = 0;
    if (Array.isArray(cond.deviceIds) && cond.deviceIds.length) {
      if (!input.deviceId || !cond.deviceIds.map(String).includes(input.deviceId)) return false;
      checkedConstraintCount++;
    }

    if (condSensitive.length > 0) {
      checkedConstraintCount++;
      const sensitiveCandidates = normalizedPathClass
        ? [...normalizedCategories, normalizedPathClass]
        : normalizedCategories;
      if (!sensitiveCandidates.some((cat) => condSensitive.includes(cat))) {
        return false;
      }
    }

    if (condEvents.length > 0) {
      checkedConstraintCount++;
      if (!normalizedEventType || !condEvents.includes(normalizedEventType)) {
        return false;
      }
    }

    if (condIntegrations.length > 0) {
      checkedConstraintCount++;
      if (!normalizedConnector || !condIntegrations.includes(normalizedConnector)) {
        return false;
      }
    }

    if (condToolNames.length > 0) {
      checkedConstraintCount++;
      if (!normalizedToolName || !condToolNames.includes(normalizedToolName)) {
        return false;
      }
    }

    if (condPathClasses.length > 0) {
      checkedConstraintCount++;
      if (!normalizedPathClass || !condPathClasses.includes(normalizedPathClass)) {
        return false;
      }
    }

    if (condCommandRisks.length > 0) {
      checkedConstraintCount++;
      if (!normalizedCommandRisk || !condCommandRisks.includes(normalizedCommandRisk)) {
        return false;
      }
    }

    return checkedConstraintCount > 0;
  }
}