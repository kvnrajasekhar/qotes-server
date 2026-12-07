import { Transform } from 'class-transformer';
import { IsMongoId, IsOptional, IsString, MaxLength, MinLength } from 'class-validator';

export class CommentTextDto {
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MinLength(1)
  @MaxLength(2000)
  text: string;
}

export class CreateCommentDto extends CommentTextDto {
  @IsOptional()
  @IsMongoId()
  parentCommentId?: string;
}
