import { Transform } from 'class-transformer';
import { IsIn, IsNotEmpty, IsOptional, IsString, MaxLength } from 'class-validator';
import type { PreferenceReason, PreferenceType } from '../../models/userContentPreference.model';

export class NotInterestedDto {
  @Transform(({ value }) => {
    if (typeof value !== 'string') return value;
    const type = value.toUpperCase();
    return type === 'USER' ? 'AUTHOR' : type;
  })
  @IsIn(['QUOTE', 'AUTHOR', 'TAG'])
  type: PreferenceType;

  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @IsNotEmpty()
  @MaxLength(128)
  targetId: string;

  @IsOptional()
  @IsIn(['NOT_INTERESTED', 'SEEN_TOO_MUCH', 'SENSITIVE_TOPIC', 'OFFENSIVE', 'NOT_INSPIRATIONAL'])
  reason?: PreferenceReason;
}
