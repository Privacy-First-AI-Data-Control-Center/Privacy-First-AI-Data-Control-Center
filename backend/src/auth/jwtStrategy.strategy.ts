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
      passReqToCallback: true,
    });
  }

  async validate(req: any, payload: any): Promise<any> {
    if (payload?.tokenType === 'refresh' || payload?.type === 'password-reset') {
      throw new UnauthorizedException('Invalid access token type');
    }

    const rawToken = req.headers?.authorization?.replace(/^Bearer\s+/i, '');
    if (rawToken && this.authService.isTokenBlacklisted(rawToken, payload.id, payload.iat)) {
      throw new UnauthorizedException('Token has been revoked or session ended');
    }

    return {
      id: payload.id,
      username: payload.username,
      email: payload.email,
      role: payload.role,
    };
  }
}
