import { Transform } from 'class-transformer';
import { IsIn, IsNotEmpty, IsOptional, IsString, MaxLength } from 'class-validator';
import { UserPageDto } from '../../shared/validation/cursor-page.dto';
export class NotificationsPageDto extends UserPageDto {
  @IsOptional()
  @IsIn(['true', 'false'])
  unreadOnly?: string;
}

export class RegisterPushTokenDto {
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @IsNotEmpty()
  @MaxLength(512)
  token!: string;

  @IsIn(['android', 'ios'])
  platform!: 'android' | 'ios';
}

export class RemovePushTokenDto {
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @IsNotEmpty()
  @MaxLength(512)
  token!: string;
}
