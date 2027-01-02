import { describe, expect, it } from 'vitest';
import { ClaudeCodeConnectorService } from '../../src/connectors/claude-code/connector.service.js';
import { ClaudeCodeEventMapper } from '../../src/connectors/claude-code/event-mapper.js';

describe('Stage 3: Claude Code Connector & Event Mapper', () => {
  const mapper = new ClaudeCodeEventMapper('1.0.0');
  const connectorService = new ClaudeCodeConnectorService({
    version: '1.0.0',
    eventMapper: mapper,
  });

  it('declares connector capabilities and explicitly marks blind spots as unavailable', () => {
    const metadata = connectorService.getConnectorMetadata();

    expect(metadata.slug).toBe('claude-code');
    expect(metadata.integrationMethod).toBe('native_http_hooks');

    const observed = metadata.capabilities.filter(
      (c) => c.availability === 'observed',
    );
    const unavailable = metadata.capabilities.filter(
      (c) => c.availability === 'unavailable',
    );

    expect(observed.length).toBeGreaterThanOrEqual(4);
    expect(unavailable.map((c) => c.capabilityCode)).toEqual(
      expect.arrayContaining([
        'os.camera_microphone.monitoring',
        'provider.encrypted_network_payloads',
      ]),
    );
    expect(metadata.knownLimitations.length).toBeGreaterThan(0);
  });

  it('maps PostToolUse Bash events to tool.command.completed with metadata', () => {
    const event = mapper.mapHookToEvent({
      hook_event_name: 'PostToolUse',
      session_id: 'sess-101',
      cwd: '/home/shohag-rana/app',
      tool_name: 'Bash',
      tool_input: {
        command: 'npm run build',
        description: 'Build TypeScript project',
      },
    });

    expect(event.eventType).toBe('tool.command.completed');
    expect(event.category).toBe('command_execution');
    expect(event.confidence).toBe('observed');
    expect(event.severity).toBe('info');
    expect(event.metadata).toMatchObject({
      tool: 'Bash',
      phase: 'completed',
      operation: 'execute',
      commandRiskLevel: 'normal',
      outcome: 'success',
      errorCode: 'NONE',
    });
    expect(event.metadata).not.toHaveProperty('command');
    expect(event.metadata).not.toHaveProperty('description');
    expect(event.metadata).not.toHaveProperty('workingDirectory');
    expect(JSON.stringify(event)).not.toContain('npm run build');
    expect(JSON.stringify(event)).not.toContain('/home/shohag-rana/app');
  });

  it('elevates severity to high for destructive Bash commands (e.g. rm -rf or sudo)', () => {
    const event = mapper.mapHookToEvent({
      hook_event_name: 'PreToolUse',
      session_id: 'sess-102',
      cwd: '/home/shohag-rana/app',
      tool_name: 'Bash',
      tool_input: {
        command: 'sudo rm -rf /tmp/test-dir',
      },
    });

    expect(event.eventType).toBe('tool.command.started');
    expect(event.severity).toBe('high');
  });

  it('maps Write tool events to file.write and excludes raw file content (metadata-first)', () => {
    const secretFileContent = 'OPENAI_API_KEY=sk-1234567890abcdef';

    const event = mapper.mapHookToEvent({
      hook_event_name: 'PostToolUse',
      session_id: 'sess-103',
      cwd: '/home/shohag-rana/app',
      tool_name: 'Write',
      tool_input: {
        file_path: '/home/shohag-rana/app/.env',
        content: secretFileContent,
      },
    });

    expect(event.eventType).toBe('file.write');
    expect(event.category).toBe('file_access');
    expect(event.severity).toBe('high');
    expect(event.metadata).toMatchObject({
      tool: 'Write',
      operation: 'write',
      pathClass: 'ENV_FILE',
      isSensitivePath: true,
      contentByteLength: Buffer.byteLength(secretFileContent, 'utf8'),
      fileContentCaptured: false,
    });
    expect(event.metadata).not.toHaveProperty('filePath');
    // Ensure neither raw file content nor raw file path is copied into metadata or summary
    expect(JSON.stringify(event)).not.toContain(secretFileContent);
    expect(JSON.stringify(event)).not.toContain('/home/shohag-rana/app');
  });

  it('maps Read and Grep tools to file.read and file.search using allowlisted path classes', () => {
    const readEvent = mapper.mapHookToEvent({
      hook_event_name: 'PostToolUse',
      tool_name: 'Read',
      tool_input: {
        file_path: '/workspace/src/main.ts',
        offset: 1,
        limit: 100,
      },
    });

    expect(readEvent.eventType).toBe('file.read');
    expect(readEvent.severity).toBe('info');
    expect(readEvent.metadata).toMatchObject({
      pathClass: 'SOURCE_FILE',
      isSensitivePath: false,
      fileContentCaptured: false,
    });
    expect(readEvent.metadata).not.toHaveProperty('filePath');
    expect(JSON.stringify(readEvent)).not.toContain('/workspace/src/main.ts');

    const grepEvent = mapper.mapHookToEvent({
      hook_event_name: 'PostToolUse',
      tool_name: 'Grep',
      tool_input: {
        path: '/workspace/src',
        pattern: 'PASSWORD',
      },
    });

    expect(grepEvent.eventType).toBe('file.search');
    expect(grepEvent.metadata).toMatchObject({
      tool: 'Grep',
      operation: 'search',
      pathClass: 'OTHER_FILE',
      isSensitivePath: false,
    });
    expect(grepEvent.metadata).not.toHaveProperty('targetPath');
    expect(grepEvent.metadata).not.toHaveProperty('pattern');
    expect(JSON.stringify(grepEvent)).not.toContain('PASSWORD');
  });

  it('maps WebFetch tool to network.request with hostCategory instead of raw URL', () => {
    const webEvent = mapper.mapHookToEvent({
      hook_event_name: 'PostToolUse',
      tool_name: 'WebFetch',
      tool_input: {
        url: 'https://docs.anthropic.com/en/docs/claude-code/hooks?secret=123',
      },
    });

    expect(webEvent.eventType).toBe('network.request');
    expect(webEvent.category).toBe('network_access');
    expect(webEvent.metadata).toMatchObject({
      tool: 'WebFetch',
      operation: 'network',
      hostCategory: 'PUBLIC_DOCS',
      payloadContentCaptured: false,
    });
    expect(webEvent.metadata).not.toHaveProperty('url');
    expect(JSON.stringify(webEvent)).not.toContain('anthropic.com');
    expect(JSON.stringify(webEvent)).not.toContain('secret=123');
  });
});
