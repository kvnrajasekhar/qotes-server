import { Injectable, UnauthorizedException } from '@nestjs/common';
import { PassportStrategy } from '@nestjs/passport';
import { ExtractJwt, Strategy } from 'passport-jwt';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import type { Request } from 'express';
import jwt from 'jsonwebtoken';
import type { IUser } from '../../../models/user.model';
import { AuthSessionStore } from '../auth-session.store';

export const getAccessToken = ExtractJwt.fromAuthHeaderAsBearerToken();

@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy) {
  constructor(
    private readonly configService: ConfigService,
    @InjectModel('User') private readonly userModel: Model<IUser>,
    private readonly sessions: AuthSessionStore
  ) {
    super({
      jwtFromRequest: getAccessToken,
      ignoreExpiration: false,
      secretOrKeyProvider: (_req, _token, done) => {
        const secret = configService.get<string>('JWT_SECRET');
        if (!secret) return done(new Error('JWT_SECRET is required'));
        done(null, secret);
      },
      passReqToCallback: true,
      algorithms: ['HS256'],
    });
  }

  async validate(request: Request, payload: jwt.JwtPayload) {
    return this.validateAccount(payload, getAccessToken(request));
  }

  async authenticateSocket(accessToken: string) {
    const secret = this.configService.get<string>('JWT_SECRET');
    const payload = jwt.verify(accessToken, secret, { algorithms: ['HS256'] });
    if (typeof payload === 'string') throw new UnauthorizedException('Invalid access token');
    return this.validateAccount(payload, accessToken);
  }

  private async validateAccount(payload: jwt.JwtPayload, accessToken: string) {
    const { userId, sid, exp, cv } = payload;
    if (
      typeof userId !== 'string' ||
      !/^[a-f0-9]{24}$/i.test(userId) ||
      typeof exp !== 'number' ||
      typeof sid !== 'string' ||
      !sid ||
      !Number.isSafeInteger(cv) ||
      cv < 0
    ) {
      throw new UnauthorizedException('Invalid access token');
    }
    if (!(await this.sessions.isAccessActive(userId, sid, accessToken))) {
      throw new UnauthorizedException('Access token has been revoked');
    }
    const user = await this.userModel
      .findById(userId)
      .select('username email isBanned +credentialVersion')
      .lean();

    if (!user) {
      throw new UnauthorizedException('User not found');
    }

    if (user.isBanned) {
      throw new UnauthorizedException('User account is suspended');
    }
    if (cv !== (user.credentialVersion ?? 0)) {
      throw new UnauthorizedException('Access token has been revoked');
    }

    return {
      userId: user._id.toString(),
      id: user._id.toString(),
      _id: user._id.toString(),
      username: user.username,
      email: user.email,
    };
  }
}
