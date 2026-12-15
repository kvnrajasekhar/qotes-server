/// <reference types="jest" />
import { enqueueNotificationJob } from '../../shared/queues/quoteNotifications.queue';
jest.mock('../../shared/queues/quoteNotifications.queue', () => ({ enqueueNotificationJob: jest.fn() }));
jest.mock('../../infrastructure/mailer/forgotPasswordMailer', () => ({ forgotPasswordLink: jest.fn() }));

import { ConflictException, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import jwt from 'jsonwebtoken';
import { AuthService } from './auth.service';
import { AuthSessionStore } from './auth-session.store';

describe('AuthService (refresh token rotation)', () => {
  const REFRESH_SECRET = 'test-refresh-secret';

  let authService: AuthService;
  let userModel: { findById: jest.Mock; findOne: jest.Mock };
  let tokenModel: { exists: jest.Mock };
  let sessions: { rotate: jest.Mock; end: jest.Mock };
  let jwtService: { sign: jest.Mock };
  let configService: { get: jest.Mock };

  beforeEach(() => {
    userModel = {
      findById: jest.fn(),
      findOne: jest.fn(),
    };

    tokenModel = { exists: jest.fn().mockResolvedValue({ _id: 'stored-token' }) };
    sessions = { rotate: jest.fn().mockResolvedValue(true), end: jest.fn() };

    jwtService = {
      sign: jest.fn().mockReturnValue('new-access-token'),
    };

    configService = {
      get: jest.fn((key: string) => (key === 'REFRESH_SECRET' ? REFRESH_SECRET : undefined)),
    };

    authService = new AuthService(
      userModel as never,
      tokenModel as never,
      jwtService as unknown as JwtService,
      configService as unknown as ConfigService,
      {} as never,
      { send: jest.fn() } as never,
      sessions as unknown as AuthSessionStore
    );
  });

  it('rotates refreshToken and returns new accessToken + unique refreshToken', async () => {
    const oldRefreshToken = jwt.sign({ userId: '507f1f77bcf86cd799439011', jti: 'old-jti', sid: 'session-1', cv: 0 }, REFRESH_SECRET, {
      expiresIn: '7d',
    });

    userModel.findById.mockReturnValue({
      select: jest.fn().mockResolvedValue({
        _id: { toString: () => '507f1f77bcf86cd799439011' },
        username: 'alice',
        isBanned: false,
      }),
    });

    const result = await authService.refreshAccessToken(oldRefreshToken);

    expect(result.accessToken).toBe('new-access-token');
    expect(result.refreshToken).toBeDefined();
    expect(result.refreshToken).not.toBe(oldRefreshToken);
    expect(tokenModel.exists).not.toHaveBeenCalled();
    expect(sessions.rotate).toHaveBeenCalledWith(
      '507f1f77bcf86cd799439011', 'session-1', oldRefreshToken, result.refreshToken
    );
  });

  it('throws UnauthorizedException for invalid or expired refreshToken', async () => {
    await expect(authService.refreshAccessToken('not-a-jwt')).rejects.toThrow(
      UnauthorizedException
    );
  });

  it('rejects pre-update refresh tokens even if their MongoDB record exists', async () => {
    const token = jwt.sign({ userId: '507f1f77bcf86cd799439011', sid: 'old' }, REFRESH_SECRET);
    await expect(authService.refreshAccessToken(token)).rejects.toThrow(UnauthorizedException);
    expect(tokenModel.exists).not.toHaveBeenCalled();
    expect(sessions.rotate).not.toHaveBeenCalled();
  });

  it('cannot rotate a refresh token revoked after the initial lookup', async () => {
    const token = jwt.sign({ userId: '507f1f77bcf86cd799439011', sid: 'session-1', cv: 0 }, REFRESH_SECRET);
    userModel.findById.mockReturnValue({
      select: jest.fn().mockResolvedValue({ _id: '507f1f77bcf86cd799439011', username: 'alice' }),
    });
    sessions.rotate.mockResolvedValue(false);

    await expect(authService.refreshAccessToken(token)).rejects.toThrow(UnauthorizedException);
    expect(tokenModel.exists).not.toHaveBeenCalled();
    expect(sessions.rotate).toHaveBeenCalledWith('507f1f77bcf86cd799439011', 'session-1', token, expect.any(String));
  });

  it('throws UnauthorizedException when user is banned', async () => {
    const token = jwt.sign({ userId: '507f1f77bcf86cd799439011', jti: 'jti-1', sid: 'session-1', cv: 0 }, REFRESH_SECRET, {
      expiresIn: '7d',
    });
    userModel.findById.mockReturnValue({
      select: jest.fn().mockResolvedValue({
        _id: { toString: () => '507f1f77bcf86cd799439011' },
        username: 'alice',
        isBanned: true,
      }),
    });

    await expect(authService.refreshAccessToken(token)).rejects.toThrow(UnauthorizedException);
    expect(sessions.rotate).not.toHaveBeenCalled();
  });

  it('logs out the current session and rejects legacy bearer tokens', async () => {
    const access = jwt.sign({ userId: '507f1f77bcf86cd799439011', sid: 'session-1', cv: 0 }, 'test');
    await authService.logout('507f1f77bcf86cd799439011', access);
    expect(sessions.end).toHaveBeenCalledWith('507f1f77bcf86cd799439011', 'session-1');
    await expect(authService.logout('507f1f77bcf86cd799439011', jwt.sign({ userId: '507f1f77bcf86cd799439011' }, 'test'))).rejects.toThrow(UnauthorizedException);
  });

  it('maps a concurrent duplicate email insert to a conflict', async () => {
    const insert = jest.fn().mockRejectedValue({ code: 11000, keyPattern: { email: 1 } });
    const User = Object.assign(jest.fn().mockImplementation(() => ({ save: insert })), {
      db: { transaction: (fn: (session: object) => unknown) => fn({}) },
      findOne: jest.fn().mockReturnValue({
        select: jest.fn().mockReturnValue({ lean: jest.fn().mockResolvedValue(null) }),
      }),
    });
    authService = new AuthService(User as never, tokenModel as never, jwtService as never,
      configService as never, {} as never, {} as never, sessions as never);
    await expect(authService.saveUser('alice', 'alice@example.com', 'hash', '', '', ''))
      .rejects.toThrow(new ConflictException('Email already exists'));
  });
  it('queues registered and unknown emails before the same generic acknowledgment without account lookup', async () => {
    const oldSecret = process.env.JWT_SECRET, oldHost = process.env.LOCALHOST;
    process.env.JWT_SECRET = 'secret'; process.env.LOCALHOST = 'https://app.example.com';
    try {
      jest.mocked(enqueueNotificationJob).mockResolvedValue({ id: 'persisted' } as never);
      const unknown = await authService.generateResetTokenAndSendEmail('unknown@example.com');
      expect(await authService.generateResetTokenAndSendEmail('alice@example.com')).toEqual(unknown);
      expect(userModel.findOne).not.toHaveBeenCalled();
      expect(enqueueNotificationJob).toHaveBeenCalledWith({ type: 'password-recovery', email: 'alice@example.com' });
      jest.mocked(enqueueNotificationJob).mockRejectedValue(new Error('queue down'));
      await expect(authService.generateResetTokenAndSendEmail('alice@example.com')).rejects.toMatchObject({ status: 503 });
      await expect(authService.generateResetTokenAndSendEmail('unknown@example.com')).rejects.toMatchObject({ status: 503 });
    } finally {
      if (oldSecret === undefined) delete process.env.JWT_SECRET; else process.env.JWT_SECRET = oldSecret;
      if (oldHost === undefined) delete process.env.LOCALHOST; else process.env.LOCALHOST = oldHost;
    }
  });
});
