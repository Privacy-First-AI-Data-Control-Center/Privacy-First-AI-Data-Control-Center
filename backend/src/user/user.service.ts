import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import * as bcrypt from 'bcrypt';
import { Users } from './entity/users.js';
import { CreateUserDto } from './dto/create-user.dto.js';
import { UpdateMyProfileDto } from './dto/update-my-profile.dto.js';
import { EmailService } from '../email/email.service.js';
import { ChangePasswordDto } from './dto/change-password.dto.js';
import {
  WorkspaceService,
  type WorkspaceWithRole,
} from '../workspace/workspace.service.js';
import { AccountStatus } from './enum/account-status.js';
import { Role } from './enum/role.js';

export interface SafeUserProfile {
  id: number;
  email: string;
  username: string;
  displayName: string;
  role: Role;
  accountStatus: Users['accountStatus'];
  emailVerifiedAt: Date | null;
  lastLoginAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

@Injectable()
export class UserService {
  private readonly logger = new Logger(UserService.name);

  constructor(
    @InjectRepository(Users) private userRepo: Repository<Users>,
    private emailService: EmailService,
    private workspaceService: WorkspaceService,
  ) {}

  toSafeProfile(user: Users): SafeUserProfile {
    return {
      id: user.id,
      email: user.email,
      username: user.username,
      displayName: user.displayName,
      role: user.role,
      accountStatus: user.accountStatus,
      emailVerifiedAt: user.emailVerifiedAt ?? null,
      lastLoginAt: user.lastLoginAt ?? null,
      createdAt: user.createdAt,
      updatedAt: user.updatedAt,
    };
  }

  async getProfile(id: string | number): Promise<Users | null> {
    const numericId = Number(id);
    if (!Number.isInteger(numericId) || numericId <= 0) {
      return null;
    }
    return await this.userRepo.findOne({
      where: {
        id: numericId,
      },
    });
  }

  async getSafeProfile(id: string | number): Promise<SafeUserProfile | null> {
    const user = await this.getProfile(id);
    return user ? this.toSafeProfile(user) : null;
  }

  async getUserById(userId: string): Promise<Users | null> {
    return await this.userRepo.findOne({
      where: userId.includes('@') ? { email: userId } : { username: userId },
    });
  }

  async createUser(createUserDto: CreateUserDto): Promise<Users> {
    const existing = await this.userRepo.findOne({
      where: [
        { email: createUserDto.email },
        { username: createUserDto.username },
      ],
    });
    if (existing) {
      throw new ConflictException(
        'A user with this email or username already exists',
      );
    }

    try {
      const entity = this.userRepo.create({
        email: createUserDto.email,
        username: createUserDto.username,
        passwordHash: createUserDto.passwordHash,
        displayName: createUserDto.displayName,
        role: createUserDto.role ?? Role.MEMBER,
      });
      return await this.userRepo.save(entity);
    } catch (err) {
      if ((err as { code?: string }).code === '23505')
        throw new ConflictException('Email or username unavailable');
      if (err instanceof ConflictException) {
        throw err;
      }
      throw new BadRequestException('Failed to create user');
    }
  }

