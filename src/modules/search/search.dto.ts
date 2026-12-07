import { Transform } from 'class-transformer';
import { IsIn, IsString, MaxLength, MinLength } from 'class-validator';
import { CursorPageDto } from '../../shared/validation/cursor-page.dto';

export class SearchDto extends CursorPageDto {
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  q: string;

  @IsIn(['quotes', 'users', 'hashtags'])
  type: 'quotes' | 'users' | 'hashtags' = 'quotes';
}
