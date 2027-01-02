import { isIP } from 'node:net';
import {
  Body,
  Controller,
  Get,
  Header,
  HttpException,
  Inject,
  Injectable,
  Param,
  ParseIntPipe,
  Post,
  Req,
  UseGuards,
  ValidationPipe,
  BadRequestException,
} from '@nestjs/common';
import type { CanActivate, ExecutionContext, Type } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import type { Request } from 'express';
import { hashAgentSecret } from '../agent/guards/agent-credential.guard.js';
import { JwtGuard } from '../auth/jwtGuard.guard.js';
import { PairingService } from './pairing.service.js';
import {
  StartPairing,
  PairingDecision,
  RedeemPairing,
  HEX,
} from './pairing.dto.js';

// Only the private Compose API trusts the single address overwritten by Nginx. Counters are
// shared by all API instances and commit even when a later guard rejects.
@Injectable()
export class PairingThrottle implements CanActivate {
  constructor(@InjectDataSource() private readonly db: DataSource) {}
  async canActivate(context: ExecutionContext) {
    const req = context.switchToHttp().getRequest<Request>();
    const action = context.getHandler().name;
    const max = action === 'start' ? 10 : action === 'redeem' ? 180 : 60;
    const edge = req.headers['x-forwarded-for'];
    const peer =
      process.env.PFAI_TRUST_EDGE === 'true' &&
      typeof edge === 'string' &&
      isIP(edge)
        ? edge
        : req.socket.remoteAddress;
    const bucket = hashAgentSecret(`${action}:${peer}`);
    const rows = await this.db.query(
      `INSERT INTO pairing_limits AS p (bucket,until,hits) VALUES ($1,now()+interval '1 minute',1)
 ON CONFLICT (bucket) DO UPDATE SET hits=CASE WHEN p.until<=now() THEN 1 ELSE p.hits+1 END,
 until=CASE WHEN p.until<=now() THEN excluded.until ELSE p.until END
 WHERE p.until<=now() OR p.hits<$2 RETURNING hits`,
      [bucket, max],
    );
    if (!rows.length) throw new HttpException('Too many pairing requests', 429);
    if (rows[0].hits === 1)
      await this.db.query('DELETE FROM pairing_limits WHERE until<now()');
    if (
      req.params.reference !== undefined &&
      !HEX.test(String(req.params.reference))
    )
      throw new BadRequestException();
    return true;
  }
}
function validate(expectedType: Type) {
  return new ValidationPipe({
    expectedType,
    transform: true,
    whitelist: true,
    forbidNonWhitelisted: true,
  });
}
type AuthRequest = { user: { id: number } };
@Controller()
@UseGuards(PairingThrottle)
export class PairingController {
  constructor(
    @Inject(PairingService) private readonly service: PairingService,
  ) {}
  @Post('pairing/start')
  @Header('Cache-Control', 'no-store')
  start(@Body(validate(StartPairing)) input: StartPairing) {
    return this.service.start(input);
  }
  @Get('pairing/:reference')
  @UseGuards(JwtGuard)
  @Header('Cache-Control', 'no-store')
  inspect(@Param('reference') reference: string, @Req() req: AuthRequest) {
    return this.service.inspect(reference, req.user.id);
  }
  @Post('workspaces/:workspaceId/pairing/:reference/decision')
  @UseGuards(JwtGuard)
  @Header('Cache-Control', 'no-store')
  decide(
    @Param('workspaceId', ParseIntPipe) workspaceId: number,
    @Param('reference') reference: string,
    @Req() req: AuthRequest,
    @Body(validate(PairingDecision)) decision: PairingDecision,
  ) {
    return this.service.decide(reference, workspaceId, req.user.id, decision);
  }
  @Post('pairing/redeem')
  @Header('Cache-Control', 'no-store')
  redeem(@Body(validate(RedeemPairing)) input: RedeemPairing) {
    return this.service.redeem(input);
  }
}
