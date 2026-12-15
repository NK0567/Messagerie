module.exports = {
  rootDir: '.',
  testRegex: '.*\\.demo-spec\\.ts$',
  transform: {
    '^.+\\.ts$': 'ts-jest',
  },
  moduleNameMapper: {
    '^(\\.{1,2}/.*)\\.js$': '$1',
  },
  testEnvironment: 'node',
  globalSetup: '<rootDir>/scripts/demo-global-setup.ts',
  testTimeout: 60000,
};
