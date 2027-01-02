import {ControlAuditInterceptor} from '../common/interceptors/control-audit.interceptor.js';
import {
  UseInterceptors,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { PolicyService, type PolicySimulationResult } from './policy.service.js';
import { JwtGuard } from '../auth/jwtGuard.guard.js';
import { WorkspaceRoleGuard } from '../alert/guard/workspace-role.guard.js';
import { WorkspaceRoles } from '../alert/guard/workspace-roles.decorator.js';
import { Role } from '../user/enum/role.js';
import { Policies } from './entities/policy.entity.js';
import { PolicyVersions } from './entities/policy-version.entity.js';
import { CreatePolicyDto } from './dto/create-policy.dto.js';
import { PolicyStatus } from './enums/policy-status.enum.js';
import { RuleEffect } from './enums/policy-rule.enum.js';
import { PolicyRules } from './entities/policy-rule.entity.js';
import { partialUpdatePolicyDto } from './dto/partial-update-policy.dto.js';
import { TestPolicyDto } from './dto/test-policy.dto.js';
import { SimulatePolicyDto } from './dto/simulate-policy.dto.js';
import { CreatePolicyRuleDto } from './dto/create-policy-rule.dto.js';
import { UpdatePolicyRuleDto } from './dto/update-policy-rule.dto.js';

@ApiTags('Policies')
@Controller('workspaces/:workspaceId/policy')
@UseInterceptors(ControlAuditInterceptor)
@UseGuards(JwtGuard, WorkspaceRoleGuard)
export class PolicyController {
  constructor(private readonly policyService: PolicyService) {}

  @ApiOperation({ summary: 'Create a workspace privacy policy' })
  @Post()
  @WorkspaceRoles(Role.OWNER, Role.ADMIN)
  async CreatePolicy(
    @Param('workspaceId', ParseIntPipe) workspaceId: number,
    @Body() dto: CreatePolicyDto,
    @Req() req: any,
  ): Promise<Policies & { currentVersion: PolicyVersions }> {
    return await this.policyService.create(workspaceId, dto, req.user.id);
  }

  @ApiOperation({ summary: 'List workspace policies' })
  @Get()
  @WorkspaceRoles(Role.OWNER, Role.ADMIN, Role.MEMBER, Role.VIEWER)
  async PolicyList(
    @Param('workspaceId', ParseIntPipe) workspaceId: number,
    @Query('status') status?: PolicyStatus,
    @Query('Status') legacyStatus?: PolicyStatus,
  ): Promise<Policies[]> {
    return this.policyService.findAll(workspaceId, status ?? legacyStatus);
  }

  @ApiOperation({
    summary: 'Simulate synthetic event metadata against all active workspace policies',
  })
  @Post('simulate')
  @HttpCode(HttpStatus.OK)
  @WorkspaceRoles(Role.OWNER, Role.ADMIN, Role.MEMBER, Role.VIEWER)
  async SimulatePolicies(
    @Param('workspaceId', ParseIntPipe) workspaceId: number,
    @Body() dto: SimulatePolicyDto,
  ): Promise<PolicySimulationResult> {
    return this.policyService.simulate(workspaceId, dto);
  }

  @ApiOperation({ summary: 'View policy details' })
  @Get('/:policyId')
  @WorkspaceRoles(Role.OWNER, Role.ADMIN, Role.MEMBER, Role.VIEWER)
  async GetPolicyDetails(
    @Param('workspaceId', ParseIntPipe) workspaceId: number,
    @Param('policyId', ParseIntPipe) policyId: number,
  ): Promise<Policies & { currentVersion: PolicyVersions }> {
    return this.policyService.findOne(workspaceId, policyId);
  }

  @ApiOperation({ summary: 'Update a policy by creating a new immutable version' })
  @Patch('/:policyId')
  @WorkspaceRoles(Role.OWNER, Role.ADMIN)
  async UpdatePolicy(
    @Param('workspaceId', ParseIntPipe) workspaceId: number,
    @Param('policyId', ParseIntPipe) policyId: number,
    @Body() dto: partialUpdatePolicyDto,
    @Req() req: any,
  ): Promise<PolicyVersions> {
    return this.policyService.update(workspaceId, policyId, dto, req.user.id);
  }

  @ApiOperation({ summary: 'Archive or deactivate a policy' })
  @Delete('/:policyId')
  @WorkspaceRoles(Role.OWNER, Role.ADMIN)
  async DeletePolicy(
    @Param('workspaceId', ParseIntPipe) workspaceId: number,
    @Param('policyId', ParseIntPipe) policyId: number,
  ) {
    return this.policyService.delete(workspaceId, policyId);
  }

  @ApiOperation({ summary: 'Enable a policy' })
  @Post('/:policyId/enable')
  @WorkspaceRoles(Role.OWNER, Role.ADMIN)
  async EnablePolicy(
    @Param('workspaceId', ParseIntPipe) workspaceId: number,
    @Param('policyId', ParseIntPipe) policyId: number,
  ): Promise<Policies & { currentVersion: PolicyVersions | null }> {
    return this.policyService.enable(workspaceId, policyId);
  }

  @ApiOperation({ summary: 'Disable a policy' })
  @Post('/:policyId/disable')
  @WorkspaceRoles(Role.OWNER, Role.ADMIN)
  async DisablePolicy(
    @Param('workspaceId', ParseIntPipe) workspaceId: number,
    @Param('policyId', ParseIntPipe) policyId: number,
  ): Promise<Policies & { currentVersion: PolicyVersions | null }> {
    return this.policyService.disable(workspaceId, policyId);
  }

  @ApiOperation({ summary: 'Test policy rules against sample input' })
  @Post('/:policyId/test')
  @WorkspaceRoles(Role.OWNER, Role.ADMIN, Role.MEMBER)
  async TestPolicy(
    @Param('workspaceId', ParseIntPipe) workspaceId: number,
    @Param('policyId', ParseIntPipe) policyId: number,
    @Body() dto: TestPolicyDto,
  ): Promise<{
    versionId: number;
    decision: RuleEffect;
    reason: string;
    matchedRuleIds?: number[];
  }> {
    return this.policyService.test(workspaceId, policyId, dto);
  }

  @ApiOperation({ summary: 'List immutable policy versions' })
  @Get('/:policyId/versions')
  @WorkspaceRoles(Role.OWNER, Role.ADMIN, Role.MEMBER, Role.VIEWER)
  async GetPolicyVersions(
    @Param('workspaceId', ParseIntPipe) workspaceId: number,
    @Param('policyId', ParseIntPipe) policyId: number,
  ): Promise<PolicyVersions[]> {
    return this.policyService.findVersions(workspaceId, policyId);
  }

  @ApiOperation({ summary: 'View a specific policy version' })
  @Get('/:policyId/versions/:versionId')
  @WorkspaceRoles(Role.OWNER, Role.ADMIN, Role.MEMBER, Role.VIEWER)
  async GetPolicyVersionDetails(
    @Param('workspaceId', ParseIntPipe) workspaceId: number,
    @Param('policyId', ParseIntPipe) policyId: number,
    @Param('versionId', ParseIntPipe) versionId: number,
  ): Promise<PolicyVersions> {
    return this.policyService.findOneVersion(workspaceId, policyId, versionId);
  }

  @ApiOperation({ summary: 'Activate a selected policy version' })
  @Post('/:policyId/versions/:versionId/active')
  @WorkspaceRoles(Role.OWNER, Role.ADMIN)
  async ActivePolicyVersion(
    @Param('workspaceId', ParseIntPipe) workspaceId: number,
    @Param('policyId', ParseIntPipe) policyId: number,
    @Param('versionId', ParseIntPipe) versionId: number,
    @Req() req: any,
  ): Promise<PolicyVersions> {
    return this.policyService.activeVersion(workspaceId, policyId, versionId, req.user.id);
  }

  @ApiOperation({ summary: 'List rules in a policy version' })
  @Get('/:policyId/versions/:versionId/rules')
  @WorkspaceRoles(Role.OWNER, Role.ADMIN, Role.MEMBER, Role.VIEWER)
  async GetPolicyVersionRules(
    @Param('workspaceId', ParseIntPipe) workspaceId: number,
    @Param('policyId', ParseIntPipe) policyId: number,
    @Param('versionId', ParseIntPipe) versionId: number,
  ): Promise<PolicyRules[]> {
    return this.policyService.findRules(workspaceId, policyId, versionId);
  }

  @ApiOperation({ summary: 'Add a rule to a policy version' })
  @Post('/:policyId/versions/:versionId/rules')
  @WorkspaceRoles(Role.OWNER, Role.ADMIN)
  async AddPolicyVersionRule(
    @Param('workspaceId', ParseIntPipe) workspaceId: number,
    @Param('policyId', ParseIntPipe) policyId: number,
    @Param('versionId', ParseIntPipe) versionId: number,
    @Body() dto: CreatePolicyRuleDto,
  ): Promise<PolicyRules> {
    return this.policyService.addRule(workspaceId, policyId, versionId, dto);
  }

  @ApiOperation({ summary: 'Update a policy rule' })
  @Patch('/:policyId/versions/:versionId/rules/:ruleId')
  @WorkspaceRoles(Role.OWNER, Role.ADMIN)
  async UpdatePolicyVersionRule(
    @Param('workspaceId', ParseIntPipe) workspaceId: number,
    @Param('policyId', ParseIntPipe) policyId: number,
    @Param('ruleId', ParseIntPipe) ruleId: number,
    @Body() dto: UpdatePolicyRuleDto,
  ): Promise<PolicyRules> {
    return this.policyService.updateRule(workspaceId, policyId, ruleId, dto);
  }

  @ApiOperation({ summary: 'Remove a policy rule' })
  @Delete('/:policyId/versions/:versionId/rules/:ruleId')
  @WorkspaceRoles(Role.OWNER, Role.ADMIN)
  async RemovePolicyVersionRule(
    @Param('workspaceId', ParseIntPipe) workspaceId: number,
    @Param('policyId', ParseIntPipe) policyId: number,
    @Param('ruleId', ParseIntPipe) ruleId: number,
  ): Promise<{ deleted: boolean }> {
    return this.policyService.removeRule(workspaceId, policyId, ruleId);
  }
}