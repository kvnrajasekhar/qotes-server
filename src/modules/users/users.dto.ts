import {
  ArrayMaxSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsEmail,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  ValidateIf,
} from 'class-validator';

import { Transform } from 'class-transformer';
import { asInteger } from '../../shared/validation/cursor-page.dto';

export class ProfileUpdateDto {
  @ValidateIf((_object, value) => value !== undefined)
  @IsString()
  @MaxLength(50)
  firstName?: string;

  @ValidateIf((_object, value) => value !== undefined)
  @IsString()
  @MaxLength(50)
  lastName?: string;

  @ValidateIf((_object, value) => value !== undefined)
  @IsEmail()
  email?: string;

  @ValidateIf((_object, value) => value !== undefined)
  @IsString()
  @MaxLength(200)
  bio?: string;
}

export class PreferencesUpdateDto {
  @ValidateIf((_object, value) => value !== undefined)
  @IsArray()
  @IsString({ each: true })
  @ArrayMaxSize(50)
  @ArrayUnique()
  @MaxLength(100, { each: true })
  categories?: string[];

  @ValidateIf((_object, value) => value !== undefined)
  @IsArray()
  @IsString({ each: true })
  @ArrayMaxSize(100)
  @ArrayUnique()
  @MaxLength(128, { each: true })
  hashtags?: string[];

  @ValidateIf((_object, value) => value !== undefined)
  @IsArray()
  @IsString({ each: true })
  @ArrayMaxSize(100)
  @ArrayUnique()
  @MaxLength(128, { each: true })
  authors?: string[];
}

export class FollowStateDto {
  @IsBoolean()
  followed: boolean;
}
export class SuggestedUsersDto {
  @IsOptional()
  @Transform(asInteger)
  @IsInt()
  @Min(1)
  @Max(50)
  limit: number = 8;
}
