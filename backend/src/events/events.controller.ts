import {
  Controller,
  Get,
  Post,
  Body,
  Headers,
  Param,
  Query,
  ParseIntPipe,
  HttpCode,
  HttpStatus,
  Req,
  UseGuards,
} from '@nestjs/common';
import { EventsService } from './events.service.js';
import { AgentEventBatchDto } from './dto/agent-event-batch.dto.js';
import { QueryEventsDto } from './dto/query-event.dto.js';
import { ApiBearerAuth, ApiTags, ApiOperation, ApiResponse } from '@nestjs/swagger';
import { JwtGuard } from '../auth/jwtGuard.guard.js';
import { RolesGuard } from '../auth/roles/roles.guard.js';
import { Roles } from '../auth/roles/roles.decorator.js';
import { Role } from '../user/enum/role.js';
import { WorkspaceMemberGuard } from '../auth/workspace-member.guard.js';
import {
  type AgentAuthenticatedRequest,
  AgentCredentialGuard,
} from '../agent/guards/agent-credential.guard.js';

@ApiTags('Events & Telemetry')
@Controller()
export class EventsController {
  constructor(private readonly eventsService: EventsService) {}

  @ApiBearerAuth()
  @UseGuards(AgentCredentialGuard)
  @ApiOperation({ summary: 'Ingest sanitized batch of telemetry events from an authenticated local agent' })
  @ApiResponse({ status: 200, description: 'Batch ingested successfully' })
  @Post('agent/events/batch')
  @HttpCode(HttpStatus.OK)
  async ingestBatch(
    @Body() batchDto: AgentEventBatchDto,
    @Req() req: AgentAuthenticatedRequest,
    @Headers('idempotency-key') idempotencyKey?: string,
  ) {
    return this.eventsService.processBatch(batchDto, req.agentAuth!, idempotencyKey);
  }

  @ApiOperation({ summary: 'List workspace events with filtering and pagination' })
  @Get('workspaces/:workspaceId/events')
  @UseGuards(JwtGuard, RolesGuard, WorkspaceMemberGuard)
  @Roles(Role.OWNER, Role.ADMIN, Role.MEMBER, Role.VIEWER)
  async getWorkspaceEvents(
    @Param('workspaceId', ParseIntPipe) workspaceId: number,
    @Query() query: QueryEventsDto,
  ) {
    return this.eventsService.findAll(workspaceId, query);
  }

  @ApiOperation({ summary: 'Get event statistics and category trends' })
  @Get('workspaces/:workspaceId/events/statistics')
  @UseGuards(JwtGuard, RolesGuard, WorkspaceMemberGuard)
  @Roles(Role.OWNER, Role.ADMIN, Role.MEMBER, Role.VIEWER)
  async getStatistics(
    @Param('workspaceId', ParseIntPipe) workspaceId: number,
    @Query('from') from?: string,
    @Query('to') to?: string,
  ) {
    return this.eventsService.getStatistics(workspaceId, from, to);
  }

  @ApiOperation({ summary: 'Get details of a single workspace-scoped event' })
  @Get('workspaces/:workspaceId/events/:eventId')
  @UseGuards(JwtGuard, RolesGuard, WorkspaceMemberGuard)
  @Roles(Role.OWNER, Role.ADMIN, Role.MEMBER, Role.VIEWER)
  async getEventDetail(
    @Param('workspaceId', ParseIntPipe) workspaceId: number,
    @Param('eventId') eventId: string,
  ) {
    return this.eventsService.findOne(workspaceId, eventId);
  }

  @ApiOperation({ summary: 'Get structured attributes for a workspace-scoped event' })
  @Get('workspaces/:workspaceId/events/:eventId/attributes')
  @UseGuards(JwtGuard, RolesGuard, WorkspaceMemberGuard)
  @Roles(Role.OWNER, Role.ADMIN, Role.MEMBER, Role.VIEWER)
  async getEventAttributes(
    @Param('workspaceId', ParseIntPipe) workspaceId: number,
    @Param('eventId') eventId: string,
  ) {
    return this.eventsService.getEventAttributes(workspaceId, eventId);
  }

  @ApiOperation({ summary: 'Get ingestion timeline and latency for a workspace-scoped event' })
  @Get('workspaces/:workspaceId/events/:eventId/timeline')
  @UseGuards(JwtGuard, RolesGuard, WorkspaceMemberGuard)
  @Roles(Role.OWNER, Role.ADMIN, Role.MEMBER, Role.VIEWER)
  async getEventTimeline(
    @Param('workspaceId', ParseIntPipe) workspaceId: number,
    @Param('eventId') eventId: string,
  ) {
    return this.eventsService.getEventTimeline(workspaceId, eventId);
  }

  @ApiOperation({ summary: 'List all normalized event types' })
  @Get('workspaces/:workspaceId/event-types')
  @UseGuards(JwtGuard, RolesGuard, WorkspaceMemberGuard)
  @Roles(Role.OWNER, Role.ADMIN, Role.MEMBER, Role.VIEWER)
  async getEventTypes() {
    return this.eventsService.getEventTypes();
  }
}
