module.exports = {
  testEnvironment: 'node',
  setupFiles: ['<rootDir>/test/setupEnv.cjs', '<rootDir>/test/setupEnv.js'],
  setupFilesAfterEnv: [],
  testMatch: ['**/test/**/*.test.js'],
  transform: {
    '^.+\\.(t|j)sx?$': 'babel-jest',
  },
  moduleFileExtensions: ['js', 'ts', 'json', 'node'],
  verbose: true
};
