import { Body, Controller, Post, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { EnforcementActionService } from './enforcement-action.service.js';
import { ReportEnforcementResultDto } from './dto/report-enforcement-result.dto.js';
import { EnforcementAction } from './entities/enforcement-action.entity.js';
import {
  type AgentAuthenticatedRequest,
  AgentCredentialGuard,
} from '../agent/guards/agent-credential.guard.js';

@ApiTags('Agent Enforcement')
@ApiBearerAuth()
@UseGuards(AgentCredentialGuard)
@Controller('agent/enforcement-results')
export class AgentEnforcementController {
  constructor(private readonly enforcementActionService: EnforcementActionService) {}

  @ApiOperation({ summary: 'Report whether an enforcement action succeeded' })
  @Post()
  @ApiResponse({ status: 201, description: 'Enforcement result recorded successfully' })
  async reportReuslt(
    @Body() dto: ReportEnforcementResultDto,
    @Req() req: AgentAuthenticatedRequest,
  ): Promise<EnforcementAction> {
    return await this.enforcementActionService.reportResult(dto, req.agentAuth?.workspaceId);
  }
}
