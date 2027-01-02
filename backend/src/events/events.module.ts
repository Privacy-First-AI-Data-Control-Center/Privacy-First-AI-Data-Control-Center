import { Module } from '@nestjs/common';
import { EventsService } from './events.service.js';
import { EventsController } from './events.controller.js';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Events } from './entities/event.entity.js';
import { EventTypes } from './entities/event-type.entity.js';
import { EventSources } from './entities/event-source.entity.js';
import { EventAttributes } from './entities/event-attribute.entity.js';
import { Workspaces } from '../workspace/entity/workspaces.js';
import { WorkspaceMembers } from '../workspace-member/entity/workspace-members.js';
import { Integrations } from '../integrations/entities/integration.entity.js';
import { Devices } from '../device/entity/devices.js';
import { ConnectorTypes } from '../connectors/entities/connector.entity.js';
import { PolicyDecision } from '../policy-decision/entities/policy-decision.entity.js';
import { EnforcementAction } from '../enforcement-action/entities/enforcement-action.entity.js';
import { PolicyVersions } from '../policy/entities/policy-version.entity.js';
import { Alerts } from '../alert/entities/alerts.entity.js';
import { RiskRule } from '../risk-rule/entities/risk-rule.entity.js';
import { RiskFinding } from '../risk-finding/entities/risk-finding.entity.js';
import { SensitiveDataType } from '../sensitive-data-type/entity/SensitiveDataType.js';
import { Findings } from '../finding/entities/finding.entity.js';
import { AgentInstallations } from '../agent/entity/agent-installations.js';
import { AgentModule } from '../agent/agent.module.js';
import { AlertModule } from '../alert/alert.module.js';
import { WorkspaceMemberGuard } from '../auth/workspace-member.guard.js';

@Module({
  imports: [
    TypeOrmModule.forFeature([
      Events,
      EventTypes,
      EventSources,
      EventAttributes,
      Workspaces,
      WorkspaceMembers,
      Integrations,
      Devices,
      ConnectorTypes,
      PolicyDecision,
      EnforcementAction,
      PolicyVersions,
      Alerts,
      RiskRule,
      RiskFinding,
      SensitiveDataType,
      Findings,
      AgentInstallations,
    ]),
    AgentModule,
    AlertModule,
  ],
  controllers: [EventsController],
  providers: [EventsService, WorkspaceMemberGuard],
  exports: [TypeOrmModule, EventsService],
})
export class EventsModule {}
