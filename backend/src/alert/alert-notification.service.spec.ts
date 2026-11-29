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

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        AlertNotificationService,
        { provide: EmailService, useValue: { sendMail: vi.fn() } },
        { provide: getRepositoryToken(Users), useValue: { findOne: vi.fn() } },
        { provide: getRepositoryToken(Workspaces), useValue: { findOne: vi.fn() } },
        { provide: getRepositoryToken(WorkspaceMembers), useValue: { findOne: vi.fn() } },
      ],
    }).compile();

    service = module.get<AlertNotificationService>(AlertNotificationService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });
});
