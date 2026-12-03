import { BadRequestException, ValidationError, ValidationPipe } from '@nestjs/common';

function formatErrors(
  errors: ValidationError[],
  parent = ''
): { field: string; message: string }[] {
  return errors.flatMap(error => {
    const field = parent ? `${parent}.${error.property}` : error.property || 'body';
    return [
      ...Object.values(error.constraints ?? {}).map(message => ({ field, message })),
      ...formatErrors(error.children ?? [], field),
    ];
  });
}

export function createApiValidationPipe() {
  return new ValidationPipe({
    whitelist: true,
    forbidNonWhitelisted: true,
    transform: true,
    validationError: { target: false, value: false },
    exceptionFactory: errors =>
      new BadRequestException({ message: 'Validation failed', errors: formatErrors(errors) }),
  });
}
