import {
  BadRequestException,
  Injectable,
  Logger,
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
import { DataSource } from 'typeorm';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { isUUID } from 'class-validator';
import { EmailService } from '../email/email.service.js';
import { AccountStatus } from '../user/enum/account-status.js';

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

const digest = (value: string) =>
  createHash('sha256').update(value).digest('hex');
const available = (status: AccountStatus) =>
  [AccountStatus.ACTIVE, AccountStatus.PENDING_VERIFICATION].includes(status);

@Injectable()
export class AuthService {
  constructor(
    private readonly userService: UserService,
    private readonly jwtService: JwtService,
    private readonly db: DataSource,
    private readonly mail: EmailService,
  ) {}

  private issue(
    user: Pick<SafeUserProfile, 'id' | 'username' | 'role' | 'email'>,
    sid: string,
  ) {
    const { id, username, role, email } = user;
    return {
      accessToken: this.jwtService.sign(
        { id, username, role, email, sid, tokenType: 'access' },
        { expiresIn: '15m' },
      ),
      refreshToken: this.jwtService.sign(
        { id, sid, tokenType: 'refresh' },
        { jwtid: randomUUID(), expiresIn: '7d' },
      ),
    };
  }

  async login(login: LoginDto): Promise<AuthLoginResponse> {
    const user = await this.userService.getUserById(login.userId);
    if (!user || !available(user.accountStatus)) {
      throw new UnauthorizedException('Invalid credentials');
    }

    const isPasswordValid = await bcrypt.compare(
      login.password,
      user.passwordHash,
    );
    if (!isPasswordValid) {
      throw new UnauthorizedException('Invalid credentials');
    }

    const sid = randomUUID();
    const { accessToken, refreshToken } = this.issue(user, sid);
    await this.db.transaction(async (manager) => {
      const [active] = await manager.query(
        `SELECT id FROM users WHERE id=$1 AND "passwordHash"=$2
       AND "deletedAt" IS NULL AND "accountStatus" IN ('ACTIVE','PENDING_VERIFICATION') FOR UPDATE`,
        [user.id, user.passwordHash],
      );
      if (!active) throw new UnauthorizedException('Invalid credentials');
      await manager.query(
        'DELETE FROM auth_sessions WHERE "userId"=$1 AND "expiresAt" <= now()',
        [user.id],
      );
      await manager.query(
        `INSERT INTO auth_sessions(id,"userId","refreshHash","expiresAt")
        VALUES ($1,$2,$3,now()+interval '7 days')`,
        [sid, user.id, digest(refreshToken)],
      );
      await manager.query('UPDATE users SET "lastLoginAt"=now() WHERE id=$1', [
        user.id,
      ]);
    });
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

    if (Buffer.byteLength(rawPassword) > 72)
      throw new BadRequestException('Password exceeds 72 bytes');
    const hashedPassword = await bcrypt.hash(rawPassword, 10);
    const createdUser = await this.userService.createUser({
      email: registerDto.email,
      username: registerDto.username,
      displayName: registerDto.displayName,
      passwordHash: hashedPassword,
      role: Role.MEMBER,
    });

    await this.requestToken(createdUser.email, 'verify');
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

  async sessionUser(id: number, sid: string) {
    if (!Number.isInteger(id) || !isUUID(sid, '4'))
      throw new UnauthorizedException();
    const [user] = await this.db.query(
      `SELECT u.id,u.username,u.email,u.role FROM users u JOIN auth_sessions s ON s."userId"=u.id
     WHERE s.id=$1 AND u.id=$2 AND s."expiresAt">now() AND u."deletedAt" IS NULL
     AND u."accountStatus" IN ('ACTIVE','PENDING_VERIFICATION')`,
      [sid, id],
    );
    if (!user) throw new UnauthorizedException('Inactive session');
    return { ...user, sid };
  }

  async refreshToken(token?: string) {
    if (!token) throw new BadRequestException('Refresh token is required');
    let claims: { id: number; sid: string; tokenType: string };
    try {
      claims = this.jwtService.verify(token, { algorithms: ['HS256'] });
    } catch {
      throw new UnauthorizedException('Invalid or expired refresh token');
    }
    if (claims.tokenType !== 'refresh') throw new UnauthorizedException();
    const user = await this.sessionUser(claims.id, claims.sid);
    const pair = this.issue(user, claims.sid);
    const [updated] = await this.db.query(
      `WITH rotated AS (
     UPDATE auth_sessions SET "refreshHash"=$1,"expiresAt"=now()+interval '7 days'
     WHERE id=$2 AND "userId"=$3 AND "refreshHash"=$4 AND "expiresAt">now() RETURNING id)
     SELECT id FROM rotated`,
      [digest(pair.refreshToken), claims.sid, claims.id, digest(token)],
    );
    if (!updated)
      throw new UnauthorizedException('Refresh token expired or already used');
    return pair;
  }

  sessions(id: number, sid: string) {
    return this.db.query(
      `SELECT id,"createdAt","expiresAt",id=$2 AS "current" FROM auth_sessions
     WHERE "userId"=$1 AND "expiresAt">now() ORDER BY "createdAt" DESC`,
      [id, sid],
    );
  }

  async logout(id: number, sid: string) {
    const [removed] = await this.db.query(
      `WITH removed AS (DELETE FROM auth_sessions WHERE "userId"=$1 AND id=$2 RETURNING id)
     SELECT id FROM removed`,
      [id, sid],
    );
    if (!removed) throw new NotFoundException('Session not found');
    return { success: true, message: 'Logged out successfully' };
  }

  async logoutAll(id: number) {
    await this.db.query('DELETE FROM auth_sessions WHERE "userId"=$1', [id]);
    return {
      success: true,
      message: 'All active sessions for this user have been terminated',
    };
  }

  async requestToken(email: string, purpose: 'reset' | 'verify') {
    const token = randomBytes(32).toString('hex');
    const [issued] = await this.db.query(
      `INSERT INTO account_tokens ("userId",email,purpose,digest,"expiresAt")
     SELECT id,email,$2,$3,now()+interval '30 minutes' FROM users WHERE email=$1 AND "deletedAt" IS NULL
     AND "accountStatus" IN ('ACTIVE','PENDING_VERIFICATION') AND ($2='reset' OR "emailVerifiedAt" IS NULL)
     ON CONFLICT ("userId",purpose) DO UPDATE SET digest=EXCLUDED.digest,email=EXCLUDED.email,
     "issuedAt"=now(),"expiresAt"=EXCLUDED."expiresAt" WHERE account_tokens."issuedAt"<now()-interval '60 seconds'
     RETURNING "userId"`,
      [email, purpose, digest(token)],
    );
    if (issued) {
      const subject =
        purpose === 'reset' ? 'Reset your password' : 'Verify your email';
      void this.mail
        .sendMail(
          email,
          subject,
          subject + ' with this one-time token within 30 minutes: ' + token,
        )
        .catch(() =>
          Logger.warn('Account email failed to send', 'AuthService'),
        );
    }
    return {
      success: true,
      message: 'If eligible, you will receive an email shortly.',
    };
  }

  private async consume(
    token: string,
    purpose: 'reset' | 'verify',
    password?: string,
  ) {
    return this.db.transaction(async (manager) => {
      const [user] = await manager.query(
        `SELECT u.id FROM users u JOIN account_tokens t ON t."userId"=u.id
       WHERE t.digest=$1 AND t.purpose=$2 AND t.email=u.email AND t."expiresAt">now()
       AND u."deletedAt" IS NULL AND u."accountStatus" IN ('ACTIVE','PENDING_VERIFICATION') FOR UPDATE OF u`,
        [digest(token), purpose],
      );
      if (!user) throw new UnauthorizedException('Invalid or expired token');
      const [removed] = await manager.query(
        `WITH used AS (DELETE FROM account_tokens WHERE digest=$1 AND purpose=$2
       AND "expiresAt">clock_timestamp() RETURNING "userId") SELECT * FROM used`,
        [digest(token), purpose],
      );
      if (!removed) throw new UnauthorizedException('Invalid or expired token');
      if (password) {
        await manager.query(
          'UPDATE users SET "passwordHash"=$1,"updatedAt"=now() WHERE id=$2',
          [await bcrypt.hash(password, 10), user.id],
        );
        await manager.query('DELETE FROM auth_sessions WHERE "userId"=$1', [
          user.id,
        ]);
      } else {
        await manager.query(
          `UPDATE users SET "emailVerifiedAt"=now(),"accountStatus"='ACTIVE',"updatedAt"=now() WHERE id=$1`,
          [user.id],
        );
      }
    });
  }

  async verifyEmail(token: string) {
    await this.consume(token, 'verify');
    return { success: true, message: 'Email verified' };
  }

  async resetPassword(dto: ResetPasswordDto) {
    if (
      !dto.newPassword ||
      dto.newPassword.length < 6 ||
      Buffer.byteLength(dto.newPassword) > 72
    )
      throw new BadRequestException('Invalid password length');
    await this.consume(dto.token, 'reset', dto.newPassword);
    return { success: true, message: 'Password has been reset successfully' };
  }
}
