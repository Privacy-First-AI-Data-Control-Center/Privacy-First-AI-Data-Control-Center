import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { PolicyService } from './policy.service.js';
import { PolicyController } from './policy.controller.js';
import { Policies } from './entities/policy.entity.js';
import { PolicyVersions } from './entities/policy-version.entity.js';
import { PolicyRules } from './entities/policy-rule.entity.js';
import { Workspaces } from '../workspace/entity/workspaces.js';
import { WorkspaceMembers } from '../workspace-member/entity/workspace-members.js';
import { EmailModule } from '../email/email.module.js';
import { WorkspaceRoleGuard } from '../alert/guard/workspace-role.guard.js';

@Module({
  imports: [
    TypeOrmModule.forFeature([Policies, PolicyVersions, PolicyRules, Workspaces, WorkspaceMembers]),
    EmailModule,
  ],
  controllers: [PolicyController],
  providers: [PolicyService, WorkspaceRoleGuard],
})
export class PolicyModule {}
