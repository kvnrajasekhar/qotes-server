import { Transform } from 'class-transformer';
import { IsInt, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';

export function asInteger({ value }: { value: unknown }) {
  return typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value;
}

export class CursorDto {
  @IsOptional()
  @IsString()
  @MaxLength(512)
  cursor?: string;
}

export class CursorPageDto extends CursorDto {
  @IsOptional()
  @Transform(asInteger)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;
}

export class FeedPageDto extends CursorDto {
  @IsOptional()
  @Transform(asInteger)
  @IsInt()
  @Min(1)
  @Max(50)
  limit?: number;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  category?: string;
}

export class UserPageDto extends CursorDto {
  @IsOptional()
  @Transform(asInteger)
  @IsInt()
  @Min(1)
  @Max(50)
  limit?: number;
}
