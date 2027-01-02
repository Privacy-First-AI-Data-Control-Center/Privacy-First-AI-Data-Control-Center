import { ControlController } from '../agent/control.controller.js';
import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { DeviceService } from './device.service.js';
import { DeviceController } from './device.controller.js';
import { Devices } from './entity/devices.js';
import { Workspaces } from '../workspace/entity/workspaces.js';
import { WorkspaceMembers } from '../workspace-member/entity/workspace-members.js';
import { AgentModule } from '../agent/agent.module.js';
import { WorkspaceModule } from '../workspace/workspace.module.js';
import { WorkspaceRoleGuard } from '../alert/guard/workspace-role.guard.js';

@Module({
  imports: [
    TypeOrmModule.forFeature([Devices, Workspaces, WorkspaceMembers]),
    AgentModule,
    WorkspaceModule,
  ],
  controllers: [DeviceController, ControlController],
  providers: [DeviceService, WorkspaceRoleGuard],
})
export class DeviceModule {}
