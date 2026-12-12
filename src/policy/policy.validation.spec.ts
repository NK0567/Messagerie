import { MailError } from '../mail.errors.js';
import {
  validatePolicyInput,
  type UpdatePolicyInput,
} from './policy.validation.js';

function buildInput(
  overrides: Partial<UpdatePolicyInput> = {},
): UpdatePolicyInput {
  return {
    maxAttempts: 5,
    retryDelaysSeconds: [60, 300, 900, 3600],
    retryOnAmbiguous: true,
    bulkRateSharePercent: 80,
    ...overrides,
  };
}

describe('validatePolicyInput', () => {
  it('accepte des valeurs valides', () => {
    expect(() => validatePolicyInput(buildInput())).not.toThrow();
  });

  it('accepte une liste de delais vide', () => {
    expect(() =>
      validatePolicyInput(buildInput({ retryDelaysSeconds: [] })),
    ).not.toThrow();
  });

  it.each([0, 21, 1.5, -1])(
    'refuse maxAttempts hors bornes (%s)',
    (maxAttempts) => {
      expect(() => validatePolicyInput(buildInput({ maxAttempts }))).toThrow(
        MailError,
      );
    },
  );

  it.each([0, 101, 1.5, -1])(
    'refuse bulkRateSharePercent hors bornes (%s)',
    (bulkRateSharePercent) => {
      expect(() =>
        validatePolicyInput(buildInput({ bulkRateSharePercent })),
      ).toThrow(MailError);
    },
  );

  it('refuse un delai negatif', () => {
    expect(() =>
      validatePolicyInput(buildInput({ retryDelaysSeconds: [60, -5] })),
    ).toThrow(MailError);
  });

  it('refuse un delai non entier', () => {
    expect(() =>
      validatePolicyInput(buildInput({ retryDelaysSeconds: [60.5] })),
    ).toThrow(MailError);
  });

  it('refuse une liste de delais trop longue une fois convertie', () => {
    const retryDelaysSeconds = Array.from({ length: 20 }, (_, i) => 100000 + i);
    expect(() =>
      validatePolicyInput(buildInput({ retryDelaysSeconds })),
    ).toThrow(MailError);
  });

  it('precise les champs en cause dans details.fields', () => {
    try {
      validatePolicyInput(buildInput({ maxAttempts: 0 }));
      throw new Error('devait lever une MailError');
    } catch (error) {
      expect(error).toBeInstanceOf(MailError);
      expect((error as MailError).code).toBe('mail.INVALID_REQUEST');
      expect((error as MailError).details?.fields).toEqual(['maxAttempts']);
    }
  });
});
