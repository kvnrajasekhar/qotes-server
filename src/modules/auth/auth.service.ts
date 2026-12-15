import { unknownAvatarCommit, validateAvatar } from '../../infrastructure/media/avatar-upload';
import {
  Injectable,
  UnauthorizedException,
  NotFoundException,
  BadRequestException,
  ConflictException,
  InternalServerErrorException,
  HttpException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import { promises as fs } from 'fs';
import { randomUUID } from 'crypto';
import jwt, { JwtPayload } from 'jsonwebtoken';
import bcrypt from 'bcryptjs';
import type { Producer } from 'kafkajs';

import { IUser } from '../../models/user.model';
import { IToken } from '../../models/token.model';
import { enqueueNotificationJob } from '../../shared/queues/quoteNotifications.queue';
import { passwordRecoveryOrigin } from '../../infrastructure/mailer/password-recovery';
import { CloudinaryService } from '../../infrastructure/media/cloudinary.service';
import { Inject } from '@nestjs/common';
import { AuthSessionStore, REFRESH_TOKEN_TTL_SECONDS } from './auth-session.store';

@Injectable()
export class AuthService {
  constructor(
    @InjectModel('User') private userModel: Model<IUser>,
    @InjectModel('Token') private tokenModel: Model<IToken>,
    private jwtService: JwtService,
    private configService: ConfigService,
    @Inject('CLOUDINARY_SERVICE') private cloudinaryService: CloudinaryService,
    @Inject('KAFKA_PRODUCER') private kafkaProducer: Producer,
    private readonly sessions: AuthSessionStore
  ) {}

  async findUserByUsernameOrEmail(identifier: string) {
    return await this.userModel
      .findOne({
        $or: [{ username: identifier }, { email: identifier }],
      })
      .select('+password +credentialVersion');
  }

  async login(identifier: string, password: string) {
    const user = await this.findUserByUsernameOrEmail(identifier);
    if (!user || user.isBanned) return null;

    const isValidPassword = await bcrypt.compare(password, user.password);
    if (!isValidPassword) return null;

    const userId = user._id.toString();
    const sessionId = randomUUID();
    const cv = user.credentialVersion ?? 0;
    const accessToken = this.jwtService.sign({
      userId,
      username: user.username,
      sid: sessionId,
      cv,
    });
    const refreshToken = this.signRefreshToken(userId, sessionId, cv);
    await this.sessions.start(userId, sessionId, refreshToken);
    if (
      !(await this.userModel.exists({
        _id: userId,
        password: user.password,
        isBanned: { $ne: true },
      }))
    ) {
      await this.sessions.end(userId, sessionId);
      return null;
    }

    try {
      await this.kafkaProducer?.send({
        topic: 'auth-events',
        messages: [
          {
            key: user._id.toString(),
            value: JSON.stringify({ userId: user._id, action: 'login_warmup' }),
          },
        ],
      });
    } catch (kafkaErr: unknown) {
      console.error('Cache warm-up trigger failed:', kafkaErr);
    }

    return {
      accessToken,
      refreshToken,
      userId: user._id,
    };
  }

  async saveUser(
    username: string,
    email: string,
    hashedPassword: string,
    firstName: string,
    lastName: string,
    bio: string,
    avatarFile?: Express.Multer.File | null
  ) {
    let avatarUrl: string | null = null;
    const filePath = avatarFile?.path || null;

    try {
      const existing = await this.userModel
        .findOne({ $or: [{ username }, { email }] })
        .select('username email')
        .lean();
      if (existing) {
        throw new ConflictException(
          existing.username === username ? 'Username already exists' : 'Email already exists'
        );
      }

      // 1. ONLY upload if a physical file path or buffer actually exists
      if (avatarFile && filePath) {
        await validateAvatar(avatarFile);
        avatarUrl = await this.cloudinaryService.uploadImage(filePath);
      }

      // 2. Initialize document with all required schema stats & defaults
      const newUser = new this.userModel({
        username,
        email,
        password: hashedPassword,
        firstName: firstName || '',
        lastName: lastName || '',
        bio: bio || '',
        avatarUrl: avatarUrl || '',
        stats: {
          followerCount: 0,
          followingCount: 0,
          quoteCount: 0,
        },
        isBanned: false,
      });

      const savedUser = await this.userModel.db.transaction(session => newUser.save({ session }));

      // 3. Clean up temporary uploaded file if it was saved to disk
      if (filePath) {
        await fs.unlink(filePath).catch(err => {
          console.warn('Non-fatal: temp file deletion skipped:', err.message);
        });
      }

      return savedUser;
    } catch (error: unknown) {
      // Clean up file if error occurs
      if (filePath) {
        await fs.unlink(filePath).catch(() => {});
      }

      if (avatarUrl && !unknownAvatarCommit(error)) {
        const publicId = this.cloudinaryService.getPublicIdFromUrl(avatarUrl);
        if (publicId) await this.cloudinaryService.deleteImage(publicId).catch(() => {});
      }
      if (error instanceof HttpException) throw error;
      const duplicate = error as { code?: number; keyPattern?: Record<string, number> };
      if (duplicate?.code === 11000) {
        if (duplicate.keyPattern?.username) throw new ConflictException('Username already exists');
        if (duplicate.keyPattern?.email) throw new ConflictException('Email already exists');
        throw new ConflictException('Username or email already exists');
      }
      console.error(
        'CRITICAL ERROR inside saveUser:',
        error instanceof Error ? error.message : error
      );
      throw new InternalServerErrorException('Failed to create user account');
    }
  }

  async savePasswordResetToken(userId: string, token: string, expiresAt: Date) {
    const resetToken = new this.tokenModel({
      userId,
      passwordResetToken: token,
      expiresAt,
    });
    return await resetToken.save();
  }

  async logout(userId: string, accessToken: string, _refreshToken?: string) {
    const claims = jwt.decode(accessToken);
    if (!claims || typeof claims === 'string' || typeof claims.sid !== 'string' || !claims.sid) {
      throw new UnauthorizedException('Invalid access token');
    }
    await this.sessions.end(userId, claims.sid);
  }

  async findUserById(userId: string) {
    return await this.userModel.findById(userId).select('+password +credentialVersion');
  }

  async refreshAccessToken(refreshToken: string) {
    let decoded: string | JwtPayload;
    try {
      decoded = this.verifyRefreshToken(refreshToken);
    } catch {
      throw new UnauthorizedException('Expired or invalid refresh token');
    }

    const userId =
      typeof decoded === 'object' && decoded && 'userId' in decoded ? decoded.userId : undefined;
    if (typeof userId !== 'string' || !/^[a-f0-9]{24}$/i.test(userId)) {
      throw new UnauthorizedException('Invalid refresh token payload');
    }

    if (
      typeof decoded !== 'object' ||
      typeof decoded.sid !== 'string' ||
      !decoded.sid ||
      !Number.isSafeInteger(decoded.cv) ||
      decoded.cv < 0
    ) {
      throw new UnauthorizedException('Please log in again');
    }

    const user = await this.findUserById(userId);
    if (!user) {
      throw new UnauthorizedException('User not found');
    }

    if (user.isBanned) {
      throw new UnauthorizedException('User account is suspended');
    }

    const cv = user.credentialVersion ?? 0;
    if (decoded.cv !== cv) throw new UnauthorizedException('Refresh token has been revoked');
    const sessionId = decoded.sid;
    const newAccessToken = this.jwtService.sign({
      userId,
      username: user.username,
      sid: sessionId,
      cv,
    });
    const newRefreshToken = this.signRefreshToken(userId, sessionId, cv);
    const rotated = await this.sessions.rotate(userId, sessionId, refreshToken, newRefreshToken);
    if (!rotated) throw new UnauthorizedException('Invalid refresh token state');

    return { accessToken: newAccessToken, refreshToken: newRefreshToken };
  }

  private signRefreshToken(userId: string, sessionId: string, cv: number): string {
    const refreshSecret = this.configService.get<string>('REFRESH_SECRET');
    return jwt.sign({ userId, sid: sessionId, cv, jti: randomUUID() }, refreshSecret, {
      expiresIn: REFRESH_TOKEN_TTL_SECONDS,
    });
  }

  private verifyRefreshToken(token: string) {
    return jwt.verify(token, this.configService.get<string>('REFRESH_SECRET'), {
      algorithms: ['HS256'],
    });
  }

  async generateResetTokenAndSendEmail(email: string) {
    passwordRecoveryOrigin(); // Validate the same hosting contract for every email.
    try {
      const job = await enqueueNotificationJob({ type: 'password-recovery', email });
      if (!job) throw new Error('Recovery job was not persisted');
    } catch {
      throw new ServiceUnavailableException(
        'Password recovery is temporarily unavailable. Please try again.'
      );
    }
    return {
      success: true,
      message: 'If an account exists, a password reset link will be sent.',
    };
  }

  async resetPasswordWithToken(
    userId: string,
    token: string,
    newPassword: string,
    cnfPassword: string
  ) {
    if (newPassword !== cnfPassword) {
      throw new BadRequestException("Passwords didn't match");
    }

    const validUser = await this.userModel
      .findOne({ _id: userId })
      .select('+password +credentialVersion');

    if (!validUser) {
      throw new NotFoundException('Invalid reset link. User not found.');
    }

    const JWT_SECRET = this.configService.get('JWT_SECRET');
    const secret = JWT_SECRET + validUser.password;
    let payload: string | JwtPayload;
    try {
      payload = jwt.verify(token, secret);
    } catch {
      throw new BadRequestException('Password reset link is invalid or has expired');
    }

    const hashPassword = await bcrypt.hash(newPassword, 10);

    if (
      typeof payload !== 'object' ||
      payload === null ||
      !('id' in payload) ||
      !('email' in payload) ||
      payload.id !== userId
    ) {
      throw new BadRequestException('Password reset token payload is invalid');
    }

    const user = await this.userModel.findOneAndUpdate(
      { _id: userId, email: payload.email, password: validUser.password },
      { $set: { password: hashPassword }, $inc: { credentialVersion: 1 } },
      { new: true }
    );

    if (!user) {
      throw new NotFoundException('User not found during update');
    }

    return { success: true, message: 'Password updated successfully' };
  }

  async updateUserPassword(
    userId: string,
    oldPassword: string,
    newPassword: string,
    confirmPassword: string
  ) {
    const user = await this.userModel.findById(userId).select('+password +credentialVersion');

    if (!user) {
      throw new NotFoundException('User account not found.');
    }

    const isMatch = await bcrypt.compare(oldPassword, user.password);

    if (!isMatch) {
      throw new BadRequestException('Current password incorrect.');
    }
    if (newPassword !== confirmPassword) {
      throw new BadRequestException('New passwords do not match.');
    }
    const hashedNewPassword = await bcrypt.hash(newPassword, 10);

    const changed = await this.userModel.updateOne(
      { _id: userId, password: user.password },
      { $set: { password: hashedNewPassword }, $inc: { credentialVersion: 1 } }
    );
    if (!changed.matchedCount) throw new ConflictException('Password changed. Please try again.');

    return {
      success: true,
      message: 'Password updated successfully. Please log in again.',
    };
  }
}
