import {
  Controller,
  Post,
  Body,
  Req,
  Res,
  Param,
  UseGuards,
  HttpCode,
  HttpStatus,
  UseInterceptors,
  UnauthorizedException,
  CallHandler,
  ExecutionContext,
  Injectable,
  NestInterceptor,
} from '@nestjs/common';
import { Response } from 'express';
import { SkipThrottle, Throttle, ThrottlerGuard } from '@nestjs/throttler';
import { FileInterceptor } from '@nestjs/platform-express';
import { diskStorage } from 'multer';
import { extname } from 'path';
import { unlink } from 'fs/promises';
import { randomUUID } from 'crypto';
import { catchError } from 'rxjs/operators';
import { AuthService } from './auth.service';
import { AuthenticatedRequest } from '../../shared/interfaces/authenticated-request.interface';
import { JwtAuthGuard } from './guards/jwt-auth.guard';
import { ResponseInterceptor } from '../../shared/interceptors/response.interceptor';
import {
  ClientPlatform,
  ForgotPasswordDto,
  LoginDto,
  LoginResponseData,
  LogoutDto,
  RefreshResponseData,
  RefreshTokenDto,
  ResetPasswordDto,
  ResetPasswordParamsDto,
  SignupDto,
  UpdatePasswordDto,
} from './dto/auth.dto';
import bcrypt from 'bcryptjs';
import { getAccessToken } from './strategies/jwt.strategy';
import { REFRESH_TOKEN_TTL_SECONDS } from './auth-session.store';

// Multer configuration for file uploads
const multerConfig = {
  storage: diskStorage({
    destination: './uploads',
    filename: (
      req: Express.Request,
      file: Express.Multer.File,
      cb: (error: Error | null, filename: string) => void
    ) => {
      cb(null, `${randomUUID()}${extname(file.originalname)}`);
    },
  }),
};

@Injectable()
class CleanupRejectedSignupUpload implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler) {
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    return next.handle().pipe(
      catchError(async error => {
        if (request.file?.path) await unlink(request.file.path).catch(() => {});
        throw error;
      })
    );
  }
}

@Controller('auth')
@UseGuards(ThrottlerGuard)
@UseInterceptors(ResponseInterceptor)
export class AuthController {
  constructor(private authService: AuthService) {}

  private getClientPlatform(req: AuthenticatedRequest): ClientPlatform {
    const raw = req.headers?.['x-client-platform'];
    const value = Array.isArray(raw) ? raw[0] : raw;
    return typeof value === 'string' && value.trim().toLowerCase() === 'native' ? 'native' : 'web';
  }

  private extractRefreshToken(req: AuthenticatedRequest, bodyToken?: string): string | undefined {
    const cookieToken = req.cookies?.refreshToken;
    if (typeof cookieToken === 'string' && cookieToken.trim().length > 0) {
      return cookieToken;
    }

    if (typeof bodyToken === 'string' && bodyToken.trim().length > 0) {
      return bodyToken;
    }

    const headerToken = req.headers?.['x-refresh-token'];
    const rawHeaderToken = Array.isArray(headerToken) ? headerToken[0] : headerToken;
    if (typeof rawHeaderToken === 'string' && rawHeaderToken.trim().length > 0) {
      return rawHeaderToken;
    }

    return undefined;
  }

  private refreshCookieOptions() {
    return {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'lax' as const,
      path: '/',
    };
  }

  private setRefreshTokenCookie(res: Response, refreshToken: string): void {
    res.cookie('refreshToken', refreshToken, {
      ...this.refreshCookieOptions(),
      maxAge: REFRESH_TOKEN_TTL_SECONDS * 1000,
    });
  }

