/* global jest, describe, beforeEach, it, expect */
/// <reference types="jest" />
jest.mock('../../shared/queues/quoteNotifications.queue', () => ({ enqueueNotificationJob: jest.fn() }));

import { BadRequestException, UnauthorizedException, ValidationPipe } from '@nestjs/common';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { LoginDto, LogoutDto, RefreshTokenDto } from './dto/auth.dto';
import { AuthenticatedRequest } from '../../shared/interfaces/authenticated-request.interface';
import { Response } from 'express';

describe('AuthController', () => {
  let controller: AuthController;
  let authService: jest.Mocked<Pick<AuthService, 'login' | 'refreshAccessToken' | 'logout'>>;
  let res: jest.Mocked<Pick<Response, 'cookie' | 'clearCookie'>>;

  beforeEach(() => {
    authService = {
      login: jest.fn(),
      refreshAccessToken: jest.fn(),
      logout: jest.fn(),
    };
    controller = new AuthController(authService as unknown as AuthService);
    res = {
      cookie: jest.fn(),
      clearCookie: jest.fn(),
    };
  });

  const makeReq = (overrides: Partial<AuthenticatedRequest> = {}): AuthenticatedRequest =>
    ({
      headers: {},
      cookies: {},
      ...overrides,
    }) as AuthenticatedRequest;

  describe('login', () => {
    it('sets HttpOnly cookie and omits refreshToken from JSON for web clients', async () => {
      authService.login.mockResolvedValue({
        accessToken: 'access-123',
        refreshToken: 'refresh-123',
        userId: 'user-1' as never,
      });

      const result = await controller.login(
        makeReq(),
        res as unknown as Response,
        { identifier: 'alice', password: 'secret' }
      );

      expect(res.cookie).toHaveBeenCalledWith(
        'refreshToken',
        'refresh-123',
        expect.objectContaining({ httpOnly: true })
      );
      expect(result).toEqual({
        success: true,
        statusCode: 200,
        message: 'Login successful',
        data: {
          accessToken: 'access-123',
          userId: 'user-1',
        },
      });
      expect('refreshToken' in result.data).toBe(false);
    });

    it('returns refreshToken in JSON without cookies when X-Client-Platform is native', async () => {
      authService.login.mockResolvedValue({
        accessToken: 'access-123',
        refreshToken: 'refresh-123',
        userId: 'user-1' as never,
      });

      const result = await controller.login(
        makeReq({ headers: { 'x-client-platform': 'Native' } }),
        res as unknown as Response,
        { identifier: 'alice', password: 'secret' }
      );

      expect(res.cookie).not.toHaveBeenCalled();
      expect(result.data).toEqual({
        accessToken: 'access-123',
        userId: 'user-1',
        refreshToken: 'refresh-123',
      });
    });

    it('throws UnauthorizedException (401) on invalid credentials', async () => {
      authService.login.mockResolvedValue(null);

      await expect(
        controller.login(makeReq(), res as unknown as Response, {
          identifier: 'alice',
          password: 'wrong',
        })
      ).rejects.toThrow(UnauthorizedException);
    });
  });

  describe('refresh', () => {
    it('refreshes using cookie for web clients and omits refreshToken from JSON', async () => {
      authService.refreshAccessToken.mockResolvedValue({
        accessToken: 'access-new',
        refreshToken: 'refresh-rotated',
      });

      const result = await controller.refresh(
        makeReq({ cookies: { refreshToken: 'refresh-old' } }),
        res as unknown as Response,
        {}
      );

      expect(authService.refreshAccessToken).toHaveBeenCalledWith('refresh-old');
      expect(res.cookie).toHaveBeenCalledWith(
        'refreshToken',
        'refresh-rotated',
        expect.objectContaining({ httpOnly: true })
      );
      expect(result).toEqual({
        success: true,
        statusCode: 200,
        message: 'Token refreshed successfully',
        data: { accessToken: 'access-new' },
      });
    });

    it('accepts refreshToken in body and returns rotated refreshToken for native clients', async () => {
      authService.refreshAccessToken.mockResolvedValue({
        accessToken: 'access-new',
        refreshToken: 'refresh-rotated',
      });

      const result = await controller.refresh(
        makeReq({ headers: { 'x-client-platform': 'native' } }),
        res as unknown as Response,
        { refreshToken: 'refresh-old' }
      );

      expect(authService.refreshAccessToken).toHaveBeenCalledWith('refresh-old');
      expect(result.data).toEqual({
        accessToken: 'access-new',
        refreshToken: 'refresh-rotated',
      });
    });

    it('accepts refreshToken in x-refresh-token header when no cookie or body is sent', async () => {
      authService.refreshAccessToken.mockResolvedValue({
        accessToken: 'access-new',
        refreshToken: 'refresh-rotated',
      });

      const result = await controller.refresh(
        makeReq({
          headers: {
            'x-client-platform': 'native',
            'x-refresh-token': 'refresh-from-header',
          },
        }),
        res as unknown as Response,
        {}
      );

      expect(authService.refreshAccessToken).toHaveBeenCalledWith('refresh-from-header');
      expect(result.data).toEqual({
        accessToken: 'access-new',
        refreshToken: 'refresh-rotated',
      });
    });

    it('throws UnauthorizedException (401) when no refresh token is provided', async () => {
      await expect(
        controller.refresh(makeReq(), res as unknown as Response, {})
      ).rejects.toThrow(UnauthorizedException);
    });
  });

  describe('logout', () => {
    const user = { userId: 'user-1' };
    const headers = { authorization: 'Bearer access-token' };

    it('deletes refreshToken from cookie and clears cookie', async () => {
      const result = await controller.logout(
        makeReq({ user, headers, cookies: { refreshToken: 'refresh-cookie' } }),
        res as unknown as Response,
        {}
      );

      expect(authService.logout).toHaveBeenCalledWith('user-1', 'access-token', 'refresh-cookie');
      expect(res.clearCookie).toHaveBeenCalledWith('refreshToken', expect.objectContaining({ httpOnly: true, path: '/' }));
      expect(result).toEqual({
        success: true,
        statusCode: 200,
        message: 'Logged out successfully',
        data: {},
      });
    });

    it('deletes refreshToken from body when no cookie is sent', async () => {
      const result = await controller.logout(
        makeReq({ user, headers: { ...headers, 'x-client-platform': 'native' } }),
        res as unknown as Response,
        { refreshToken: 'refresh-body' }
      );

      expect(authService.logout).toHaveBeenCalledWith('user-1', 'access-token', 'refresh-body');
      expect(res.clearCookie).toHaveBeenCalledWith('refreshToken', expect.objectContaining({ path: '/' }));
      expect(result.statusCode).toBe(200);
    });

    it('revokes the access session without requiring a refresh token', async () => {
      const result = await controller.logout(makeReq({ user, headers }), res as unknown as Response, {});

      expect(authService.logout).toHaveBeenCalledWith('user-1', 'access-token', undefined);
      expect(res.clearCookie).toHaveBeenCalledWith('refreshToken', expect.objectContaining({ path: '/' }));
      expect(result.statusCode).toBe(200);
    });
  });

  describe('DTO boundary validation', () => {
    const pipe = new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    });

    it('rejects empty refreshToken in RefreshTokenDto', async () => {
      await expect(
        pipe.transform({ refreshToken: '' }, { type: 'body', metatype: RefreshTokenDto })
      ).rejects.toThrow(BadRequestException);
    });

    it('allows empty body in RefreshTokenDto and LogoutDto for cookie-based web clients', async () => {
      const refreshVal = await pipe.transform({}, { type: 'body', metatype: RefreshTokenDto });
      const logoutVal = await pipe.transform({}, { type: 'body', metatype: LogoutDto });

      expect(refreshVal).toEqual({});
      expect(logoutVal).toEqual({});
    });

    it('rejects unknown fields on LoginDto', async () => {
      await expect(
        pipe.transform(
          { identifier: 'alice', password: 'secret', extra: 'bad' },
          { type: 'body', metatype: LoginDto }
        )
      ).rejects.toThrow(BadRequestException);
    });
  });
});
