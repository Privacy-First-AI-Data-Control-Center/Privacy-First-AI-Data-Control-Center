import { ConfigService } from '@nestjs/config';

export const DEV_DEFAULT_JWT_SECRET = 'dev-local-jwt-secret-change-in-prod';

export function resolveJwtSecret(configService: ConfigService): string {
  const configured = configService.get<string>('JWT_SECRET')?.trim();
  if (configured && configured.length > 0) {
    return configured;
  }

  const nodeEnv = (configService.get<string>('NODE_ENV', 'development') ?? 'development').toLowerCase();
  if (nodeEnv === 'production') {
    throw new Error('JWT_SECRET environment variable must be configured in production');
  }

  return DEV_DEFAULT_JWT_SECRET;
}
