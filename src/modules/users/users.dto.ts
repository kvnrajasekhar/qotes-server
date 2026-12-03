import { IsArray, IsEmail, IsString, MaxLength, ValidateIf } from 'class-validator';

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
  categories?: string[];

  @ValidateIf((_object, value) => value !== undefined)
  @IsArray()
  @IsString({ each: true })
  hashtags?: string[];

  @ValidateIf((_object, value) => value !== undefined)
  @IsArray()
  @IsString({ each: true })
  authors?: string[];
}
