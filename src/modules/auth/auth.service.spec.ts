import { forgotPasswordLink } from '../../infrastructure/mailer/forgotPasswordMailer';
jest.mock('../../infrastructure/mailer/forgotPasswordMailer', () => ({ forgotPasswordLink: jest.fn() }));
/* global jest, describe, beforeEach, it, expect */
/// <reference types="jest" />

import { ConflictException, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import jwt from 'jsonwebtoken';
import { AuthService } from './auth.service';
import { AuthSessionStore, tokenDigest } from './auth-session.store';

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
    const oldRefreshToken = jwt.sign({ userId: 'user-1', jti: 'old-jti' }, REFRESH_SECRET, {
      expiresIn: '7d',
    });

    userModel.findById.mockReturnValue({
      select: jest.fn().mockResolvedValue({
        _id: { toString: () => 'user-1' },
        username: 'alice',
        isBanned: false,
      }),
    });

    const result = await authService.refreshAccessToken(oldRefreshToken);

    expect(result.accessToken).toBe('new-access-token');
    expect(result.refreshToken).toBeDefined();
    expect(result.refreshToken).not.toBe(oldRefreshToken);
    expect(tokenModel.exists).toHaveBeenCalledWith({ userId: 'user-1', refreshToken: oldRefreshToken });
    expect(sessions.rotate).toHaveBeenCalledWith(
      'user-1', tokenDigest(oldRefreshToken), oldRefreshToken, result.refreshToken, true
    );
  });

  it('throws UnauthorizedException for invalid or expired refreshToken', async () => {
    await expect(authService.refreshAccessToken('not-a-jwt')).rejects.toThrow(
      UnauthorizedException
    );
  });

  it('throws UnauthorizedException when refreshToken is not in token store', async () => {
    const token = jwt.sign({ userId: 'user-1', jti: 'jti-1' }, REFRESH_SECRET, {
      expiresIn: '7d',
    });
    tokenModel.exists.mockResolvedValue(null);

    await expect(authService.refreshAccessToken(token)).rejects.toThrow(UnauthorizedException);
  });

  it('cannot rotate a refresh token revoked after the initial lookup', async () => {
    const token = jwt.sign({ userId: 'user-1', sid: 'session-1' }, REFRESH_SECRET);
    userModel.findById.mockReturnValue({
      select: jest.fn().mockResolvedValue({ _id: 'user-1', username: 'alice' }),
    });
    sessions.rotate.mockResolvedValue(false);

    await expect(authService.refreshAccessToken(token)).rejects.toThrow(UnauthorizedException);
    expect(tokenModel.exists).not.toHaveBeenCalled();
    expect(sessions.rotate).toHaveBeenCalledWith('user-1', 'session-1', token, expect.any(String), false);
  });

  it('throws UnauthorizedException when user is banned', async () => {
    const token = jwt.sign({ userId: 'user-1', jti: 'jti-1' }, REFRESH_SECRET, {
      expiresIn: '7d',
    });
    userModel.findById.mockReturnValue({
      select: jest.fn().mockResolvedValue({
        _id: { toString: () => 'user-1' },
        username: 'alice',
        isBanned: true,
      }),
    });

    await expect(authService.refreshAccessToken(token)).rejects.toThrow(UnauthorizedException);
    expect(sessions.rotate).not.toHaveBeenCalled();
  });

  it('revokes a legacy access token for its remaining lifetime', async () => {
    const legacyAccess = jwt.sign({ userId: 'user-1' }, 'test', { expiresIn: 60 });
    await authService.logout('user-1', legacyAccess);
    expect(sessions.end).toHaveBeenCalledWith('user-1', undefined, legacyAccess, expect.any(Number), undefined);
    expect(sessions.end.mock.calls[0][3]).toBeGreaterThan(0);
    expect(sessions.end.mock.calls[0][3]).toBeLessThanOrEqual(60);
  });

  it('revokes the migrated refresh session when logout uses the old access token', async () => {
    const access = jwt.sign({ userId: 'user-1' }, 'test', { expiresIn: 60 });
    const refresh = jwt.sign({ userId: 'user-1', sid: 'migrated-session' }, REFRESH_SECRET);
    await authService.logout('user-1', access, refresh);
    expect(sessions.end).toHaveBeenCalledWith(
      'user-1', undefined, access, expect.any(Number), 'migrated-session'
    );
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
  it('returns identical recovery responses without waiting for provider latency', async () => {
    configService.get.mockImplementation((key: string) => key === 'JWT_SECRET' ? 'secret' : key === 'LOCALHOST' ? 'https://app.example.com' : undefined);
    userModel.findOne.mockReturnValueOnce({ select: async () => null });
    const unknown = await authService.generateResetTokenAndSendEmail('unknown@example.com');
    const send = jest.mocked(forgotPasswordLink).mockReturnValueOnce(new Promise<void>(() => {}));
    userModel.findOne.mockReturnValueOnce({ select: async () => ({ _id: 'user-1', email: 'alice@example.com', password: 'hash' }) });
    const known = await authService.generateResetTokenAndSendEmail('alice@example.com');
    expect(known).toEqual(unknown);
    expect(known).toEqual({ success: true, message: 'If an account exists, a password reset link will be sent.' });
    expect(send).toHaveBeenCalledWith('alice@example.com', expect.stringContaining('https://app.example.com/forgotpassword/user-1/'));
  });

  it('does not disclose mail delivery failures in the recovery response', async () => {
    configService.get.mockImplementation((key: string) => key === 'JWT_SECRET' ? 'secret' : key === 'LOCALHOST' ? 'https://app.example.com' : undefined);
    userModel.findOne.mockReturnValueOnce({ select: async () => ({ _id: 'user-1', email: 'alice@example.com', password: 'hash' }) });
    jest.mocked(forgotPasswordLink).mockRejectedValueOnce(new Error('provider down'));
    await expect(authService.generateResetTokenAndSendEmail('alice@example.com')).resolves.toEqual({ success: true, message: 'If an account exists, a password reset link will be sent.' });
  });

  it('acknowledges recovery independently of account lookup latency and failure', async () => {
    configService.get.mockImplementation((key: string) => key === 'JWT_SECRET' ? 'secret' : key === 'LOCALHOST' ? 'https://app.example.com' : undefined);
    userModel.findOne.mockReturnValueOnce({ select: () => new Promise(() => {}) });
    const pending = await authService.generateResetTokenAndSendEmail('pending@example.com');
    userModel.findOne.mockReturnValueOnce({ select: () => Promise.reject(new Error('database unavailable')) });
    expect(await authService.generateResetTokenAndSendEmail('failed@example.com')).toEqual(pending);
    expect(pending.message).toBe('If an account exists, a password reset link will be sent.');
  });

});
