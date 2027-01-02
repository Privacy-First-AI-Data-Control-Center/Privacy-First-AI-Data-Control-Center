import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { PolicyDecisionService } from './policy-decision.service.js';
import { PolicyDecisionController } from './policy-decision.controller.js';
import { PolicyDecision } from './entities/policy-decision.entity.js';
import { Workspaces } from '../workspace/entity/workspaces.js';
import { WorkspaceMembers } from '../workspace-member/entity/workspace-members.js';
import { WorkspaceRoleGuard } from '../alert/guard/workspace-role.guard.js';

@Module({
  imports: [TypeOrmModule.forFeature([PolicyDecision, Workspaces, WorkspaceMembers])],
  controllers: [PolicyDecisionController],
  providers: [PolicyDecisionService, WorkspaceRoleGuard],
  exports: [PolicyDecisionService],
})
export class PolicyDecisionModule {}
