/**
 * Development stays on this machine. Hosted deployments must accept outside
 * traffic: they set NODE_ENV=production, or HOST explicitly.
 */
export function resolveListenHost(env: Record<string, string | undefined>): string {
  return env.HOST?.trim() || (env.NODE_ENV === 'production' ? '0.0.0.0' : '127.0.0.1');
}
