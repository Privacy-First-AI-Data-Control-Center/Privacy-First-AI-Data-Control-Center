import { execFileSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import type { KeyEntry } from './queue-crypto.js';

export type KeyProviderState = 'UNLOCKED' | 'LOCKED';

export class QueueKeyLockedError extends Error {
  public readonly code = 'QUEUE_KEY_LOCKED' as const;

  constructor(message: string) {
    super(message);
    this.name = 'QueueKeyLockedError';
  }
}

export interface KeyProvider {
  readonly backendName: string;
  getState(): KeyProviderState;
  /**
   * Loads an existing key by ID, or initializes a new high-entropy master key ONLY when
   * `hasExistingEncryptedData` is false. If encrypted data already exists on disk and the
   * key cannot be loaded, enters LOCKED state and throws QueueKeyLockedError.
   */
  loadOrInitializeMasterKey(options: {
    expectedKeyId: string | null;
    hasExistingEncryptedData: boolean;
  }): KeyEntry;
  loadKeyById(keyId: string): KeyEntry | null;
  rotateMasterKey(): KeyEntry;
}

/**
 * In-memory CSPRNG key provider for unit tests and `:memory:` queues.
 * Never persists key material beside SQLite files.
 */
export class InMemoryKeyProvider implements KeyProvider {
  public readonly backendName = 'in-memory-ephemeral';
  private state: KeyProviderState = 'UNLOCKED';
  private readonly keys = new Map<string, Buffer>();
  private activeKeyId: string | null = null;
  private simulateUnavailable = false;

  constructor(initialKey?: KeyEntry) {
    if (initialKey) {
      this.keys.set(initialKey.keyId, Buffer.from(initialKey.masterSecret));
      this.activeKeyId = initialKey.keyId;
    }
  }

  public getState(): KeyProviderState {
    return this.state;
  }

  public setUnavailableForTesting(unavailable: boolean): void {
    this.simulateUnavailable = unavailable;
    if (unavailable) {
      this.state = 'LOCKED';
    }
  }

  public loadOrInitializeMasterKey(options: {
    expectedKeyId: string | null;
    hasExistingEncryptedData: boolean;
  }): KeyEntry {
    if (this.simulateUnavailable) {
      this.state = 'LOCKED';
      throw new QueueKeyLockedError(
        'Key provider unavailable. Local encrypted queue is LOCKED to preserve existing records; recover key or perform explicit confirmed reset.',
      );
    }

    if (options.expectedKeyId) {
      const existing = this.keys.get(options.expectedKeyId);
      if (existing) {
        this.activeKeyId = options.expectedKeyId;
        this.state = 'UNLOCKED';
        return { keyId: options.expectedKeyId, masterSecret: Buffer.from(existing) };
      }
      if (options.hasExistingEncryptedData) {
        this.state = 'LOCKED';
        throw new QueueKeyLockedError(
          `Expected encryption key "${options.expectedKeyId}" was not found in credential store. Queue is LOCKED to prevent silent data loss.`,
        );
      }
    }

    if (this.activeKeyId && this.keys.has(this.activeKeyId)) {
      this.state = 'UNLOCKED';
      return {
        keyId: this.activeKeyId,
        masterSecret: Buffer.from(this.keys.get(this.activeKeyId)!),
      };
    }

    const created = this.rotateMasterKey();
    this.state = 'UNLOCKED';
    return created;
  }

  public loadKeyById(keyId: string): KeyEntry | null {
    if (this.simulateUnavailable) return null;
    const secret = this.keys.get(keyId);
    if (!secret) return null;
    return { keyId, masterSecret: Buffer.from(secret) };
  }

  public rotateMasterKey(): KeyEntry {
    if (this.simulateUnavailable) {
      this.state = 'LOCKED';
      throw new QueueKeyLockedError('Cannot rotate key while key provider is unavailable.');
    }
    const keyId = `k-${randomUUID()}`;
    const masterSecret = randomBytes(32);
    this.keys.set(keyId, masterSecret);
    this.activeKeyId = keyId;
    this.state = 'UNLOCKED';
    return { keyId, masterSecret: Buffer.from(masterSecret) };
  }
}

export interface OsCredentialStoreAdapter {
  readonly name: string;
  getSecret(service: string, account: string): string | null;
  setSecret(service: string, account: string, secret: string): boolean;
}

/**
 * Native OS credential store adapter using platform CLI tools (no native C++ compile required):
 * - Linux: libsecret (`secret-tool`)
 * - macOS: Keychain (`security`)
 * - Windows: PowerShell Credential / DPAPI not invoked unless explicitly on win32
 */
export class NativeOsCredentialStoreAdapter implements OsCredentialStoreAdapter {
  public readonly name: string;
  private readonly platform: NodeJS.Platform;

  constructor(platform: NodeJS.Platform = process.platform) {
    this.platform = platform;
    this.name =
      platform === 'darwin'
        ? 'macos-keychain'
        : platform === 'win32'
          ? 'windows-credential-manager'
          : 'linux-secret-service';
  }

  public getSecret(service: string, account: string): string | null {
    try {
      if (this.platform === 'linux') {
        try {
          const out = execFileSync(
            'secret-tool',
            ['lookup', 'service', service, 'account', account],
            { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 3000 },
          ).trim();
          if (out.length > 0) return out;
        } catch {
          // Fallback to PyGObject libsecret (gi.repository.Secret) when secret-tool CLI is absent
        }
        const pyScript =
          "import sys, gi; gi.require_version('Secret','1'); from gi.repository import Secret; " +
          "s=Secret.Schema.new('org.freedesktop.Secret.Generic',Secret.SchemaFlags.NONE,{'service':Secret.SchemaAttributeType.STRING,'account':Secret.SchemaAttributeType.STRING}); " +
          'v=Secret.password_lookup_sync(s,{"service":sys.argv[1],"account":sys.argv[2]},None); ' +
          "sys.stdout.write(v or '')";
        const pyOut = execFileSync('python3', ['-c', pyScript, service, account], {
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'ignore'],
          timeout: 4000,
        }).trim();
        return pyOut.length > 0 ? pyOut : null;
      }
      if (this.platform === 'darwin') {
        const out = execFileSync(
          'security',
          ['find-generic-password', '-s', service, '-a', account, '-w'],
          { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 3000 },
        ).trim();
        return out.length > 0 ? out : null;
      }
      return null;
    } catch {
      return null;
    }
  }

  public setSecret(service: string, account: string, secret: string): boolean {
    try {
      if (this.platform === 'linux') {
        try {
          execFileSync(
            'secret-tool',
            ['store', '--label', `${service} (${account})`, 'service', service, 'account', account],
            { input: secret, encoding: 'utf8', stdio: ['pipe', 'ignore', 'ignore'], timeout: 3000 },
          );
          return true;
        } catch {
          // Fallback to PyGObject libsecret (gi.repository.Secret) when secret-tool CLI is absent
        }
        const pyScript =
          "import sys, gi; gi.require_version('Secret','1'); from gi.repository import Secret; " +
          "s=Secret.Schema.new('org.freedesktop.Secret.Generic',Secret.SchemaFlags.NONE,{'service':Secret.SchemaAttributeType.STRING,'account':Secret.SchemaAttributeType.STRING}); " +
          'val=sys.stdin.read(); ' +
          "ok=Secret.password_store_sync(s,{'service':sys.argv[1],'account':sys.argv[2]},Secret.COLLECTION_DEFAULT,sys.argv[3],val,None); " +
          'sys.exit(0 if ok else 1)';
        execFileSync(
          'python3',
          ['-c', pyScript, service, account, `${service} (${account})`],
          { input: secret, encoding: 'utf8', stdio: ['pipe', 'ignore', 'ignore'], timeout: 4000 },
        );
        return true;
      }
      if (this.platform === 'darwin') {
        execFileSync(
          'security',
          ['add-generic-password', '-U', '-s', service, '-a', account, '-w', secret],
          { encoding: 'utf8', stdio: ['ignore', 'ignore', 'ignore'], timeout: 3000 },
        );
        return true;
      }
      return false;
    } catch {
      return false;
    }
  }
}

