import { IsIn, IsMongoId, IsNotEmpty, IsString, MaxLength, ValidateIf } from 'class-validator';

export class ReportDto {
  @ValidateIf((body, value) => body.username === undefined || value !== undefined)
  @IsIn(['user', 'quote'])
  targetType?: 'user' | 'quote';

  @ValidateIf((body, value) => body.username === undefined || value !== undefined)
  @IsMongoId()
  targetId?: string;

  @ValidateIf((body, value) => body.username === undefined || value !== undefined)
  @IsString()
  @IsNotEmpty()
  @MaxLength(500)
  reason?: string;

  @ValidateIf((_body, value) => value !== undefined)
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  username?: string;

  @ValidateIf((_body, value) => value !== undefined)
  @IsString()
  @MaxLength(2000)
  details?: string;
}
