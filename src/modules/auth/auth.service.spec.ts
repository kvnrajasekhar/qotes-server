/* global jest, describe, beforeEach, it, expect */
/// <reference types="jest" />

import { UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import jwt from 'jsonwebtoken';
import { AuthService } from './auth.service';

describe('AuthService (refresh token rotation)', () => {
  const REFRESH_SECRET = 'test-refresh-secret';

  let authService: AuthService;
  let userModel: { findById: jest.Mock; findOne: jest.Mock };
  let tokenModel: jest.Mock & {
    deleteMany: jest.Mock;
    deleteOne: jest.Mock;
    findOne: jest.Mock;
    updateOne: jest.Mock;
  };
  let jwtService: { sign: jest.Mock };
  let configService: { get: jest.Mock };

  beforeEach(() => {
    userModel = {
      findById: jest.fn(),
      findOne: jest.fn(),
    };

    const saveMock = jest.fn().mockResolvedValue({});
    const TokenCtor = jest.fn().mockImplementation(doc => ({
      ...doc,
      save: saveMock,
    })) as unknown as typeof tokenModel;
    TokenCtor.deleteMany = jest.fn().mockResolvedValue({ deletedCount: 1 });
    TokenCtor.deleteOne = jest.fn().mockResolvedValue({ deletedCount: 1 });
    TokenCtor.findOne = jest.fn();
    TokenCtor.updateOne = jest.fn().mockResolvedValue({ matchedCount: 1 });
    tokenModel = TokenCtor;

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
      { send: jest.fn() } as never
    );
  });

  it('rotates refreshToken and returns new accessToken + unique refreshToken', async () => {
    const oldRefreshToken = jwt.sign({ userId: 'user-1', jti: 'old-jti' }, REFRESH_SECRET, {
      expiresIn: '7d',
    });

    tokenModel.findOne.mockResolvedValue({
      userId: { toString: () => 'user-1' },
      refreshToken: oldRefreshToken,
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
    expect(tokenModel.updateOne).toHaveBeenCalledWith(
      { userId: 'user-1', refreshToken: oldRefreshToken },
      { $set: { refreshToken: result.refreshToken, createdAt: expect.any(Date) } }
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
    tokenModel.findOne.mockResolvedValue(null);

    await expect(authService.refreshAccessToken(token)).rejects.toThrow(UnauthorizedException);
  });

  it('cannot rotate a refresh token revoked after the initial lookup', async () => {
    const token = jwt.sign({ userId: 'user-1' }, REFRESH_SECRET);
    tokenModel.findOne.mockResolvedValue({ userId: 'user-1', refreshToken: token });
    userModel.findById.mockReturnValue({
      select: jest.fn().mockResolvedValue({ _id: 'user-1', username: 'alice' }),
    });
    tokenModel.updateOne.mockResolvedValue({ matchedCount: 0 });

    await expect(authService.refreshAccessToken(token)).rejects.toThrow(UnauthorizedException);
    expect(tokenModel).not.toHaveBeenCalled();
  });

  it('throws UnauthorizedException when user is banned', async () => {
    const token = jwt.sign({ userId: 'user-1', jti: 'jti-1' }, REFRESH_SECRET, {
      expiresIn: '7d',
    });
    tokenModel.findOne.mockResolvedValue({
      userId: { toString: () => 'user-1' },
      refreshToken: token,
    });
    userModel.findById.mockReturnValue({
      select: jest.fn().mockResolvedValue({
        _id: { toString: () => 'user-1' },
        username: 'alice',
        isBanned: true,
      }),
    });

    await expect(authService.refreshAccessToken(token)).rejects.toThrow(UnauthorizedException);
  });
});
