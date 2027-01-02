import { Controller, Get, Param, ParseIntPipe, Query, UseGuards } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { JwtGuard } from '../auth/jwtGuard.guard.js';
import { WorkspaceRoleGuard } from '../alert/guard/workspace-role.guard.js';
import { WorkspaceRoles } from '../alert/guard/workspace-roles.decorator.js';
import { Role } from '../user/enum/role.js';
import { MonitoringSearchService } from './monitoring-search.service.js';
import { GlobalSearchDto } from './dto/global-search.dto.js';

@ApiTags('Monitoring Coverage & Search (M4)')
@UseGuards(JwtGuard, WorkspaceRoleGuard)
@Controller('workspaces/:workspaceId')
export class MonitoringSearchController {
  constructor(private readonly service: MonitoringSearchService) {}

  // Guide section 8: monitoring coverage is O/A/M.
  @ApiOperation({ summary: 'View overall monitoring coverage and gaps for a workspace' })
  @WorkspaceRoles(Role.OWNER, Role.ADMIN, Role.MEMBER)
  @Get('monitoring/coverage')
  async getWorkspaceCoverage(
    @Param('workspaceId', ParseIntPipe) workspaceId: number,
  ) {
    return this.service.getWorkspaceCoverage(workspaceId);
  }

  @ApiOperation({ summary: 'View monitoring coverage for a single device (by ID or deviceName)' })
  @WorkspaceRoles(Role.OWNER, Role.ADMIN, Role.MEMBER)
  @Get('monitoring/coverage/:deviceId')
  async getDeviceCoverage(
    @Param('workspaceId', ParseIntPipe) workspaceId: number,
    @Param('deviceId') deviceId: string,
  ) {
    return this.service.getDeviceCoverage(workspaceId, deviceId);
  }

  @ApiOperation({
    summary: 'Search across workspace events, policies, integrations, alerts, and reports',
  })
  @WorkspaceRoles(Role.OWNER, Role.ADMIN, Role.MEMBER, Role.VIEWER)
  @Get('search')
  async globalSearch(
    @Param('workspaceId', ParseIntPipe) workspaceId: number,
    @Query() query: GlobalSearchDto,
  ) {
    return this.service.globalSearch(workspaceId, query);
  }
}
