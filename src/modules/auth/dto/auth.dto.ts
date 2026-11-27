import { IsNotEmpty, IsOptional, IsString } from 'class-validator';

export type ClientPlatform = 'native' | 'web';

export class LoginDto {
  @IsString()
  @IsNotEmpty()
  identifier: string;

  @IsString()
  @IsNotEmpty()
  password: string;
}

export class RefreshTokenDto {
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  refreshToken?: string;
}

export class LogoutDto {
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  refreshToken?: string;
}

export interface LoginResponseData {
  accessToken: string;
  userId: unknown;
  refreshToken?: string;
}

export interface RefreshResponseData {
  accessToken: string;
  refreshToken?: string;
}
