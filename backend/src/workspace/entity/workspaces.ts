import { Column, CreateDateColumn, DeleteDateColumn, Entity, JoinColumn, ManyToOne, OneToMany, PrimaryGeneratedColumn, UpdateDateColumn } from "typeorm";
import type { Relation } from 'typeorm';
import { Users } from "../../user/entity/users.js";
import { WorkspaceType } from "../enum/workspace-type.js";
import { WorkspaceStatus } from "../enum/workspace-status.js";
import { WorkspaceMembers } from "../../workspace-member/entity/workspace-members.js";
import { Devices } from "../../device/entity/devices.js";
import { Alerts } from "../../alert/entities/alerts.entity.js";
import { AuditLogs } from "../../audit-logs/entities/audit-logs.entity.js";
import { RetentionSettings } from "../../retention/entities/retention-settings.entity.js";
import { Policies } from "../../policy/entities/policy.entity.js";
import { DeletionRequests } from "../../deletion-requests/entities/deletion-requests.entity.js";
import { ExportJobs } from "../../export/entities/export.entity.js";

@Entity()
export class Workspaces{
    @PrimaryGeneratedColumn()
    id: number;
    @Column({ type: 'jsonb', select: false, insert: false, update: false,
      default: () => `'{"revision":0,"defaultMode":"moderate","floor":"normal","overrides":[]}'::jsonb` })
    protection: unknown;
    @Column({
        nullable: false,
        type: 'varchar'
    })
    name: string;
    @Column({
        nullable: false,
        type: 'enum',
        enum: WorkspaceType,
        default: WorkspaceType.PERSONAL
    })
    workspaceType: WorkspaceType;
    @ManyToOne(() => Users, (user)=> user.workspaces, {
        nullable: false,
        onDelete: 'CASCADE'
    })
    @JoinColumn()
    ownerUser: Relation<Users>;
    @Column({
        nullable: false,
        type: 'enum',
        enum: WorkspaceStatus,
        default: WorkspaceStatus.ACTIVE
    })
    workspaceStatus: WorkspaceStatus;
    @CreateDateColumn()
    createdAt: Date;
    @UpdateDateColumn()
    updatedAt: Date;
    @DeleteDateColumn()
    deletedAt: Date;

    //relations
    @OneToMany(()=> WorkspaceMembers, (workspaceMembers)=> workspaceMembers.workspace)
    workspaceMembers: Relation<WorkspaceMembers>[];

    @OneToMany(()=> Devices, (devices)=> devices.workspace)
    devices: Relation<Devices>[];

   
     //.....munna
   @OneToMany(() => Alerts, (alert) => alert.workspace)
   alerts: Relation<Alerts>[];

    @OneToMany(() => AuditLogs, (log) => log.workspace)
    auditLogs: Relation<AuditLogs>[];

    @OneToMany(() => RetentionSettings, (setting) => setting.workspace)
    retentionSettings: Relation<RetentionSettings>[];
    @OneToMany(() => DeletionRequests, (request) => request.workspace)
    deletionRequests: Relation<DeletionRequests>[];

    @OneToMany(() => ExportJobs, (exportJob) => exportJob.workspace)
    exportJobs: Relation<ExportJobs>[];
     //.............

     //tasin
     @OneToMany(()=>Policies,(policy)=>policy.workspace)
     policy:Relation<Policies>[];  
    
}