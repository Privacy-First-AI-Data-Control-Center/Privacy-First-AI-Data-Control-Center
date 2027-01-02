import { UseInterceptors } from '@nestjs/common';
import { ControlAuditInterceptor } from '../common/interceptors/control-audit.interceptor.js';
import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  UseGuards,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { WorkspaceMemberService } from './workspace-member.service.js';
import { CreateWorkspaceMemberDto } from './dto/create-workspace-member.dto.js';
import { WorkspaceMembers } from './entity/workspace-members.js';
import { JwtGuard } from '../auth/jwtGuard.guard.js';
import { WorkspaceRoleGuard } from '../alert/guard/workspace-role.guard.js';
import { WorkspaceRoles } from '../alert/guard/workspace-roles.decorator.js';
import { Role } from '../user/enum/role.js';
import { UpdateWorkspaceMemberDto } from './dto/update-workpsace-member.dto.js';

@UseInterceptors(ControlAuditInterceptor)
@ApiTags('Workspace Members')
@Controller([
  'workspaces/:workspaceId/members',
  'workspace/:workspaceId/members',
])
@UseGuards(JwtGuard, WorkspaceRoleGuard)
export class WorkspaceMemberController {
  constructor(
    private readonly workspaceMemberService: WorkspaceMemberService,
  ) {}

  @Post()
  @WorkspaceRoles(Role.OWNER, Role.ADMIN)
  async addMember(
    @Param('workspaceId') workspaceId: string,
    @Body() createWorkspaceMemberDto: CreateWorkspaceMemberDto,
  ): Promise<string> {
    createWorkspaceMemberDto.workspaceId = parseInt(workspaceId, 10);
    return await this.workspaceMemberService.addMember(
      createWorkspaceMemberDto,
    );
  }

  @Get()
  @WorkspaceRoles(Role.OWNER, Role.ADMIN)
  async getAllMembers(
    @Param('workspaceId') workspaceId: string,
  ): Promise<WorkspaceMembers[]> {
    return await this.workspaceMemberService.getAllMembers(workspaceId);
  }

  @Delete('/:memberId')
  @WorkspaceRoles(Role.OWNER, Role.ADMIN)
  async removeMember(
    @Param('workspaceId') workspaceId: string,
    @Param('memberId') memberId: string,
  ): Promise<string> {
    return await this.workspaceMemberService.removeMember(
      workspaceId,
      memberId,
    );
  }

  @Patch('/:memberId')
  @WorkspaceRoles(Role.OWNER, Role.ADMIN)
  async updateMemberRole(
    @Param('workspaceId') workspaceId: string,
    @Param('memberId') memberId: string,
    @Body() updateWorkspaceMemberDto: UpdateWorkspaceMemberDto,
  ): Promise<string> {
    return await this.workspaceMemberService.updateMemberRole(
      workspaceId,
      memberId,
      updateWorkspaceMemberDto,
    );
  }
}
