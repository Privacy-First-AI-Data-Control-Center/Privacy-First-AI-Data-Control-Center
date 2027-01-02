import {
  BadRequestException,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import * as bcrypt from 'bcrypt';
import { LoginDto } from './dto/login.dto.js';
import { RegisterDto } from './dto/register.dto.js';
import { ResetPasswordDto } from './dto/reset-password.dto.js';
import { UserService, type SafeUserProfile } from '../user/user.service.js';
import { Role } from '../user/enum/role.js';
import type { AccountStatus } from '../user/enum/account-status.js';

export interface AuthLoginResponse {
  accessToken: string;
  refreshToken: string;
  user: {
    id: number;
    email: string;
    username: string;
    displayName: string;
    role: Role;
    accountStatus: AccountStatus;
  };
}

export interface AuthRegisterResponse {
  success: true;
  message: string;
  user: {
    id: number;
    email: string;
    username: string;
    displayName: string;
    role: Role;
  };
}

@Injectable()
export class AuthService {
  private readonly blacklistedTokens = new Set<string>();
  private readonly userLogoutAllTimestamps = new Map<number, number>();

  constructor(
    private readonly userService: UserService,
    private readonly jwtService: JwtService,
  ) {}

  async login(login: LoginDto): Promise<AuthLoginResponse> {
    const user = await this.userService.getUserById(login.userId);
    if (!user) {
      throw new UnauthorizedException('Invalid credentials');
    }

    const isPasswordValid = await bcrypt.compare(login.password, user.passwordHash);
    if (!isPasswordValid) {
      throw new UnauthorizedException('Invalid credentials');
    }

    const payload = {
      id: user.id,
      username: user.username,
      email: user.email,
      role: user.role,
    };

    const accessToken = this.jwtService.sign(payload);
    const refreshToken = this.jwtService.sign(
      { ...payload, tokenType: 'refresh' },
      { expiresIn: '7d' },
    );

    if (typeof this.userService.recordLastLogin === 'function') {
      await this.userService.recordLastLogin(user.id).catch(() => undefined);
    }

    return {
      accessToken,
      refreshToken,
      user: {
        id: user.id,
        email: user.email,
        username: user.username,
        displayName: user.displayName,
        role: user.role,
        accountStatus: user.accountStatus,
      },
    };
  }

  async registration(registerDto: RegisterDto): Promise<AuthRegisterResponse> {
    const rawPassword = registerDto.password ?? registerDto.passwordHash;
    if (!rawPassword || rawPassword.length < 6) {
      throw new BadRequestException('Password must be at least 6 characters');
    }

    const hashedPassword = await bcrypt.hash(rawPassword, 10);
    const createdUser = await this.userService.createUser({
      email: registerDto.email,
      username: registerDto.username,
      displayName: registerDto.displayName,
      passwordHash: hashedPassword,
      role: registerDto.role ?? Role.MEMBER,
    });

    return {
      success: true,
      message: 'User registered successfully',
      user: {
        id: createdUser.id,
        email: createdUser.email,
        username: createdUser.username,
        displayName: createdUser.displayName,
        role: createdUser.role,
      },
    };
  }

  async getMe(userId: number): Promise<SafeUserProfile> {
    const profile = await this.userService.getSafeProfile(userId);
    if (!profile) {
      throw new NotFoundException('User not found');
    }
    return profile;
  }

  async refreshToken(token?: string): Promise<{ accessToken: string; refreshToken: string }> {
    if (!token) {
      throw new BadRequestException('Refresh token is required');
    }

    if (this.isTokenBlacklisted(token)) {
      throw new UnauthorizedException('Token has been revoked');
    }

    let decoded: {
      id: number;
      iat?: number;
      tokenType?: string;
    };

    try {
      decoded = this.jwtService.verify(token);
    } catch {
      throw new UnauthorizedException('Invalid or expired refresh token');
    }

    if (decoded.tokenType !== 'refresh') {
      throw new UnauthorizedException('Invalid refresh token type');
    }

    if (this.isTokenBlacklisted(token, decoded.id, decoded.iat)) {
      throw new UnauthorizedException('Session has been terminated');
    }

    const user = await this.userService.getProfile(decoded.id);
    if (!user) {
      throw new UnauthorizedException('User not found');
    }

    // Rotate and immediately revoke the consumed refresh token to prevent replay
    this.blacklistedTokens.add(token);

    const payload = {
      id: user.id,
      username: user.username,
      email: user.email,
      role: user.role,
    };

    const newAccessToken = this.jwtService.sign(payload);
    const newRefreshToken = this.jwtService.sign(
      { ...payload, tokenType: 'refresh' },
      { expiresIn: '7d' },
    );

    return {
      accessToken: newAccessToken,
      refreshToken: newRefreshToken,
    };
  }

  async logout(userId: number, token?: string): Promise<{ success: boolean; message: string }> {
    if (token) {
      this.blacklistedTokens.add(token);
    }
    return {
      success: true,
      message: 'Logged out successfully',
    };
  }

  async logoutAll(userId: number, token?: string): Promise<{ success: boolean; message: string }> {
    if (token) {
      this.blacklistedTokens.add(token);
    }
    this.userLogoutAllTimestamps.set(userId, Date.now());
    return {
      success: true,
      message: 'All active sessions for this user have been terminated',
    };
  }

  isTokenBlacklisted(token: string, userId?: number, tokenIssuedAtSeconds?: number): boolean {
    if (this.blacklistedTokens.has(token)) {
      return true;
    }
    if (userId && tokenIssuedAtSeconds && this.userLogoutAllTimestamps.has(userId)) {
      const logoutAllTime = this.userLogoutAllTimestamps.get(userId)!;
      if (tokenIssuedAtSeconds * 1000 < logoutAllTime) {
        return true;
      }
    }
    return false;
  }

  async resetPassword(dto: ResetPasswordDto): Promise<{ success: boolean; message: string }> {
    if (!dto.token || !dto.newPassword) {
      throw new BadRequestException('Token and new password are required');
    }

    if (this.isTokenBlacklisted(dto.token)) {
      throw new UnauthorizedException('Reset token has already been used or revoked');
    }

    try {
      const decoded = this.jwtService.verify(dto.token);

      if (decoded.type !== 'password-reset') {
        throw new BadRequestException('Invalid token type for password reset');
      }

      const user = await this.userService.getProfile(decoded.id);
      if (!user) {
        throw new NotFoundException('User not found');
      }

      const newHash = await bcrypt.hash(dto.newPassword, 10);
      await this.userService.updatePasswordHash(user.id, newHash);

      // Invalidate used reset token
      this.blacklistedTokens.add(dto.token);

      // Terminate all sessions for security
      await this.logoutAll(user.id);

      return {
        success: true,
        message: 'Password has been reset successfully',
      };
    } catch (err: unknown) {
      if (
        err instanceof BadRequestException ||
        err instanceof NotFoundException ||
        err instanceof UnauthorizedException
      ) {
        throw err;
      }
      throw new UnauthorizedException('Invalid or expired password reset token');
    }
  }
}