  @Post('login')
  @Throttle({ default: { limit: 5, ttl: 60000 } })
  @HttpCode(HttpStatus.OK)
  async login(
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) res: Response,
    @Body() body: LoginDto
  ) {
    const { identifier, password } = body;

    const result = await this.authService.login(identifier, password);

    if (!result) {
      throw new UnauthorizedException('Invalid credentials');
    }

    this.setRefreshTokenCookie(res, result.refreshToken);

    const data: LoginResponseData = {
      accessToken: result.accessToken,
      userId: result.userId,
      ...(this.getClientPlatform(req) === 'native' ? { refreshToken: result.refreshToken } : {}),
    };

    return {
      success: true,
      statusCode: HttpStatus.OK,
      message: 'Login successful',
      data,
    };
  }

  @Post('signup')
  @Throttle({ default: { limit: 3, ttl: 60000 } })
  @UseInterceptors(CleanupRejectedSignupUpload, FileInterceptor('avatar', multerConfig))
  async signup(@Req() req: AuthenticatedRequest, @Body() body: SignupDto) {
    const { username, email, password, firstName, lastName, bio } = body;
    const avatarFile = req.file || null;

    const hashedPassword = await bcrypt.hash(password, 10);

    await this.authService.saveUser(
      username,
      email,
      hashedPassword,
      firstName,
      lastName,
      bio,
      avatarFile
    );

    return {
      success: true,
      statusCode: HttpStatus.CREATED,
      message: 'User registered successfully',
      data: {},
    };
  }

  @Post('logout')
  @UseGuards(JwtAuthGuard)
  @SkipThrottle()
  @HttpCode(HttpStatus.OK)
  async logout(
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) res: Response,
    @Body() body?: LogoutDto
  ) {
    const refreshToken = this.extractRefreshToken(req, body?.refreshToken);

    await this.authService.logout(req.user.userId, getAccessToken(req), refreshToken);
    res.clearCookie('refreshToken', this.refreshCookieOptions());
    return {
      success: true,
      statusCode: HttpStatus.OK,
      message: 'Logged out successfully',
      data: {},
    };
  }

  @Post('refresh')
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  @HttpCode(HttpStatus.OK)
  async refresh(
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) res: Response,
    @Body() body?: RefreshTokenDto
  ) {
    const refreshToken = this.extractRefreshToken(req, body?.refreshToken);

    if (!refreshToken) {
      throw new UnauthorizedException('Refresh token not found');
    }

    const { accessToken, refreshToken: rotatedRefreshToken } =
      await this.authService.refreshAccessToken(refreshToken);

    this.setRefreshTokenCookie(res, rotatedRefreshToken);

    const data: RefreshResponseData = {
      accessToken,
      ...(this.getClientPlatform(req) === 'native' ? { refreshToken: rotatedRefreshToken } : {}),
    };

    return {
      success: true,
      statusCode: HttpStatus.OK,
      message: 'Token refreshed successfully',
      data,
    };
  }

  @Post('forgot-password')
  @Throttle({ default: { limit: 3, ttl: 60000 } })
  @HttpCode(HttpStatus.OK)
  async forgotPassword(@Body() body: ForgotPasswordDto) {
    const { email } = body;
    const result = await this.authService.generateResetTokenAndSendEmail(email);

    return {
      success: true,
      statusCode: HttpStatus.OK,
      message: result.message,
      data: {},
    };
  }

  @Post('forgotpassword/:userId/:token')
  @Throttle({ default: { limit: 3, ttl: 60000 } })
  @HttpCode(HttpStatus.OK)
  async resetPassword(
    @Param() { userId, token }: ResetPasswordParamsDto,
    @Body() body: ResetPasswordDto
  ) {
    const { newPassword, cnfPassword } = body;
    const result = await this.authService.resetPasswordWithToken(
      userId,
      token,
      newPassword,
      cnfPassword
    );

    return {
      success: true,
      statusCode: HttpStatus.OK,
      message: result.message,
      data: {},
    };
  }

  @Post('update-password')
  @UseGuards(JwtAuthGuard)
  @Throttle({ default: { limit: 3, ttl: 60000 } })
  @HttpCode(HttpStatus.OK)
  async updatePassword(
    @Req() req: AuthenticatedRequest,
    @Res() res: Response,
    @Body() body: UpdatePasswordDto
  ) {
    const userId = req.user?.userId;
    const { oldPassword, newPassword, confirmPassword } = body;

    const result = await this.authService.updateUserPassword(
      userId,
      oldPassword,
      newPassword,
      confirmPassword
    );

    res.clearCookie('refreshToken', this.refreshCookieOptions());

    return res.status(HttpStatus.OK).json({
      success: true,
      statusCode: HttpStatus.OK,
      message: result.message,
      data: {},
    });
  }
}