/**
 * OS-credential-manager backed KeyProvider (Section 8.2 & 8.4).
 * Never stores keys beside the SQLite DB or derives keys from machine hostname.
 * Enters LOCKED state when credential storage is unavailable for an existing encrypted DB.
 */
export class OsCredentialKeyProvider implements KeyProvider {
  public readonly backendName: string;
  private state: KeyProviderState = 'LOCKED';
  private readonly serviceName: string;
  private readonly store: OsCredentialStoreAdapter;

  constructor(options: {
    serviceName?: string;
    store?: OsCredentialStoreAdapter;
  } = {}) {
    this.serviceName = options.serviceName ?? 'privacy-first-ai-local-agent';
    this.store = options.store ?? new NativeOsCredentialStoreAdapter();
    this.backendName = this.store.name;
  }

  public getState(): KeyProviderState {
    return this.state;
  }

  public loadKeyById(keyId: string): KeyEntry | null {
    const b64 = this.store.getSecret(this.serviceName, `queue-master-key:${keyId}`);
    if (!b64) return null;
    const masterSecret = Buffer.from(b64, 'base64');
    if (masterSecret.length < 32) return null;
    return { keyId, masterSecret };
  }

  public loadOrInitializeMasterKey(options: {
    expectedKeyId: string | null;
    hasExistingEncryptedData: boolean;
  }): KeyEntry {
    if (options.expectedKeyId) {
      const existing = this.loadKeyById(options.expectedKeyId);
      if (existing) {
        this.state = 'UNLOCKED';
        return existing;
      }
      if (options.hasExistingEncryptedData) {
        this.state = 'LOCKED';
        throw new QueueKeyLockedError(
          `Master key "${options.expectedKeyId}" unavailable in ${this.backendName}. Queue is LOCKED; restore OS credential store or perform an explicit confirmed reset.`,
        );
      }
    }

    const rotated = this.rotateMasterKey();
    this.state = 'UNLOCKED';
    return rotated;
  }

  public rotateMasterKey(): KeyEntry {
    const keyId = `k-${randomUUID()}`;
    const masterSecret = randomBytes(32);
    const saved = this.store.setSecret(
      this.serviceName,
      `queue-master-key:${keyId}`,
      masterSecret.toString('base64'),
    );
    if (!saved) {
      this.state = 'LOCKED';
      throw new QueueKeyLockedError(
        `Unable to persist new master key in ${this.backendName}. Ensure OS credential manager is unlocked.`,
      );
    }
    this.state = 'UNLOCKED';
    return { keyId, masterSecret };
  }
}
