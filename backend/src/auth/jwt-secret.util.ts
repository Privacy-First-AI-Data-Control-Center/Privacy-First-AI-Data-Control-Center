import { ConfigService } from '@nestjs/config';

const MIN_LENGTH = 32;

/** Long enough to pass the length check, but published in this repository. */
const PUBLISHED_VALUES = new Set([
  'dev-local-jwt-secret-change-in-prod',
  '<generate-a-strong-random-secret>',
]);

/**
 * Anyone who knows this secret can sign a login token for any user, so there is
 * no fallback in any environment. Errors must never include the configured value.
 */
export function resolveJwtSecret(configService: ConfigService): string {
  const secret = configService.get<string>('JWT_SECRET')?.trim() ?? '';
  if (secret.length < MIN_LENGTH || PUBLISHED_VALUES.has(secret)) {
    throw new Error(
      `JWT_SECRET must be set to a private random value of at least ${MIN_LENGTH} characters. ` +
        `Generate one with: node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`,
    );
  }
  return secret;
}
