import { Invitations1900000000005 } from './database/migrations/1900000000005-Invitations.js';
import { Identity1900000000004 } from './database/migrations/1900000000004-Identity.js';
import { Protection1900000000003 } from './database/migrations/1900000000003-Protection.js';
import { Baseline1700000000000 } from './database/migrations/1700000000000-Baseline.js';
import { Pairing1900000000001 } from './database/migrations/1900000000001-Pairing.js';
import { Control1900000000002 } from './database/migrations/1900000000002-Control.js';
import { MiddlewareConsumer, Module, NestModule } from '@nestjs/common';
import { AppController } from './app.controller.js';
import { AppService } from './app.service.js';
import { RequestLoggerMiddleware } from './common/middleware/request-logger.middleware.js';
import { UserModule } from './user/user.module.js';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AddAgentCredentialsAndEnrollmentCodes1764280000000 } from './database/migrations/1764280000000-AddAgentCredentialsAndEnrollmentCodes.js';
import { AuthModule } from './auth/auth.module.js';
import { EmailModule } from './email/email.module.js';
import { WorkspaceModule } from './workspace/workspace.module.js';
import { WorkspaceMemberModule } from './workspace-member/workspace-member.module.js';

import { AlertModule } from './alert/alert.module.js';
import { AuditLogsModule } from './audit-logs/audit-logs.module.js';
import { ConnectorsModule } from './connectors/connectors.module.js';
import { EventsModule } from './events/events.module.js';
import { IntegrationsModule } from './integrations/integrations.module.js';
import { RetentionModule } from './retention/retention.module.js';
import { ScheduleModule } from '@nestjs/schedule';
import { DeviceModule } from './device/device.module.js';
import { AgentModule } from './agent/agent.module.js';
import { PairingModule } from './pairing/pairing.module.js';
import { SensitiveDataTypeModule } from './sensitive-data-type/sensitive-data-type.module.js';
import { FindingModule } from './finding/finding.module.js';
import { HealthModule } from './health/health.module.js';
import { PolicyModule } from './policy/policy.module.js';
import { DeletionRequestsModule } from './deletion-requests/deletion-requests.module.js';
import { PolicyDecisionModule } from './policy-decision/policy-decision.module.js';
import { ExportModule } from './export/export.module.js';
import { EnforcementActionModule } from './enforcement-action/enforcement-action.module.js';
import { RiskRuleModule } from './risk-rule/risk-rule.module.js';
import { RiskFindingModule } from './risk-finding/risk-finding.module.js';
import { DashboardModule } from './dashboard/dashboard.module.js';
import { ReportsModule } from './reports/reports.module.js';
import { MonitoringSearchModule } from './monitoring-search/monitoring-search.module.js';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      ignoreEnvFile: process.env.NODE_ENV === 'production',
      envFilePath: '.env',
    }),
    TypeOrmModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (configService: ConfigService) => {
        const nodeEnv = configService.get<string>('NODE_ENV', 'development');
        const allowDevSync =
          nodeEnv === 'development' &&
          configService.get<string>('TYPEORM_SYNCHRONIZE') === 'true';
        return {
          type: 'postgres' as const,
          url: configService.get<string>('DATABASE_URL'),
          autoLoadEntities: true,
          synchronize: allowDevSync,
          migrationsRun: configService.get('TYPEORM_MIGRATIONS_RUN') === 'true',
          migrations: [
            Baseline1700000000000,
            AddAgentCredentialsAndEnrollmentCodes1764280000000,
            Pairing1900000000001,
            Control1900000000002,
            Protection1900000000003,
            Identity1900000000004,
    Invitations1900000000005,
          ],
        };
      },
    }),
    ScheduleModule.forRoot(),
    UserModule,
    AuthModule,
    EmailModule,
    WorkspaceModule,
    WorkspaceMemberModule,
    AlertModule,
    AuditLogsModule,
    ConnectorsModule,
    EventsModule,
    IntegrationsModule,
    RetentionModule,
    DeviceModule,
    AgentModule,
    PairingModule,
    SensitiveDataTypeModule,
    FindingModule,
    HealthModule,
    DeletionRequestsModule,
    PolicyModule,
    ExportModule,
    PolicyDecisionModule,
    EnforcementActionModule,
    RiskRuleModule,
    RiskFindingModule,
    DashboardModule,
    ReportsModule,
    MonitoringSearchModule,
  ],
  controllers: [AppController],
  providers: [AppService],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer) {
    consumer.apply(RequestLoggerMiddleware).forRoutes('*');
  }
}
