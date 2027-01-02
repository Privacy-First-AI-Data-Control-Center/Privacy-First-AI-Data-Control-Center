import {
  createCipheriv,
  createDecipheriv,
  hkdfSync,
  randomBytes,
} from 'node:crypto';
import { z } from 'zod';

export type KeyPurpose = 'queue-encryption' | 'token-vault' | 'local-auth';

export const EncryptedRecordV1Schema = z
  .object({
    version: z.literal(1),
    algorithm: z.literal('A256GCM'),
    keyId: z.string().min(1).max(128),
    nonceB64: z.string().min(16).max(32),
    ciphertextB64: z.string().min(1),
    tagB64: z.string().min(20).max(32),
    aadVersion: z.literal(1),
  })
  .strict();

export type EncryptedRecordV1 = z.output<typeof EncryptedRecordV1Schema>;

export interface RecordAadContext {
  eventId: string;
  schemaVersion: string;
  tableName: string;
  installationId: string;
}

const HKDF_SALT = Buffer.from('privacy-first-ai-control-center-hkdf-v1', 'utf8');
const NONCE_BYTES = 12; // 96-bit GCM nonce
const AUTH_TAG_BYTES = 16; // 128-bit GCM auth tag
const KEY_BYTES = 32; // 256-bit AES key

/**
 * Derives a purpose-specific 256-bit key via HKDF-SHA-256 from a high-entropy master secret.
 * Ensures cryptographic separation between queue encryption, token vault, and local auth.
 */
export function derivePurposeKey(
  masterSecret: Buffer,
  purpose: KeyPurpose,
  keyId: string,
): Buffer {
  if (masterSecret.length < 32) {
    throw new Error('Master secret must be at least 32 bytes (256 bits) of entropy.');
  }
  const info = Buffer.from(`pfai:v1:${purpose}:${keyId}`, 'utf8');
  return Buffer.from(hkdfSync('sha256', masterSecret, HKDF_SALT, info, KEY_BYTES));
}

export function buildRecordAad(ctx: RecordAadContext): Buffer {
  // Binds immutable structural metadata only (never secrets)
  return Buffer.from(
    `v1|${ctx.tableName}|${ctx.installationId}|${ctx.schemaVersion}|${ctx.eventId}`,
    'utf8',
  );
}

export interface KeyEntry {
  keyId: string;
  masterSecret: Buffer;
}

export class QueueCryptoService {
  private activeKeyId: string;
  private readonly derivedKeys = new Map<string, Buffer>();
  private readonly purpose: KeyPurpose;

  constructor(
    activeKey: KeyEntry,
    previousKeys: readonly KeyEntry[] = [],
    purpose: KeyPurpose = 'queue-encryption',
  ) {
    this.purpose = purpose;
    this.activeKeyId = activeKey.keyId;
    this.registerKey(activeKey);
    for (const prev of previousKeys) {
      this.registerKey(prev);
    }
  }

  public getActiveKeyId(): string {
    return this.activeKeyId;
  }

  public registerKey(entry: KeyEntry): void {
    const derived = derivePurposeKey(entry.masterSecret, this.purpose, entry.keyId);
    this.derivedKeys.set(entry.keyId, derived);
  }

  public rotateActiveKey(nextKey: KeyEntry): void {
    this.registerKey(nextKey);
    this.activeKeyId = nextKey.keyId;
  }

  public dropKey(keyId: string): boolean {
    if (keyId === this.activeKeyId) {
      throw new Error('Cannot drop the currently active encryption key.');
    }
    return this.derivedKeys.delete(keyId);
  }

  public encryptJson(
    plaintext: string,
    aadContext: RecordAadContext,
  ): EncryptedRecordV1 {
    const key = this.derivedKeys.get(this.activeKeyId);
    if (!key) {
      throw new Error(`Active encryption key "${this.activeKeyId}" is unavailable.`);
    }

    const nonce = randomBytes(NONCE_BYTES);
    const cipher = createCipheriv('aes-256-gcm', key, nonce, {
      authTagLength: AUTH_TAG_BYTES,
    });
    cipher.setAAD(buildRecordAad(aadContext));

    const ciphertext = Buffer.concat([
      cipher.update(plaintext, 'utf8'),
      cipher.final(),
    ]);
    const tag = cipher.getAuthTag();

    return {
      version: 1,
      algorithm: 'A256GCM',
      keyId: this.activeKeyId,
      nonceB64: nonce.toString('base64'),
      ciphertextB64: ciphertext.toString('base64'),
      tagB64: tag.toString('base64'),
      aadVersion: 1,
    };
  }

  public decryptJson(
    envelopeRaw: string | EncryptedRecordV1,
    aadContext: RecordAadContext,
  ): string {
    const parsedObj =
      typeof envelopeRaw === 'string' ? JSON.parse(envelopeRaw) : envelopeRaw;
    const envelope = EncryptedRecordV1Schema.parse(parsedObj);

    const key = this.derivedKeys.get(envelope.keyId);
    if (!key) {
      throw new Error(`Decryption key "${envelope.keyId}" is unavailable.`);
    }

    const nonce = Buffer.from(envelope.nonceB64, 'base64');
    const ciphertext = Buffer.from(envelope.ciphertextB64, 'base64');
    const tag = Buffer.from(envelope.tagB64, 'base64');

    if (nonce.length !== NONCE_BYTES) {
      throw new Error('Invalid AES-256-GCM nonce length.');
    }
    if (tag.length !== AUTH_TAG_BYTES) {
      throw new Error('Invalid AES-256-GCM authentication tag length.');
    }

    const decipher = createDecipheriv('aes-256-gcm', key, nonce, {
      authTagLength: AUTH_TAG_BYTES,
    });
    decipher.setAAD(buildRecordAad(aadContext));
    decipher.setAuthTag(tag);

    const plaintext = Buffer.concat([
      decipher.update(ciphertext),
      decipher.final(),
    ]);

    return plaintext.toString('utf8');
  }
}
