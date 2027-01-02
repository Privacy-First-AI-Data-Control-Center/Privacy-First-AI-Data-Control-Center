// @vitest-environment node
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { it, expect } from 'vitest';

it('ships install icons and never handles authenticated API traffic', () => {
  expect(readFileSync('index.html', 'utf8')).toContain('rel="manifest"');
  const manifest = JSON.parse(readFileSync('public/manifest.webmanifest', 'utf8'));
  expect(manifest.display).toBe('standalone');
  expect(manifest.icons.map((i: { sizes: string }) => i.sizes)).toEqual(['192x192', '512x512']);
  for (const icon of manifest.icons)
    expect(readFileSync('public' + icon.src).readUInt32BE(16)).toEqual(parseInt(icon.sizes));
  const handlers: Record<string, (event: unknown) => void> = {};
  runInNewContext(readFileSync('public/sw.js', 'utf8'), {
    self: {
      addEventListener: (key: string, fn: () => void) => (handlers[key] = fn),
      location: { origin: 'https://fixture.test' },
    },
    URL,
  });
  for (const mode of ['navigate', 'cors'])
    handlers.fetch({
      request: { mode, url: 'https://fixture.test/api/v1/workspaces/1/events' },
      respondWith() {
        throw Error('API interception');
      },
    });
});
