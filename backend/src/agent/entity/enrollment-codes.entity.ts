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

@Entity('enrollment_codes')
export class EnrollmentCodes {
  @PrimaryGeneratedColumn()
  id: number;

  @ManyToOne(() => Devices, { nullable: false, onDelete: 'CASCADE' })
  @JoinColumn({ name: 'deviceId' })
  device: Relation<Devices>;

  @ManyToOne(() => Workspaces, { nullable: false, onDelete: 'CASCADE' })
  @JoinColumn({ name: 'workspaceId' })
  workspace: Relation<Workspaces>;

  @Index({ unique: true })
  @Column({ type: 'varchar', length: 128, nullable: false })
  codeHash: string;

  @Column({ type: 'timestamp', nullable: false })
  expiresAt: Date;

  @Column({ type: 'timestamp', nullable: true })
  consumedAt: Date | null;

  @Column({ type: 'int', nullable: true })
  createdByUserId: number | null;

  @CreateDateColumn()
  createdAt: Date;
}
