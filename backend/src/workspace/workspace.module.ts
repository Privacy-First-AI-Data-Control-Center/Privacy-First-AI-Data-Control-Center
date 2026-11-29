import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { WorkspaceService } from './workspace.service.js';
import { WorkspaceController } from './workspace.controller.js';
import { Workspaces } from './entity/workspaces.js';
import { WorkspaceMembers } from '../workspace-member/entity/workspace-members.js';
import { WorkspaceRoleGuard } from '../alert/guard/workspace-role.guard.js';

@Module({
  imports: [TypeOrmModule.forFeature([Workspaces, WorkspaceMembers])],
  controllers: [WorkspaceController],
  providers: [WorkspaceService, WorkspaceRoleGuard],
  exports: [WorkspaceService],
})
export class WorkspaceModule {}
