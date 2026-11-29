import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { FindingService } from './finding.service.js';
import { FindingController } from './finding.controller.js';
import { Findings } from './entities/finding.entity.js';
import { Workspaces } from '../workspace/entity/workspaces.js';
import { WorkspaceMembers } from '../workspace-member/entity/workspace-members.js';
import { WorkspaceRoleGuard } from '../alert/guard/workspace-role.guard.js';

@Module({
  imports: [TypeOrmModule.forFeature([Findings, Workspaces, WorkspaceMembers])],
  controllers: [FindingController],
  providers: [FindingService, WorkspaceRoleGuard],
})
export class FindingModule {}
