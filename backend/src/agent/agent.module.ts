import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AgentService } from './agent.service.js';
import { AgentController } from './agent.controller.js';
import { AgentInstallations } from './entity/agent-installations.js';
import { AgentCredentials } from './entity/agent-credentials.entity.js';
import { EnrollmentCodes } from './entity/enrollment-codes.entity.js';
import { AgentCredentialGuard } from './guards/agent-credential.guard.js';
import { Integrations } from '../integrations/entities/integration.entity.js';
import { Policies } from '../policy/entities/policy.entity.js';
import { PolicyVersions } from '../policy/entities/policy-version.entity.js';
import { ConnectorsModule } from '../connectors/connectors.module.js';
import { Devices } from '../device/entity/devices.js';

@Module({
  imports: [
    TypeOrmModule.forFeature([
      AgentInstallations,
      AgentCredentials,
      EnrollmentCodes,
      Integrations,
      Policies,
      PolicyVersions,
      Devices,
    ]),
    ConnectorsModule,
  ],
  controllers: [AgentController],
  providers: [AgentService, AgentCredentialGuard],
  exports: [AgentService, AgentCredentialGuard, TypeOrmModule],
})
export class AgentModule {}
