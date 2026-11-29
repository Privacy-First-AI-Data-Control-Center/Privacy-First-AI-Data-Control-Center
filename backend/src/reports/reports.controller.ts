import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  StreamableFile,
  UseGuards,
} from '@nestjs/common';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { ReportsService } from './reports.service.js';
import { CreateReportDto } from './dto/create-report.dto.js';
import { UpdateReportDto } from './dto/update-report.dto.js';
import { JwtGuard } from '../auth/jwtGuard.guard.js';
import { WorkspaceRoleGuard } from '../alert/guard/workspace-role.guard.js';
import { WorkspaceRoles } from '../alert/guard/workspace-roles.decorator.js';
import { Role } from '../user/enum/role.js';
import { CurrentUser } from '../common/decorators/current-user.decorator.js';

@ApiTags('Reports')
@Controller('workspaces/:workspaceId/reports')
@UseGuards(JwtGuard, WorkspaceRoleGuard)
export class ReportsController {
  constructor(private readonly reportsService: ReportsService) {}

  @ApiOperation({ summary: 'Create a saved report definition' })
  @ApiResponse({ status: 201, description: 'Report definition created' })
  @WorkspaceRoles(Role.OWNER, Role.ADMIN)
  @Post()
  async create(
    @Param('workspaceId', ParseIntPipe) workspaceId: number,
    @Body() dto: CreateReportDto,
    @CurrentUser('id') userId: number,
  ) {
    return this.reportsService.create(workspaceId, dto, userId);
  }

  @ApiOperation({ summary: 'List saved report definitions for a workspace' })
  @WorkspaceRoles(Role.OWNER, Role.ADMIN, Role.MEMBER, Role.VIEWER)
  @Get()
  async findAll(@Param('workspaceId', ParseIntPipe) workspaceId: number) {
    return this.reportsService.findAll(workspaceId);
  }

  @ApiOperation({ summary: 'View a single report definition and its recent runs' })
  @WorkspaceRoles(Role.OWNER, Role.ADMIN, Role.MEMBER, Role.VIEWER)
  @Get(':reportId')
  async findOne(
    @Param('workspaceId', ParseIntPipe) workspaceId: number,
    @Param('reportId', ParseIntPipe) reportId: number,
  ) {
    return this.reportsService.findOne(workspaceId, reportId);
  }

  @ApiOperation({ summary: 'Update a saved report definition' })
  @WorkspaceRoles(Role.OWNER, Role.ADMIN)
  @Patch(':reportId')
  async update(
    @Param('workspaceId', ParseIntPipe) workspaceId: number,
    @Param('reportId', ParseIntPipe) reportId: number,
    @Body() dto: UpdateReportDto,
    @CurrentUser('id') userId: number,
  ) {
    return this.reportsService.update(workspaceId, reportId, dto, userId);
  }

  @ApiOperation({ summary: 'Delete a saved report definition (soft delete)' })
  @WorkspaceRoles(Role.OWNER, Role.ADMIN)
  @Delete(':reportId')
  async remove(
    @Param('workspaceId', ParseIntPipe) workspaceId: number,
    @Param('reportId', ParseIntPipe) reportId: number,
    @CurrentUser('id') userId: number,
  ) {
    return this.reportsService.remove(workspaceId, reportId, userId);
  }

  @ApiOperation({ summary: 'Start generating a new report run' })
  @ApiResponse({ status: 201, description: 'Report run queued (PENDING)' })
  @WorkspaceRoles(Role.OWNER, Role.ADMIN)
  @Post(':reportId/runs')
  @HttpCode(HttpStatus.CREATED)
  async triggerRun(
    @Param('workspaceId', ParseIntPipe) workspaceId: number,
    @Param('reportId', ParseIntPipe) reportId: number,
    @CurrentUser('id') userId: number,
  ) {
    return this.reportsService.triggerRun(workspaceId, reportId, userId);
  }

  @ApiOperation({ summary: 'List all generated runs for a report' })
  @WorkspaceRoles(Role.OWNER, Role.ADMIN, Role.MEMBER, Role.VIEWER)
  @Get(':reportId/runs')
  async findRuns(
    @Param('workspaceId', ParseIntPipe) workspaceId: number,
    @Param('reportId', ParseIntPipe) reportId: number,
  ) {
    return this.reportsService.findRuns(workspaceId, reportId);
  }

  @ApiOperation({ summary: 'View status and details of one report run' })
  @WorkspaceRoles(Role.OWNER, Role.ADMIN, Role.MEMBER, Role.VIEWER)
  @Get(':reportId/runs/:runId')
  async findOneRun(
    @Param('workspaceId', ParseIntPipe) workspaceId: number,
    @Param('reportId', ParseIntPipe) reportId: number,
    @Param('runId', ParseIntPipe) runId: number,
  ) {
    return this.reportsService.findOneRun(workspaceId, reportId, runId);
  }

  @ApiOperation({ summary: 'Download a completed report file (JSON or CSV)' })
  @WorkspaceRoles(Role.OWNER, Role.ADMIN, Role.MEMBER, Role.VIEWER)
  @Get(':reportId/runs/:runId/download')
  async downloadRun(
    @Param('workspaceId', ParseIntPipe) workspaceId: number,
    @Param('reportId', ParseIntPipe) reportId: number,
    @Param('runId', ParseIntPipe) runId: number,
    @CurrentUser('id') userId: number,
  ): Promise<StreamableFile> {
    return this.reportsService.downloadRun(workspaceId, reportId, runId, userId);
  }
}
