import {
  Body,
  ConflictException,
  Controller,
  Delete,
  Get,
  HttpCode,
  Logger,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  UseGuards,
} from '@nestjs/common';
import { ApiOperation, ApiProperty, ApiTags } from '@nestjs/swagger';
import { IsEmail, IsIn } from 'class-validator';
import { randomUUID } from 'node:crypto';
import { DataSource, type EntityManager } from 'typeorm';
import { EmailService } from '../email/email.service.js';
import { JwtGuard } from '../auth/jwtGuard.guard.js';
import { CurrentUser } from '../common/decorators/current-user.decorator.js';
import { WorkspaceRoleGuard } from '../alert/guard/workspace-role.guard.js';
import { WorkspaceRoles } from '../alert/guard/workspace-roles.decorator.js';
import { Role } from '../user/enum/role.js';
import { positiveId } from '../common/positive-id.js';

const choices = [Role.ADMIN, Role.MEMBER, Role.VIEWER];
class InviteDto {
  @ApiProperty() @IsEmail() email: string;
  @ApiProperty({ enum: choices }) @IsIn(choices) role: Role;
}

async function audit(
  manager: EntityManager,
  workspace: number,
  user: number,
  id: string,
  action: string,
) {
  await manager.query(
    `INSERT INTO "audit-logs" ("workspaceId","actorUserId",action,"targetType","targetId")
 VALUES($1,$2,$3,'invitation',$4)`,
    [workspace, user, 'invitation.' + action, id],
  );
}

@ApiTags('Workspace invitations')
@Controller()
@UseGuards(JwtGuard)
export class InvitationController {
  constructor(
    private db: DataSource,
    private mail: EmailService,
  ) {}

  @Post('workspaces/:workspaceId/invitations')
  @UseGuards(WorkspaceRoleGuard)
  @WorkspaceRoles(Role.OWNER, Role.ADMIN)
  @ApiOperation({ summary: 'Invite a user by email for seven days' })
  async invite(
    @CurrentUser('id') actor: number,
    @Param('workspaceId') raw: string,
    @Body() dto: InviteDto,
  ) {
    const workspace = positiveId(raw),
      id = randomUUID();
    const invitation = await this.db.transaction(async (manager) => {
      const [member] = await manager.query(
        `SELECT 1 FROM users u JOIN workspace_members m ON m."userId"=u.id
 WHERE u.email=$1 AND m."workspaceId"=$2 AND m."deletedAt" IS NULL`,
        [dto.email, workspace],
      );
      if (member)
        throw new ConflictException('User already belongs to this workspace');
      const [row] = await manager.query(
        `INSERT INTO workspace_invitations(id,"workspaceId","inviterId",email,role)
 VALUES($1,$2,$3,$4,$5) ON CONFLICT ("workspaceId",email) DO UPDATE SET id=EXCLUDED.id,
 "inviterId"=EXCLUDED."inviterId",role=EXCLUDED.role,"expiresAt"=EXCLUDED."expiresAt"
 WHERE workspace_invitations."expiresAt"<=now() RETURNING id,email,role,"expiresAt"`,
        [id, workspace, actor, dto.email, dto.role],
      );
      if (!row) throw new ConflictException('An invitation is already pending');
      await audit(manager, workspace, actor, id, 'created');
      return row;
    });
    void this.mail
      .sendMail(
        dto.email,
        'Workspace invitation',
        'Sign in to the Privacy Control Center with this email, verify it and open Settings > Account to review your invitation. It expires in seven days.',
      )
      .catch(() =>
        Logger.warn('Invitation notification failed', 'Invitations'),
      );
    return invitation;
  }

  @Get('workspaces/:workspaceId/invitations')
  @UseGuards(WorkspaceRoleGuard)
  @WorkspaceRoles(Role.OWNER, Role.ADMIN)
  @ApiOperation({ summary: 'List outstanding workspace invitations' })
  pending(@Param('workspaceId') raw: string) {
    return this.db.query(
      `SELECT id,email,role,"expiresAt" FROM workspace_invitations WHERE "workspaceId"=$1 AND "expiresAt">now() ORDER BY "expiresAt"`,
      [positiveId(raw)],
    );
  }

  @Delete('workspaces/:workspaceId/invitations/:invitationId')
  @UseGuards(WorkspaceRoleGuard)
  @WorkspaceRoles(Role.OWNER, Role.ADMIN)
  @ApiOperation({ summary: 'Withdraw a workspace invitation' })
  cancel(
    @Param('workspaceId') raw: string,
    @Param('invitationId', ParseUUIDPipe) id: string,
    @CurrentUser('id') actor: number,
  ) {
    const workspace = positiveId(raw);
    return this.db.transaction(async (manager) => {
      const [row] = await manager.query(
        `WITH removed AS (DELETE FROM workspace_invitations WHERE id=$1 AND "workspaceId"=$2 RETURNING id) SELECT id FROM removed`,
        [id, workspace],
      );
      if (!row) throw new NotFoundException();
      await audit(manager, workspace, actor, id, 'cancelled');
      return { success: true };
    });
  }

  @Get('users/me/invitations')
  @ApiOperation({ summary: 'List invitations for your verified email' })
  inbox(@CurrentUser('id') user: number) {
    return this.db.query(
      `SELECT i.id,w.name,i.role,i."expiresAt" FROM workspace_invitations i JOIN users u ON u.email=i.email
 JOIN workspaces w ON w.id=i."workspaceId" WHERE u.id=$1 AND u."emailVerifiedAt" IS NOT NULL AND u."deletedAt" IS NULL
 AND w."deletedAt" IS NULL AND i."expiresAt">now() ORDER BY i."expiresAt"`,
      [user],
    );
  }

  @Post('users/me/invitations/:invitationId/accept')
  @ApiOperation({ summary: 'Accept an invitation for your verified email' })
  @HttpCode(200)
  accept(
    @CurrentUser('id') user: number,
    @Param('invitationId', ParseUUIDPipe) id: string,
  ) {
    return this.db.transaction(async (manager) => {
      const [invite] = await manager.query(
        `SELECT i."workspaceId",i.role FROM workspace_invitations i
 JOIN users u ON u.email=i.email JOIN workspaces w ON w.id=i."workspaceId"
 WHERE u.id=$1 AND i.id=$2 AND u."emailVerifiedAt" IS NOT NULL AND u."deletedAt" IS NULL
 AND w."deletedAt" IS NULL AND i."expiresAt">now() FOR UPDATE OF i,u,w`,
        [user, id],
      );
      if (!invite) throw new NotFoundException('Invitation unavailable');
      const [added] = await manager.query(
        `INSERT INTO workspace_members ("workspaceId","userId",role)
 VALUES($1,$2,$3) ON CONFLICT DO NOTHING RETURNING id`,
        [invite.workspaceId, user, invite.role],
      );
      if (!added) throw new ConflictException('Already a member');
      await manager.query('DELETE FROM workspace_invitations WHERE id=$1', [
        id,
      ]);
      await audit(manager, invite.workspaceId, user, id, 'accepted');
      return { success: true, workspaceId: invite.workspaceId };
    });
  }
}
