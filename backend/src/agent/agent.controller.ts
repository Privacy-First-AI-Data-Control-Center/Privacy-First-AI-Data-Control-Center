import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { AgentService } from './agent.service.js';
import { CompleteEnrollmentDto } from './dto/complete-enrollment.dto.js';
import { AgentHeartbeatDto } from './dto/agent-heartbeat.dto.js';
import { AgentDiagnosticsDto } from './dto/agent-diagnostics.dto.js';
import {
  type AgentAuthenticatedRequest,
  AgentCredentialGuard,
} from './guards/agent-credential.guard.js';

@ApiTags('Agent')
@Controller('agent')
export class AgentController {
  constructor(private readonly agentService: AgentService) {}

  @ApiOperation({
    summary: 'Complete device-agent enrollment by exchanging a one-time enrollment code for a device credential',
  })
  @ApiResponse({ status: 201, description: 'Device agent enrollment completed and scoped credential issued' })
  @Post('enrollments/complete')
  async completeEnrollment(@Body() dto: CompleteEnrollmentDto) {
    return this.agentService.completeEnrollment(dto);
  }

  @ApiBearerAuth()
  @UseGuards(AgentCredentialGuard)
  @ApiOperation({ summary: 'Rotate active device-scoped agent credential' })
  @ApiResponse({ status: 200, description: 'New credential issued and previous token revoked' })
  @Post('credentials/rotate')
  @HttpCode(HttpStatus.OK)
  async rotateCredential(@Req() req: AgentAuthenticatedRequest) {
    return this.agentService.rotateAgentCredential(req.agentAuth!);
  }

  @ApiBearerAuth()
  @UseGuards(AgentCredentialGuard)
  @ApiOperation({ summary: 'Send authenticated agent health and presence heartbeat' })
  @ApiResponse({ status: 200, description: 'Heartbeat acknowledged' })
  @Post('heartbeat')
  @HttpCode(HttpStatus.OK)
  async heartbeat(
    @Body() dto: AgentHeartbeatDto,
    @Req() req: AgentAuthenticatedRequest,
  ) {
    return this.agentService.recordHeartbeat(dto, req.agentAuth!);
  }

  @ApiBearerAuth()
  @UseGuards(AgentCredentialGuard)
  @ApiOperation({ summary: 'Retrieve configuration for the authenticated agent' })
  @Get('config')
  async getAgentConfig(@Req() req: AgentAuthenticatedRequest) {
    return this.agentService.getAgentConfig(req.agentAuth!);
  }

  @ApiBearerAuth()
  @UseGuards(AgentCredentialGuard)
  @ApiOperation({ summary: 'Submit sanitized agent diagnostic information' })
  @ApiResponse({ status: 200, description: 'Diagnostics recorded successfully' })
  @Post('diagnostics')
  @HttpCode(HttpStatus.OK)
  async recordDiagnostics(
    @Body() dto: AgentDiagnosticsDto,
    @Req() req: AgentAuthenticatedRequest,
  ) {
    return this.agentService.recordDiagnostics(dto, req.agentAuth!);
  }

  @ApiBearerAuth()
  @UseGuards(AgentCredentialGuard)
  @ApiOperation({ summary: 'Retrieve workspace-scoped connector configuration for the authenticated agent' })
  @Get('connectors')
  async getConnectorsConfig(@Req() req: AgentAuthenticatedRequest) {
    return this.agentService.getAgentConnectorsConfig(req.agentAuth!);
  }

  @ApiBearerAuth()
  @UseGuards(AgentCredentialGuard)
  @ApiOperation({ summary: 'Retrieve versioned active policies for the authenticated agent workspace' })
  @Get('policies/active')
  async getActivePolicies(@Req() req: AgentAuthenticatedRequest) {
    const auth = req.agentAuth!;
    return this.agentService.getActivePolicies(auth.workspaceId, String(auth.deviceId));
  }
}
