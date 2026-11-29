import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Devices } from '../device/entity/devices.js';
import { Integrations } from '../integrations/entities/integration.entity.js';
import { ConnectorTypes } from '../connectors/entities/connector.entity.js';
import { Events } from '../events/entities/event.entity.js';
import { Policies } from '../policy/entities/policy.entity.js';
import { Alerts } from '../alert/entities/alerts.entity.js';
import { Reports } from '../reports/entities/report.entity.js';
import { Workspaces } from '../workspace/entity/workspaces.js';
import { WorkspaceMembers } from '../workspace-member/entity/workspace-members.js';
import { MonitoringSearchController } from './monitoring-search.controller.js';
import { MonitoringSearchService } from './monitoring-search.service.js';
import { WorkspaceRoleGuard } from '../alert/guard/workspace-role.guard.js';

@Module({
  imports: [
    TypeOrmModule.forFeature([
      Devices,
      Integrations,
      ConnectorTypes,
      Events,
      Policies,
      Alerts,
      Reports,
      Workspaces,
      WorkspaceMembers,
    ]),
  ],
  controllers: [MonitoringSearchController],
  providers: [MonitoringSearchService, WorkspaceRoleGuard],
  exports: [MonitoringSearchService],
})
export class MonitoringSearchModule {}
