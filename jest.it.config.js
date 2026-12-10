module.exports = {
  rootDir: '.',
  testRegex: '.*\\.it-spec\\.ts$',
  transform: {
    '^.+\\.ts$': 'ts-jest',
  },
  moduleNameMapper: {
    '^(\\.{1,2}/.*)\\.js$': '$1',
  },
  testEnvironment: 'node',
  globalSetup: '<rootDir>/test/it-global-setup.ts',
  testTimeout: 60000,
};
