import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { RiskRuleService } from './risk-rule.service.js';
import { RiskRuleController } from './risk-rule.controller.js';
import { RiskRule } from './entities/risk-rule.entity.js';
import { Workspaces } from '../workspace/entity/workspaces.js';
import { WorkspaceMembers } from '../workspace-member/entity/workspace-members.js';
import { WorkspaceRoleGuard } from '../alert/guard/workspace-role.guard.js';

@Module({
  imports: [TypeOrmModule.forFeature([RiskRule, Workspaces, WorkspaceMembers])],
  controllers: [RiskRuleController],
  providers: [RiskRuleService, WorkspaceRoleGuard],
})
export class RiskRuleModule {}
