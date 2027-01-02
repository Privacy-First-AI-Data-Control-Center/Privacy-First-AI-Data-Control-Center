import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Devices } from './entity/devices.js';
import { CreateDeviceDto } from './dto/create-device.dto.js';
import { UpdateDeviceDto } from './dto/update-device.dto.js';
import { DeviceStatus } from './enum/device-status.js';
import { AgentInstallations } from '../agent/entity/agent-installations.js';
import { AgentService } from '../agent/agent.service.js';
import { WorkspaceService } from '../workspace/workspace.service.js';

export interface EnrollDeviceResponse {
  message: string;
  device: Devices;
}

@Injectable()
export class DeviceService {
  constructor(
    @InjectRepository(Devices) private deviceRepo: Repository<Devices>,
    private agentService: AgentService,
    private workspaceService: WorkspaceService,
  ) {}

  async enrollDevice(createDeviceDto: CreateDeviceDto): Promise<EnrollDeviceResponse> {
    try {
      const deviceInfo = this.deviceRepo.create({
        ...createDeviceDto,
        workspace: { id: createDeviceDto.workspaceId },
      });

      const device = await this.deviceRepo.save(deviceInfo);

      return {
        message: 'Device enrolled successfully',
        device,
      };
    } catch {
      throw new BadRequestException('Failed to enroll device');
    }
  }

  async getAllDevices(workspaceId: string): Promise<Devices[]> {
    return await this.deviceRepo.find({
      where: {
        workspace: {
          id: parseInt(workspaceId, 10),
        },
      },
    });
  }

  async getDeviceDetails(workspaceId: string, deviceId: string): Promise<Devices> {
    const data = await this.deviceRepo.findOne({
      where: {
        id: parseInt(deviceId, 10),
        workspace: {
          id: parseInt(workspaceId, 10),
        },
      },
    });

    if (!data) {
      throw new NotFoundException('Device not found');
    }

    return data;
  }

  async updateDeviceInfo(
    workspaceId: string,
    deviceId: string,
    updateDeviceDto: UpdateDeviceDto,
  ): Promise<string> {
    const device = await this.getDeviceDetails(workspaceId, deviceId);
    const res = (
      await this.deviceRepo.update({ id: device.id }, updateDeviceDto)
    ).affected;
    if (res != null && res > 0) {
      return 'updated successfully';
    }
    return 'Failed to update';
  }

  async getDeviceStatus(workspaceId: string, deviceId: string): Promise<DeviceStatus> {
    const data = await this.deviceRepo.findOne({
      where: {
        id: parseInt(deviceId, 10),
        workspace: {
          id: parseInt(workspaceId, 10),
        },
      },
      select: {
        id: true,
        deviceStatus: true,
      },
    });

    if (!data) {
      throw new NotFoundException('Device not found');
    }
    return data.deviceStatus;
  }

  async getAgentList(workspaceId: string, deviceId: string): Promise<AgentInstallations[]> {
    const workspace = await this.workspaceService.getWorkspaceById(workspaceId);
    if (!workspace) {
      throw new NotFoundException('Workspace not found');
    }
    // Enforce strict workspace ownership on the requested device before returning installations
    await this.getDeviceDetails(workspaceId, deviceId);
    return await this.agentService.getAgentList(deviceId);
  }

  async issueEnrollmentCode(workspaceId: number, deviceId: number, createdByUserId?: number) {
    return this.agentService.issueEnrollmentCode(workspaceId, deviceId, createdByUserId);
  }

  async revokeDevice(workspaceId: string, deviceId: string): Promise<string> {
    const device = await this.deviceRepo.findOne({
      where: {
        id: parseInt(deviceId, 10),
        workspace: {
          id: parseInt(workspaceId, 10),
        },
      },
    });

    if (!device) {
      throw new NotFoundException(
        `Device with id ${deviceId} not found in workspace ${workspaceId}`,
      );
    }

    device.deviceStatus = DeviceStatus.REVOKED;
    device.revokedAt = new Date();
    await this.deviceRepo.save(device);

    await this.agentService.revokeDeviceAgents(parseInt(deviceId, 10));

    return 'Device credentials revoked successfully';
  }
}
