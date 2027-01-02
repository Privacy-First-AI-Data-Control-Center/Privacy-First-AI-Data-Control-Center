import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { EmailService } from '../email/email.service.js';
import { Users } from '../user/entity/users.js';
import { Workspaces } from '../workspace/entity/workspaces.js';
import { WorkspaceMembers } from '../workspace-member/entity/workspace-members.js';
import { Alerts } from './entities/alerts.entity.js';
import { AlertSeverity } from './enum/alert-severity.js';

@Injectable()
export class AlertNotificationService {
    private readonly logger = new Logger(AlertNotificationService.name);

    constructor(
        private emailService: EmailService,
        @InjectRepository(Users) private userRepo: Repository<Users>,
        @InjectRepository(Workspaces) private workspaceRepo: Repository<Workspaces>,
        @InjectRepository(WorkspaceMembers) private memberRepo: Repository<WorkspaceMembers>
    ){}

    
    async notifyCreated(alert: Alerts): Promise<void>
    {
        if(alert.severity!=AlertSeverity.HIGH && alert.severity!=AlertSeverity.CRITICAL)
        {
            return;
        }

       

        const workspace = await this.workspaceRepo.findOne({
        where:{
            id: alert.workspaceId
        },
        relations:{
            ownerUser: true
        }
        });
        
         
         if(workspace==null)
         {
            return;
         }

         // ownerUser is nullable (ON DELETE SET NULL); skip instead of throwing on owner.email.
         const owner = workspace.ownerUser;
         if(!owner?.email)
         {
            return;
         }
         await this.send(owner.email);


    }
       
   
    async notifyAssigned(alert: Alerts, actorUserId: number): Promise<void>{
        if(alert.assignedUserId === null || alert.assignedUserId === actorUserId){
            return;
        }
        const user = await this.userRepo.findOne({ where: { id: alert.assignedUserId } });
        if(!user) return;

        await this.send(user.email);
    }

   
    async notifyStatusChanged(alert: Alerts, actorUserId: number): Promise<void>{
        if(alert.assignedUserId === null || alert.assignedUserId === actorUserId){
            return;
        }
        const user = await this.userRepo.findOne({ where: { id: alert.assignedUserId } });
        if(!user) return;

        await this.send(user.email);
    }

   
    private async send(to: string): Promise<void> {
      if(!to || /[\r\n]/.test(to))return;
      try {
        await this.emailService.sendMail(to,'Workspace alert update','Sign in to Privacy First to review your alerts.');
      } catch { this.logger.error('Alert delivery failed'); }
    }
}
