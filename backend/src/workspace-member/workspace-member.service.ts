import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { WorkspaceMembers } from './entity/workspace-members.js';
import { CreateWorkspaceMemberDto } from './dto/create-workspace-member.dto.js';
import { EmailService } from '../email/email.service.js';
import { UpdateWorkspaceMemberDto } from './dto/update-workpsace-member.dto.js';

@Injectable()
export class WorkspaceMemberService {
  private readonly logger = new Logger(WorkspaceMemberService.name);

  constructor(
    @InjectRepository(WorkspaceMembers)
    private workspaceMembersRepo: Repository<WorkspaceMembers>,
    private emailService: EmailService,
  ) {}

  async addMember(createWorkspaceMemberDto: CreateWorkspaceMemberDto): Promise<string> {
    try {
      const memberinfo = this.workspaceMembersRepo.create({
        ...createWorkspaceMemberDto,
        workspace: { id: createWorkspaceMemberDto.workspaceId },
        user: { id: createWorkspaceMemberDto.userId },
      });

      const member = await this.workspaceMembersRepo.save(memberinfo);

      if (member != null) {
        void this.sendInvitaionMail(member.id);
        return 'Member added successfully';
      }
      return 'failed to add member';
    } catch {
      throw new BadRequestException('Failed to add member');
    }
  }

  async getAllMembers(workspaceId: string): Promise<WorkspaceMembers[]> {
    return await this.workspaceMembersRepo.find({
      where: {
        workspace: {
          id: parseInt(workspaceId, 10),
        },
      },
      relations: {
        user: true,
      },
      select: {
        id: true,
        role: true,
        joinedAt: true,
        user: {
          id: true,
          displayName: true,
          email: true,
          username: true,
        },
      },
    });
  }

  async removeMember(workspaceId: string, memberId: string): Promise<string> {
    const res = (
      await this.workspaceMembersRepo.softDelete({
        workspace: { id: parseInt(workspaceId, 10) },
        user: { id: parseInt(memberId, 10) },
      })
    ).affected;

    if (res != null && res > 0) {
      return `Member with id ${memberId} removed successfully`;
    }
    return 'Member not found';
  }

  async updateMemberRole(
    workspaceId: string,
    memberId: string,
    updateWorkspaceMemberDto: UpdateWorkspaceMemberDto,
  ): Promise<string> {
    const member = await this.workspaceMembersRepo.findOne({
      where: {
        user: {
          id: parseInt(memberId, 10),
        },
        workspace: {
          id: parseInt(workspaceId, 10),
        },
      },
    });

    if (!member) {
      throw new NotFoundException(`Member with id ${memberId} not found`);
    }

    const res = (
      await this.workspaceMembersRepo.update({ id: member.id }, updateWorkspaceMemberDto)
    ).affected;
    if (res != null && res > 0) {
      return 'updated successfully';
    }
    return 'Failed to update';
  }

  async sendInvitaionMail(id: number): Promise<void> {
    try {
      const data = await this.workspaceMembersRepo
        .createQueryBuilder('wm')
        .innerJoin('wm.workspace', 'w')
        .innerJoin('w.ownerUser', 'wu')
        .innerJoin('wm.user', 'u')
        .select([
          'wm.id AS id',
          'u.displayName AS member_name',
          'u.email AS member_email',
          'w.name AS workspace_name',
          'wu.displayName AS owner',
        ])
        .where('wm.id = :id', { id })
        .getRawOne();

      if (!data?.member_email) {
        return;
      }

      await this.emailService.sendMail(
        data.member_email,
        'Workspace Invitation',
        `Dear ${data.member_name}, ${data.owner} has added you to workspace: ${data.workspace_name}`,
      );
    } catch {
      this.logger.warn(`Workspace invitation email failed for membership #${id}`);
    }
  }
}
