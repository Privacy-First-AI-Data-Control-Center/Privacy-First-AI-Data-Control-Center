import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm';
import type { Relation } from 'typeorm';
import { Devices } from '../../device/entity/devices.js';
import { Workspaces } from '../../workspace/entity/workspaces.js';
import { AgentInstallations } from './agent-installations.js';

@Entity('agent_credentials')
export class AgentCredentials {
  @PrimaryGeneratedColumn()
  id: number;

  @ManyToOne(() => AgentInstallations, { nullable: false, onDelete: 'CASCADE' })
  @JoinColumn({ name: 'agentInstallationId' })
  agentInstallation: Relation<AgentInstallations>;

  @ManyToOne(() => Devices, { nullable: false, onDelete: 'CASCADE' })
  @JoinColumn({ name: 'deviceId' })
  device: Relation<Devices>;

  @ManyToOne(() => Workspaces, { nullable: false, onDelete: 'CASCADE' })
  @JoinColumn({ name: 'workspaceId' })
  workspace: Relation<Workspaces>;

  @Index({ unique: true })
  @Column({ type: 'varchar', length: 128, nullable: false })
  tokenHash: string;

  @Column({ type: 'varchar', length: 24, nullable: false })
  tokenPrefix: string;

  @Column({ type: 'timestamp', nullable: false })
  expiresAt: Date;

  @Column({ type: 'timestamp', nullable: true })
  revokedAt: Date | null;

  @Column({ type: 'timestamp', nullable: true })
  lastUsedAt: Date | null;

  @CreateDateColumn()
  createdAt: Date;
}
