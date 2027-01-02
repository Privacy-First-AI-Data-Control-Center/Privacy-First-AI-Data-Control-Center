import { UseInterceptors } from '@nestjs/common';
import { ControlAuditInterceptor } from '../common/interceptors/control-audit.interceptor.js';
import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  WorkspaceService,
  type WorkspaceWithRole,
} from './workspace.service.js';
import { JwtGuard } from '../auth/jwtGuard.guard.js';
import { WorkspaceRoleGuard } from '../alert/guard/workspace-role.guard.js';
import { WorkspaceRoles } from '../alert/guard/workspace-roles.decorator.js';
import { Role } from '../user/enum/role.js';
import { CreateWorkspaceDto } from './dto/create-workspace.dto.js';
import { UpdateWorkspaceDto } from './dto/update-workspace.sto.js';
import { CurrentUser } from '../common/decorators/current-user.decorator.js';

@UseInterceptors(ControlAuditInterceptor)
@ApiTags('Workspaces')
@Controller(['workspaces', 'workspace'])
@UseGuards(JwtGuard)
export class WorkspaceController {
  constructor(private readonly workspaceService: WorkspaceService) {}

  @ApiOperation({
    summary: 'Create a new workspace and assign creator as OWNER',
  })
  @Post()
  async createWorkspace(
    @CurrentUser('id') userId: number,
    @Body() createWorkspaceDto: CreateWorkspaceDto,
  ): Promise<WorkspaceWithRole> {
    return await this.workspaceService.createWorkspace({
      ...createWorkspaceDto,
      ownerUserId: userId,
    });
  }

  @ApiOperation({
    summary: 'List workspaces accessible to the authenticated user',
  })
  @Get()
  async getMyWorkspaces(
    @CurrentUser('id') userId: number,
  ): Promise<WorkspaceWithRole[]> {
    return await this.workspaceService.getMyWorkpaces(userId);
  }

  @ApiOperation({ summary: 'View details of a workspace the user belongs to' })
  @Get('/:id')
  @UseGuards(WorkspaceRoleGuard)
  @WorkspaceRoles(Role.OWNER, Role.ADMIN, Role.MEMBER, Role.VIEWER)
  async getWorkspaceById(
    @Param('id', ParseIntPipe) id: number,
    @Req() req: { workspaceRole: Role },
  ): Promise<WorkspaceWithRole> {
    return await this.workspaceService.getWorkspaceByIdForUser(
      id,
      req.workspaceRole,
    );
  }

  @ApiOperation({ summary: 'Delete a workspace (workspace OWNER only)' })
  @Delete('/:id')
  @UseGuards(WorkspaceRoleGuard)
  @WorkspaceRoles(Role.OWNER)
  async deleteWorkspace(
    @Param('id', ParseIntPipe) id: number,
  ): Promise<string> {
    return await this.workspaceService.deleteWorkspace(id);
  }

  @ApiOperation({
    summary: 'Update a workspace (workspace OWNER or ADMIN only)',
  })
  @Patch('/:id')
  @UseGuards(WorkspaceRoleGuard)
  @WorkspaceRoles(Role.OWNER, Role.ADMIN)
  async updateWorkspace(
    @Param('id', ParseIntPipe) id: number,
    @Body() updateWorkspaceDto: UpdateWorkspaceDto,
  ): Promise<string> {
    return await this.workspaceService.updateWorkspace(id, updateWorkspaceDto);
  }
}
