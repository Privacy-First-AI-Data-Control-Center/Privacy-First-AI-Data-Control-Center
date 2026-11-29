import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { EnforcementActionService } from './enforcement-action.service.js';
import { EnforcementActionController } from './enforcement-action.controller.js';
import { EnforcementAction } from './entities/enforcement-action.entity.js';
import { PolicyDecision } from '../policy-decision/entities/policy-decision.entity.js';
import { Workspaces } from '../workspace/entity/workspaces.js';
import { WorkspaceMembers } from '../workspace-member/entity/workspace-members.js';
import { AgentEnforcementController } from './agent-enforcement.controller.js';
import { AgentModule } from '../agent/agent.module.js';
import { WorkspaceRoleGuard } from '../alert/guard/workspace-role.guard.js';

@Module({
  imports: [
    TypeOrmModule.forFeature([EnforcementAction, PolicyDecision, Workspaces, WorkspaceMembers]),
    AgentModule,
  ],
  controllers: [EnforcementActionController, AgentEnforcementController],
  providers: [EnforcementActionService, WorkspaceRoleGuard],
})
export class EnforcementActionModule {}
