import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { IntegrationsService } from './integrations.service.js';
import { IntegrationsController } from './integrations.controller.js';
import { Integrations } from './entities/integration.entity.js';
import { IntegrationCapabilities } from './entities/integration-capability.entity.js';
import { ConnectorTypes } from '../connectors/entities/connector.entity.js';
import { Workspaces } from '../workspace/entity/workspaces.js';
import { WorkspaceMembers } from '../workspace-member/entity/workspace-members.js';
import { ConnectorsModule } from '../connectors/connectors.module.js';
import { WorkspaceRoleGuard } from '../alert/guard/workspace-role.guard.js';

@Module({
  imports: [
    TypeOrmModule.forFeature([
      Integrations,
      IntegrationCapabilities,
      ConnectorTypes,
      Workspaces,
      WorkspaceMembers,
    ]),
    ConnectorsModule,
  ],
  controllers: [IntegrationsController],
  providers: [IntegrationsService, WorkspaceRoleGuard],
  exports: [IntegrationsService, TypeOrmModule],
})
export class IntegrationsModule {}
