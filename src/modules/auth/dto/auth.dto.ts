import {
  IsAlphanumeric,
  IsEmail,
  IsJWT,
  IsMongoId,
  IsNotEmpty,
  IsOptional,
  IsString,
  Length,
  MaxLength,
  ValidateBy,
} from 'class-validator';

export type ClientPlatform = 'native' | 'web';

function IsNewPassword() {
  return ValidateBy({
    name: 'isNewPassword',
    validator: {
      validate: value =>
        typeof value === 'string' &&
        [...value].length >= 8 &&
        Buffer.byteLength(value, 'utf8') <= 72,
      defaultMessage: ({ property }) =>
        `${property} must have at least 8 characters and at most 72 UTF-8 bytes`,
    },
  });
}

export class LoginDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(254)
  identifier: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(1024)
  password: string;
}

export class SignupDto {
  @IsAlphanumeric()
  @Length(3, 20)
  username: string;

  @IsEmail()
  email: string;

  @IsNewPassword()
  password: string;

  @IsOptional()
  @IsString()
  @MaxLength(50)
  firstName?: string;

  @IsOptional()
  @IsString()
  @MaxLength(50)
  lastName?: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  bio?: string;
}

export class ForgotPasswordDto {
  @IsEmail()
  email: string;
}

export class ResetPasswordParamsDto {
  @IsMongoId()
  userId: string;

  @IsJWT()
  token: string;
}

export class ResetPasswordDto {
  @IsNewPassword()
  newPassword: string;

  @IsNewPassword()
  cnfPassword: string;
}

export class UpdatePasswordDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(1024)
  oldPassword: string;

  @IsNewPassword()
  newPassword: string;

  @IsNewPassword()
  confirmPassword: string;
}

export class RefreshTokenDto {
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(4096)
  refreshToken?: string;
}

export class LogoutDto {
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(4096)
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
