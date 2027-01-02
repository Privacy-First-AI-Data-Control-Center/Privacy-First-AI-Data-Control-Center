import { ControlAuditInterceptor } from '../common/interceptors/control-audit.interceptor.js';
import {
  UseInterceptors,
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { DeviceService, type EnrollDeviceResponse } from './device.service.js';
import { CreateDeviceDto } from './dto/create-device.dto.js';
import { Devices } from './entity/devices.js';
import { UpdateDeviceDto } from './dto/update-device.dto.js';
import { DeviceStatus } from './enum/device-status.js';
import { JwtGuard } from '../auth/jwtGuard.guard.js';
import { WorkspaceRoleGuard } from '../alert/guard/workspace-role.guard.js';
import { WorkspaceRoles } from '../alert/guard/workspace-roles.decorator.js';
import { Role } from '../user/enum/role.js';
import { AgentInstallations } from '../agent/entity/agent-installations.js';

@ApiTags('Workspace Devices (Member 1)')
@Controller([
  'workspaces/:workspaceId/devices',
  'workspaces/:workspaceId/device',
])
@UseInterceptors(ControlAuditInterceptor)
@UseGuards(JwtGuard, WorkspaceRoleGuard)
export class DeviceController {
  constructor(private readonly deviceService: DeviceService) {}

  @ApiOperation({ summary: 'Start enrolling a device in the workspace' })
  @Post('enroll')
  @WorkspaceRoles(Role.OWNER, Role.ADMIN)
  async enrollDevice(
    @Param('workspaceId') workspaceId: string,
    @Body() createDeviceDto: CreateDeviceDto,
  ): Promise<EnrollDeviceResponse> {
    createDeviceDto.workspaceId = parseInt(workspaceId, 10);
    return await this.deviceService.enrollDevice(createDeviceDto);
  }

  @ApiOperation({ summary: 'List enrolled devices in the workspace' })
  @Get()
  @WorkspaceRoles(Role.OWNER, Role.ADMIN, Role.MEMBER)
  async getAllDevices(
    @Param('workspaceId') workspaceId: string,
  ): Promise<Devices[]> {
    return await this.deviceService.getAllDevices(workspaceId);
  }

  @ApiOperation({ summary: "View an enrolled device's details" })
  @Get('/:deviceId')
  @WorkspaceRoles(Role.OWNER, Role.ADMIN, Role.MEMBER)
  async getDeviceDetails(
    @Param('workspaceId') workspaceId: string,
    @Param('deviceId') deviceId: string,
  ): Promise<Devices> {
    return await this.deviceService.getDeviceDetails(workspaceId, deviceId);
  }

  @ApiOperation({ summary: 'Change device name or device settings' })
  @Patch('/:deviceId')
  @WorkspaceRoles(Role.OWNER, Role.ADMIN)
  async updateDeviceInfo(
    @Param('workspaceId') workspaceId: string,
    @Param('deviceId') deviceId: string,
    @Body() updateDeviceDto: UpdateDeviceDto,
  ): Promise<string> {
    return await this.deviceService.updateDeviceInfo(
      workspaceId,
      deviceId,
      updateDeviceDto,
    );
  }

  @ApiOperation({
    summary:
      'Issue a one-time short-lived enrollment code for a workspace device',
  })
  @ApiResponse({
    status: 201,
    description: 'One-time enrollment code generated',
  })
  @Post('/:deviceId/enrollment-code')
  @WorkspaceRoles(Role.OWNER, Role.ADMIN)
  async issueEnrollmentCode(
    @Param('workspaceId', ParseIntPipe) workspaceId: number,
    @Param('deviceId', ParseIntPipe) deviceId: number,
    @Req() req: { user?: { id?: number } },
  ) {
    return this.deviceService.issueEnrollmentCode(
      workspaceId,
      deviceId,
      req.user?.id,
    );
  }

  @ApiOperation({ summary: 'Revoke a device agent credentials' })
  @ApiResponse({
    status: 200,
    description: 'Device credentials revoked successfully',
  })
  @ApiResponse({ status: 404, description: 'Device not found in workspace' })
  @Post('/:deviceId/revoke')
  @WorkspaceRoles(Role.OWNER, Role.ADMIN)
  @HttpCode(HttpStatus.OK)
  async revokeDevice(
    @Param('workspaceId') workspaceId: string,
    @Param('deviceId') deviceId: string,
  ): Promise<string> {
    return await this.deviceService.revokeDevice(workspaceId, deviceId);
  }

  @ApiOperation({ summary: 'View device and monitoring-agent status' })
  @Get('/:deviceId/status')
  @WorkspaceRoles(Role.OWNER, Role.ADMIN, Role.MEMBER)
  async getDeviceStatus(
    @Param('workspaceId') workspaceId: string,
    @Param('deviceId') deviceId: string,
  ): Promise<DeviceStatus> {
    return await this.deviceService.getDeviceStatus(workspaceId, deviceId);
  }

  @ApiOperation({ summary: 'List software-agent installations for a device' })
  @Get('/:deviceId/installations')
  @WorkspaceRoles(Role.OWNER, Role.ADMIN)
  async getAgentList(
    @Param('workspaceId') workspaceId: string,
    @Param('deviceId') deviceId: string,
  ): Promise<AgentInstallations[]> {
    return this.deviceService.getAgentList(workspaceId, deviceId);
  }
}
