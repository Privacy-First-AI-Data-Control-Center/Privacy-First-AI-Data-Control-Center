import {
  BadRequestException,
  UnauthorizedException,
  ValidationPipe,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import * as bcrypt from 'bcrypt';
import { describe, expect, it, vi } from 'vitest';
import { AuthService } from './auth.service.js';
import { RegisterDto } from './dto/register.dto.js';
import { resolveJwtSecret } from './jwt-secret.util.js';
import { resolveListenHost } from '../common/listen-host.util.js';
import { UpdateMyProfileDto } from '../user/dto/update-my-profile.dto.js';
import { UserService } from '../user/user.service.js';
import { Role } from '../user/enum/role.js';
import { AccountStatus } from '../user/enum/account-status.js';

describe('Auth & User Security Hardening', () => {
  describe('resolveJwtSecret', () => {
    const resolve = (env: Record<string, string>) =>
      resolveJwtSecret(new ConfigService(env));
    const strong = 'synthetic-test-jwt-secret-value-0123456789';

    it('returns configured JWT_SECRET when present', () => {
      expect(resolve({ JWT_SECRET: strong, NODE_ENV: 'production' })).toBe(
        strong,
      );
    });

    it.each(['development', 'test', 'production', ''])(
      'refuses to start without JWT_SECRET when NODE_ENV is "%s"',
      (NODE_ENV) => {
        expect(() => resolve({ NODE_ENV })).toThrow(/JWT_SECRET/);
        expect(() => resolve({ NODE_ENV, JWT_SECRET: '   ' })).toThrow(
          /JWT_SECRET/,
        );
      },
    );

    it.each([
      [
        'the old default published in this repository',
        'dev-local-jwt-secret-change-in-prod',
      ],
      ['the README placeholder', '<generate-a-strong-random-secret>'],
      ['a value under 32 characters', 'short-secret'],
    ])('rejects %s without printing it', (_label, JWT_SECRET) => {
      let message = '';
      try {
        resolve({ JWT_SECRET });
      } catch (error) {
        message = (error as Error).message;
      }
      expect(message).toMatch(/JWT_SECRET/);
      expect(message).not.toContain(JWT_SECRET);
    });
  });

  describe('resolveListenHost', () => {
    it('is reachable only from this machine unless production or HOST says otherwise', () => {
      expect(resolveListenHost({})).toBe('127.0.0.1');
      expect(resolveListenHost({ NODE_ENV: 'development' })).toBe('127.0.0.1');
      expect(resolveListenHost({ NODE_ENV: 'production' })).toBe('0.0.0.0');
      expect(
        resolveListenHost({ NODE_ENV: 'production', HOST: '127.0.0.1' }),
      ).toBe('127.0.0.1');
      expect(resolveListenHost({ HOST: ' 0.0.0.0 ' })).toBe('0.0.0.0');
    });
  });

  describe('AuthService', () => {
    const jwtService = new JwtService({ secret: 'synthetic-unit-test-secret' });

    const makeAuthService = (
      userServiceOverrides: Record<string, unknown> = {},
    ) => {
      const userService = {
        getUserById: vi.fn(),
        createUser: vi.fn(),
        getProfile: vi.fn(),
        getSafeProfile: vi.fn(),
        ...userServiceOverrides,
      };
      const db = {
        transaction: async (run: Function) =>
          run({ query: async () => [{ id: 42 }] }),
        query: vi.fn().mockResolvedValue([]),
      };
      return {
        db,
        authService: new AuthService(
          userService as never,
          jwtService,
          db as never,
          { sendMail: vi.fn(async () => {}) } as never,
        ),
        userService,
      };
    };

    it('throws UnauthorizedException on unknown user or incorrect password (never returns HTTP 201 string)', async () => {
      const passwordHash = await bcrypt.hash('SyntheticPass!123', 4);
      const { authService } = makeAuthService({
        getUserById: vi.fn(async (id: string) =>
          id === 'alice@example.test'
            ? {
                id: 1,
                email: 'alice@example.test',
                username: 'alice',
                displayName: 'Alice Test',
                passwordHash,
                role: Role.MEMBER,
                accountStatus: AccountStatus.ACTIVE,
              }
            : null,
        ),
      });

      await expect(
        authService.login({
          userId: 'ghost@example.test',
          password: 'SyntheticPass!123',
        }),
      ).rejects.toThrow(UnauthorizedException);

      await expect(
        authService.login({
          userId: 'alice@example.test',
          password: 'WrongPassword!999',
        }),
      ).rejects.toThrow(UnauthorizedException);
    });

    it('returns tokens and sanitized user object without passwordHash on valid login', async () => {
      const passwordHash = await bcrypt.hash('SyntheticPass!123', 4);
      const { authService } = makeAuthService({
        getUserById: vi.fn(async () => ({
          id: 42,
          email: 'alice@example.test',
          username: 'alice',
          displayName: 'Alice Test',
          passwordHash,
          role: Role.MEMBER,
          accountStatus: AccountStatus.ACTIVE,
        })),
      });

      const result = await authService.login({
        userId: 'alice@example.test',
        password: 'SyntheticPass!123',
      });

      expect(result.accessToken).toBeTruthy();
      expect(result.refreshToken).toBeTruthy();
      expect(result.user).toEqual({
        id: 42,
        email: 'alice@example.test',
        username: 'alice',
        displayName: 'Alice Test',
        role: Role.MEMBER,
        accountStatus: AccountStatus.ACTIVE,
      });
      expect(
        (result.user as Record<string, unknown>).passwordHash,
      ).toBeUndefined();
    });

    it('registers user with password alias and defaults role to MEMBER', async () => {
      const { authService, userService } = makeAuthService({
        createUser: vi.fn(async (dto: Record<string, unknown>) => ({
          id: 9,
          email: dto.email,
          username: dto.username,
          displayName: dto.displayName,
          role: dto.role,
          passwordHash: dto.passwordHash,
        })),
      });

      const res = await authService.registration({
        email: 'bob@example.test',
        username: 'bob',
        displayName: 'Bob Tester',
        password: 'SyntheticPass!123',
      });

      expect(res).toEqual({
        success: true,
        message: 'User registered successfully',
        user: {
          id: 9,
          email: 'bob@example.test',
          username: 'bob',
          displayName: 'Bob Tester',
          role: Role.MEMBER,
        },
      });
      expect(userService.createUser).toHaveBeenCalledWith(
        expect.objectContaining({
          email: 'bob@example.test',
          username: 'bob',
          displayName: 'Bob Tester',
          role: Role.MEMBER,
        }),
      );
    });

    it('rejects privileged accountStatus injection in RegisterDto via ValidationPipe', async () => {
      const pipe = new ValidationPipe({
        transform: true,
        whitelist: true,
        forbidNonWhitelisted: true,
      });

      await expect(
        pipe.transform(
          {
            email: 'eve@example.test',
            username: 'eve',
            displayName: 'Eve Attacker',
            password: 'SyntheticPass!123',
            accountStatus: AccountStatus.ACTIVE,
          },
          { type: 'body', metatype: RegisterDto },
        ),
      ).rejects.toThrow(BadRequestException);
    });

    it('rejects access tokens on refresh and blacklists rotated refresh tokens against replay', async () => {
      const mockUser = {
        id: 7,
        email: 'carol@example.test',
        username: 'carol',
        displayName: 'Carol Test',
        role: Role.MEMBER,
        accountStatus: AccountStatus.ACTIVE,
      };
      const { authService, db } = makeAuthService({
        getProfile: vi.fn(async () => mockUser),
      });

      const accessToken = jwtService.sign({
        id: mockUser.id,
        username: mockUser.username,
        email: mockUser.email,
        role: mockUser.role,
      });
      await expect(authService.refreshToken(accessToken)).rejects.toThrow(
        UnauthorizedException,
      );

      const refreshToken = jwtService.sign(
        {
          id: mockUser.id,
          username: mockUser.username,
          email: mockUser.email,
          role: mockUser.role,
          tokenType: 'refresh',
          sid: '00112233-4455-4677-8899-aabbccddeeff',
        },
        { expiresIn: '7d' },
      );

      db.query
        .mockResolvedValueOnce([mockUser])
        .mockResolvedValueOnce([{ id: 1 }])
        .mockResolvedValueOnce([mockUser])
        .mockResolvedValueOnce([]);
      const rotated = await authService.refreshToken(refreshToken);
      expect(rotated.accessToken).toBeTruthy();
      expect(rotated.refreshToken).toBeTruthy();

      // Replaying the consumed refresh token must fail
      await expect(authService.refreshToken(refreshToken)).rejects.toThrow(
        UnauthorizedException,
      );
    });
  });

  describe('Profile Update Privilege Escalation Prevention', () => {
    it('blocks role, accountStatus, and passwordHash tampering at ValidationPipe boundary', async () => {
      const pipe = new ValidationPipe({
        transform: true,
        whitelist: true,
        forbidNonWhitelisted: true,
      });

      await expect(
        pipe.transform(
          { displayName: 'Legit Name', role: Role.OWNER },
          { type: 'body', metatype: UpdateMyProfileDto },
        ),
      ).rejects.toThrow(BadRequestException);

      await expect(
        pipe.transform(
          { displayName: 'Legit Name', accountStatus: AccountStatus.ACTIVE },
          { type: 'body', metatype: UpdateMyProfileDto },
        ),
      ).rejects.toThrow(BadRequestException);

      await expect(
        pipe.transform(
          { displayName: 'Legit Name', passwordHash: 'injected-hash' },
          { type: 'body', metatype: UpdateMyProfileDto },
        ),
      ).rejects.toThrow(BadRequestException);
    });

    it('strips non-whitelisted fields defensively inside UserService.updateUser', async () => {
      const userRepo = {
        findOne: vi.fn(async () => ({
          id: 5,
          email: 'member@example.test',
          username: 'member',
          displayName: 'Member One',
          role: Role.MEMBER,
          accountStatus: AccountStatus.ACTIVE,
          passwordHash: 'hash',
        })),
        update: vi.fn(async () => ({ affected: 1 })),
      };
      const userService = new UserService(
        userRepo as never,
        { sendMail: vi.fn() } as never,
        {} as never,
      );

      const tamperedPayload = {
        displayName: 'Updated Member',
        role: Role.OWNER,
        accountStatus: AccountStatus.SUSPENDED,
        passwordHash: 'tampered',
      } as unknown as UpdateMyProfileDto;

      const msg = await userService.updateUser(5, tamperedPayload);
      expect(msg).toBe('updated successfully');
      expect(userRepo.update).toHaveBeenCalledWith(
        { id: 5 },
        { displayName: 'Updated Member' },
      );
    });
  });
});
