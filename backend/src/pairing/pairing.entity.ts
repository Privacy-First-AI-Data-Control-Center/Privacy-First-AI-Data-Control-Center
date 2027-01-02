import { Entity, Column, PrimaryColumn, Index } from 'typeorm';
@Entity('pairing_sessions')
export class PairingSession {
  @PrimaryColumn('varchar', { length: 64 }) referenceHash: string;
  @Column('varchar', { length: 64 }) proofHash: string;
  @Column('timestamptz', { default: () => 'clock_timestamp()' })
  startedAt: Date;
  @Column('timestamptz', { nullable: true }) consumedAt: Date | null;
  @Index('pairing_installation') @Column('uuid') installationId: string;
  @Column('varchar') platform: string;
  @Column('varchar') deviceName: string;
  @Column('varchar') agentVersion: string;
  @Column('varchar') phrase: string;
  @Index('pairing_expiry') @Column('timestamptz') expiresAt: Date;
  @Column('varchar', { default: 'pending' }) status:
    'pending' | 'approved' | 'denied' | 'consumed';
  @Column('int', { nullable: true }) workspaceId: number | null;
  @Column('int', { nullable: true }) actorId: number | null;
}
@Entity('pairing_limits')
export class PairingLimit {
  @PrimaryColumn('varchar', { length: 64 }) bucket: string;
  @Index('pairing_limit_expiry') @Column('timestamptz') until: Date;
  @Column('int') hits: number;
}
