import { InvitationController } from './invitation.controller.js';
import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { WorkspaceMemberService } from './workspace-member.service.js';
import { WorkspaceMemberController } from './workspace-member.controller.js';
import { WorkspaceMembers } from './entity/workspace-members.js';
import { Workspaces } from '../workspace/entity/workspaces.js';
import { EmailModule } from '../email/email.module.js';
import { WorkspaceRoleGuard } from '../alert/guard/workspace-role.guard.js';

@Module({
  imports: [
    TypeOrmModule.forFeature([WorkspaceMembers, Workspaces]),
    EmailModule,
  ],
  controllers: [WorkspaceMemberController, InvitationController],
  providers: [WorkspaceMemberService, WorkspaceRoleGuard],
})
export class WorkspaceMemberModule {}
