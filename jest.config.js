module.exports = {
  rootDir: 'src',
  testRegex: '.*\\.spec\\.ts$',
  transform: {
    '^.+\\.ts$': 'ts-jest',
  },
  moduleNameMapper: {
    '^(\\.{1,2}/.*)\\.js$': '$1',
  },
  testEnvironment: 'node',
  coveragePathIgnorePatterns: ['index.ts$', '\\.types\\.ts$'],
  coverageThreshold: {
    global: {
      lines: 80,
      branches: 70,
    },
  },
};
