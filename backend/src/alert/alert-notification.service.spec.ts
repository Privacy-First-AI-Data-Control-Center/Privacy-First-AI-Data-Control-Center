import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { describe, beforeEach, expect, it, vi } from 'vitest';
import { AlertNotificationService } from './alert-notification.service.js';
import { EmailService } from '../email/email.service.js';
import { Users } from '../user/entity/users.js';
import { Workspaces } from '../workspace/entity/workspaces.js';
import { WorkspaceMembers } from '../workspace-member/entity/workspace-members.js';

describe('AlertNotificationService', () => {
  let service: AlertNotificationService;
  const mail = vi.fn();

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        AlertNotificationService,
        { provide: EmailService, useValue: { sendMail: mail } },
        { provide: getRepositoryToken(Users), useValue: { findOne: vi.fn().mockResolvedValue({email:"synthetic@example.test",displayName:"Fixture"}) } },
        { provide: getRepositoryToken(Workspaces), useValue: { findOne: vi.fn() } },
        { provide: getRepositoryToken(WorkspaceMembers), useValue: { findOne: vi.fn() } },
      ],
    }).compile();

    service = module.get<AlertNotificationService>(AlertNotificationService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });
  it('keeps alert details out of notification subject and body',async()=>{
    await service.notifyAssigned({assignedUserId:3,title:'private-fixture',alertType:'private-fixture'} as unknown as Parameters<typeof service.notifyAssigned>[0],2);
    expect(mail).toHaveBeenCalledOnce();
    expect(JSON.stringify(mail.mock.calls[0].slice(1))).not.toContain('private-fixture');
  });
});
