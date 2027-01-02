import {
  ForbiddenException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { Role } from '../user/enum/role.js';
import { positiveId } from '../common/positive-id.js';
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

  async addMember(dto: CreateWorkspaceMemberDto): Promise<string> {
    if (dto.role === Role.OWNER)
      throw new ForbiddenException('Ownership cannot be granted here');
    const [target] = await this.workspaceMembersRepo.query(
      `
      SELECT u.id,w."ownerUserId" FROM users u JOIN workspaces w ON w.id=$1
      WHERE u.id=$2 AND u."deletedAt" IS NULL AND w."deletedAt" IS NULL`,
      [dto.workspaceId, dto.userId],
    );
    if (!target) throw new NotFoundException('User or workspace not found');
    if (target.ownerUserId === dto.userId)
      throw new ConflictException('Owner already belongs to workspace');
    try {
      const member = await this.workspaceMembersRepo.save(
        this.workspaceMembersRepo.create({
          role: dto.role,
          workspace: { id: dto.workspaceId },
          user: { id: dto.userId },
        }),
      );
      void this.sendInvitaionMail(member.id);
      return 'Member added successfully';
    } catch (error) {
      if ((error as { code?: string }).code === '23505')
        throw new ConflictException('Already a workspace member');
      throw error;
    }
  }

  async getAllMembers(workspaceId: string): Promise<WorkspaceMembers[]> {
    return await this.workspaceMembersRepo.find({
      where: {
        workspace: {
          id: positiveId(workspaceId),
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

  // Both routes use the target user's id, matching the existing Settings client.
  private async mutableMember(workspaceId: string, memberId: string) {
    const member = await this.workspaceMembersRepo.findOne({
      where: {
        workspace: { id: positiveId(workspaceId) },
        user: { id: positiveId(memberId) },
      },
      relations: { workspace: { ownerUser: true } },
    });
    if (!member) throw new NotFoundException('Member not found');
    if (
      member.role === Role.OWNER ||
      member.workspace.ownerUser?.id === Number(memberId)
    )
      throw new ForbiddenException(
        'The workspace owner cannot be removed or demoted',
      );
    return member;
  }
  async removeMember(workspaceId: string, memberId: string) {
    const member = await this.mutableMember(workspaceId, memberId);
    const result = await this.workspaceMembersRepo.softDelete(member.id);
    if (!result.affected) throw new NotFoundException('Member not found');
    return 'Member removed successfully';
  }
  async updateMemberRole(
    workspaceId: string,
    memberId: string,
    dto: UpdateWorkspaceMemberDto,
  ) {
    if (dto.role === Role.OWNER)
      throw new ForbiddenException('Ownership cannot be granted here');
    const member = await this.mutableMember(workspaceId, memberId);
    const result = await this.workspaceMembersRepo.update(member.id, {
      role: dto.role,
    });
    if (!result.affected) throw new NotFoundException('Member not found');
    return 'updated successfully';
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
      this.logger.warn(
        `Workspace invitation email failed for membership #${id}`,
      );
    }
  }
}
