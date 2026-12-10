import { isUniqueViolation } from './sql-errors.js';

describe('isUniqueViolation', () => {
  it.each([2601, 2627])('reconnait le numero %i comme un doublon', (number) => {
    expect(isUniqueViolation({ number })).toBe(true);
  });

  it.each([2, 547, 1205])('ignore le numero %i', (number) => {
    expect(isUniqueViolation({ number })).toBe(false);
  });

  it('ignore une erreur sans numero', () => {
    expect(isUniqueViolation(new Error('sans numero'))).toBe(false);
  });

  it("ignore une valeur qui n'est pas une erreur", () => {
    expect(isUniqueViolation('texte')).toBe(false);
    expect(isUniqueViolation(null)).toBe(false);
  });
});