  async updateUser(
    id: string | number,
    updateProfileDto: UpdateMyProfileDto,
  ): Promise<string> {
    const user = await this.getProfile(id);
    if (!user) {
      throw new NotFoundException(`User with id ${id} not found`);
    }

    // Explicitly whitelist ONLY safe self-editable profile fields to prevent privilege escalation
    const safePatch: Partial<
      Pick<
        Users,
        | 'displayName'
        | 'username'
        | 'email'
        | 'emailVerifiedAt'
        | 'accountStatus'
      >
    > = {};
    if (updateProfileDto.displayName !== undefined) {
      safePatch.displayName = updateProfileDto.displayName;
    }
    if (updateProfileDto.username !== undefined) {
      safePatch.username = updateProfileDto.username;
    }
    if (updateProfileDto.email !== undefined) {
      safePatch.email = updateProfileDto.email;
    }

    if (Object.keys(safePatch).length === 0) {
      throw new BadRequestException('No updatable profile fields provided');
    }

    try {
      if (safePatch.email && safePatch.email !== user.email) {
        await this.userRepo.manager.transaction(async (manager) => {
          const result = await manager.update(
            Users,
            {
              id: user.id,
              email: user.email,
              accountStatus: user.accountStatus,
            },
            {
              ...safePatch,
              emailVerifiedAt: null,
              accountStatus: AccountStatus.PENDING_VERIFICATION,
            },
          );
          if (!result.affected)
            throw new ConflictException('Profile changed, reload and retry');
          await manager.query('DELETE FROM account_tokens WHERE "userId"=$1', [
            user.id,
          ]);
        });
      } else {
        if (!(await this.userRepo.update({ id: user.id }, safePatch)).affected)
          throw new NotFoundException();
      }
      return 'updated successfully';
    } catch (error) {
      if ((error as { code?: string }).code === '23505')
        throw new ConflictException('Email or username unavailable');
      throw error;
    }
  }

  async changePassword(
    id: string | number,
    changePasswordDto: ChangePasswordDto,
  ): Promise<string> {
    const user = await this.getProfile(id);
    if (!user) {
      throw new NotFoundException('User not found');
    }

    const isMatch = await bcrypt.compare(
      changePasswordDto.currentPassword,
      user.passwordHash,
    );
    if (!isMatch) {
      throw new BadRequestException('Current password is incorrect');
    }

    if (Buffer.byteLength(changePasswordDto.newPassword) > 72)
      throw new BadRequestException('Password exceeds 72 bytes');
    const newHash = await bcrypt.hash(changePasswordDto.newPassword, 10);
    await this.userRepo.manager.transaction(async (manager) => {
      const result = await manager.update(
        Users,
        { id: user.id, passwordHash: user.passwordHash },
        { passwordHash: newHash },
      );
      if (!result.affected) throw new ConflictException('Password has changed');
      await manager.query('DELETE FROM auth_sessions WHERE "userId"=$1', [
        user.id,
      ]);
      await manager.query(
        `DELETE FROM account_tokens WHERE "userId"=$1 AND purpose='reset'`,
        [user.id],
      );
    });
    try {
      await this.emailService.sendMail(
        user.email,
        'Your password has been changed',
        `Your password has been changed at ${new Date().toISOString()}`,
      );
    } catch {
      this.logger.warn(
        `Password-change notification email failed for user #${user.id}`,
      );
    }
    return 'Password changed successfully';
  }

  async deleteUser(id: string | number): Promise<string> {
    return this.userRepo.manager.transaction(async (manager) => {
      const [user] = await manager.query(
        'SELECT id FROM users WHERE id=$1 AND "deletedAt" IS NULL FOR UPDATE',
        [id],
      );
      if (!user) throw new NotFoundException();
      const [owned] = await manager.query(
        'SELECT id FROM workspaces WHERE "ownerUserId"=$1 AND "deletedAt" IS NULL LIMIT 1',
        [id],
      );
      if (owned)
        throw new ConflictException(
          'Close owned workspaces before deleting your account',
        );
      await manager.softDelete(Users, Number(id));
      await manager.query('DELETE FROM auth_sessions WHERE "userId"=$1', [id]);
      await manager.query('DELETE FROM account_tokens WHERE "userId"=$1', [id]);
      await manager.query(
        'UPDATE workspace_members SET "deletedAt"=now() WHERE "userId"=$1 AND "deletedAt" IS NULL',
        [id],
      );
      return `User with id: ${id} deleted successfully`;
    });
  }

  async getMyWorkpaces(userId: string | number): Promise<WorkspaceWithRole[]> {
    return await this.workspaceService.getMyWorkpaces(userId);
  }
}
