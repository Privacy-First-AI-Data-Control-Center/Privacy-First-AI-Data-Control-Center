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
import { WorkspaceService, type WorkspaceWithRole } from '../workspace/workspace.service.js';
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
      where: [{ username: userId }, { email: userId }],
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
      throw new ConflictException('A user with this email or username already exists');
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
      if (err instanceof ConflictException) {
        throw err;
      }
      throw new BadRequestException('Failed to create user');
    }
  }

  async updateUser(id: string | number, updateProfileDto: UpdateMyProfileDto): Promise<string> {
    const user = await this.getProfile(id);
    if (!user) {
      throw new NotFoundException(`User with id ${id} not found`);
    }

    // Explicitly whitelist ONLY safe self-editable profile fields to prevent privilege escalation
    const safePatch: Partial<Pick<Users, 'displayName' | 'username' | 'email'>> = {};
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

    const res = (await this.userRepo.update({ id: user.id }, safePatch)).affected;
    if (res != null && res > 0) {
      return 'updated successfully';
    }
    return 'Failed to update';
  }

  async changePassword(id: string | number, changePasswordDto: ChangePasswordDto): Promise<string> {
    const user = await this.getProfile(id);
    if (!user) {
      throw new NotFoundException('User not found');
    }

    const isMatch = await bcrypt.compare(changePasswordDto.currentPassword, user.passwordHash);
    if (!isMatch) {
      throw new BadRequestException('Current password is incorrect');
    }

    const newHash = await bcrypt.hash(changePasswordDto.newPassword, 10);
    await this.userRepo.update({ id: user.id }, { passwordHash: newHash });
    try {
      await this.emailService.sendMail(
        user.email,
        'Your password has been changed',
        `Your password has been changed at ${new Date().toISOString()}`,
      );
    } catch {
      this.logger.warn(`Password-change notification email failed for user #${user.id}`);
    }
    return 'Password changed successfully';
  }

  async deleteUser(id: string | number): Promise<string> {
    const res = (await this.userRepo.softDelete(Number(id))).affected;
    if (res != null && res > 0) {
      return `User with id: ${id} deleted successfully`;
    }
    return 'User not found';
  }

  async getMyWorkpaces(userId: string | number): Promise<WorkspaceWithRole[]> {
    return await this.workspaceService.getMyWorkpaces(userId);
  }

  async updatePasswordHash(userId: number, passwordHash: string): Promise<boolean> {
    const res = (await this.userRepo.update({ id: userId }, { passwordHash })).affected;
    return res != null && res > 0;
  }

  async recordLastLogin(userId: number): Promise<void> {
    await this.userRepo.update({ id: userId }, { lastLoginAt: new Date() });
  }
}
