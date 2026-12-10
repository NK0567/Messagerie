const UNIQUE_VIOLATION_NUMBERS = new Set([2601, 2627]);

interface SqlServerError {
  number: number;
}

function hasSqlServerErrorNumber(error: unknown): error is SqlServerError {
  return (
    typeof error === 'object' &&
    error !== null &&
    'number' in error &&
    typeof error.number === 'number'
  );
}

export function isUniqueViolation(error: unknown): boolean {
  return (
    hasSqlServerErrorNumber(error) && UNIQUE_VIOLATION_NUMBERS.has(error.number)
  );
}
