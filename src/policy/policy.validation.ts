import { MailError } from '../mail.errors.js';

export interface UpdatePolicyInput {
  maxAttempts: number;
  retryDelaysSeconds: number[];
  retryOnAmbiguous: boolean;
  bulkRateSharePercent: number;
}

function invalidRequest(fields: string[], message: string): never {
  throw new MailError('mail.INVALID_REQUEST', message, { fields });
}

export function validatePolicyInput(input: UpdatePolicyInput): void {
  if (
    !Number.isInteger(input.maxAttempts) ||
    input.maxAttempts < 1 ||
    input.maxAttempts > 20
  ) {
    invalidRequest(
      ['maxAttempts'],
      'maxAttempts doit etre un entier entre 1 et 20.',
    );
  }
  if (
    !Number.isInteger(input.bulkRateSharePercent) ||
    input.bulkRateSharePercent < 1 ||
    input.bulkRateSharePercent > 100
  ) {
    invalidRequest(
      ['bulkRateSharePercent'],
      'bulkRateSharePercent doit etre un entier entre 1 et 100.',
    );
  }
  if (
    input.retryDelaysSeconds.some(
      (seconds) => !Number.isInteger(seconds) || seconds < 0,
    )
  ) {
    invalidRequest(
      ['retryDelaysSeconds'],
      'retryDelaysSeconds doit etre une liste d-entiers positifs.',
    );
  }
  const csv = input.retryDelaysSeconds.join(',');
  if (csv.length > 100) {
    invalidRequest(
      ['retryDelaysSeconds'],
      'retryDelaysSeconds est trop long une fois converti (100 caracteres au plus).',
    );
  }
}
