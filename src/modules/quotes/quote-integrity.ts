import { BadRequestException, ConflictException } from '@nestjs/common';

export function normalizeQuote(text: string) {
  return text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ')
    .trim();
}

export function screenQuoteText(text: string) {
  const normalized = normalizeQuote(text);
  const padded = ` ${normalized} `;
  const blocked = (process.env.QUOTE_BLOCKED_TERMS ?? '')
    .split(',')
    .map(normalizeQuote)
    .filter(Boolean);
  if (blocked.some(term => padded.includes(` ${term} `))) {
    const message = 'Quote text contains a blocked word or phrase';
    throw new BadRequestException({ message, errors: [{ field: 'text', message }] });
  }
}

function trigrams(text: string) {
  const letters = [...text];
  return new Set(
    letters.slice(2).map((letter, index) => letters[index] + letters[index + 1] + letter)
  );
}

export function rejectNearDuplicate(text: string, existingTexts: string[]) {
  const normalized = normalizeQuote(text);
  if (!normalized) return;

  const grams = trigrams(normalized);
  const duplicate = existingTexts.some(existing => {
    const previous = normalizeQuote(existing);
    if (normalized === previous) return true;
    const previousGrams = trigrams(previous);
    const common = [...grams].filter(gram => previousGrams.has(gram)).length;
    const union = grams.size + previousGrams.size - common;
    return union > 0 && common / union >= 0.85;
  });
  if (duplicate)
    throw new ConflictException('This quote is too similar to one you recently posted');
}
