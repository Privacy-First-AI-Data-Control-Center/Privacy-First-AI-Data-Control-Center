import { Injectable, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PassportStrategy } from '@nestjs/passport';
import { ExtractJwt, Strategy } from 'passport-jwt';
import { AuthService } from './auth.service.js';
import { resolveJwtSecret } from './jwt-secret.util.js';

@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy) {
  constructor(
    private readonly authService: AuthService,
    configService: ConfigService,
  ) {
    super({
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      secretOrKey: resolveJwtSecret(configService),
      ignoreExpiration: false,
      algorithms: ['HS256'],
    });
  }

  async validate(payload: { id: number; sid: string; tokenType: string }) {
    if (payload.tokenType !== 'access')
      throw new UnauthorizedException('Invalid access token type');
    return this.authService.sessionUser(payload.id, payload.sid);
  }
}
