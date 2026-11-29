import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { RiskFindingService } from './risk-finding.service.js';
import { RiskFindingController } from './risk-finding.controller.js';
import { RiskFinding } from './entities/risk-finding.entity.js';
import { Workspaces } from '../workspace/entity/workspaces.js';
import { WorkspaceMembers } from '../workspace-member/entity/workspace-members.js';
import { WorkspaceRoleGuard } from '../alert/guard/workspace-role.guard.js';

@Module({
  imports: [TypeOrmModule.forFeature([RiskFinding, Workspaces, WorkspaceMembers])],
  controllers: [RiskFindingController],
  providers: [RiskFindingService, WorkspaceRoleGuard],
})
export class RiskFindingModule {}
