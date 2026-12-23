import { Transform } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsMongoId,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  ValidateBy,
  ValidateIf,
} from 'class-validator';

function trimText({ value }: { value: unknown }) {
  return typeof value === 'string' ? value.trim() : value;
}

class QuoteFieldsDto {
  @IsOptional()
  @IsString()
  @MaxLength(100)
  author?: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  category?: string;

  @ValidateIf((_body, value) => value !== undefined)
  @IsArray()
  @ArrayMaxSize(5)
  @IsString({ each: true })
  @Matches(/^#?[\p{L}\p{M}\p{N}_]{1,24}$/u, {
    each: true,
    message: 'hashtags must contain 1–24 letters, digits, or underscores with an optional #',
  })
  hashtags?: string[];
}

export class CreateQuoteDto extends QuoteFieldsDto {
  @Transform(trimText)
  @ValidateBy({
    name: 'quoteTextLength',
    validator: {
      validate: (value: unknown, { object }) => {
        const { isRequote } = object as CreateQuoteDto;
        if (isRequote === true && value === undefined) return true;
        if (typeof value !== 'string') return false;
        const length = [...value].length;
        return length <= 500 && (isRequote === true || length >= 10);
      },
      defaultMessage: ({ object }) =>
        (object as CreateQuoteDto).isRequote === true
          ? 'Requote commentary cannot exceed 500 characters'
          : 'Quote text must be between 10 and 500 characters',
    },
  })
  text?: string;

  @ValidateIf((_body, value) => value !== undefined)
  @IsBoolean()
  isRequote?: boolean;

  @ValidateIf((body: CreateQuoteDto, value) => body.isRequote === true || value != null)
  @ValidateBy({
    name: 'echoParent',
    validator: {
      validate: (_value, { object }) => (object as CreateQuoteDto).isRequote === true,
      defaultMessage: () => 'Only requotes can have a parent quote',
    },
  })
  @IsMongoId()
  parentQuoteId?: string | null;

  @ValidateIf((_body, value) => value !== undefined)
  @IsArray()
  @IsMongoId({ each: true })
  @ArrayMaxSize(20)
  @ArrayUnique()
  taggedUsers?: string[];
}

export class UpdateQuoteDto extends QuoteFieldsDto {
  @ValidateIf((_body, value) => value !== undefined)
  @Transform(trimText)
  @IsString()
  @MaxLength(500)
  text?: string;
}
