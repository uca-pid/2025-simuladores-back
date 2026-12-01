const jwt = require('jsonwebtoken');

describe('JWT refresh', () => {
  const originalSecret = process.env.JWT_SECRET;
  const originalExpiry = process.env.JWT_EXPIRES_IN;
  let refreshToken;

  beforeAll(() => {
    process.env.JWT_SECRET = 'jwt-refresh-test-secret';
    process.env.JWT_EXPIRES_IN = '1h';
    jest.isolateModules(() => {
      ({ refreshToken } = require('../src/utils/jwt.ts'));
    });
  });

  afterAll(() => {
    if (originalSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = originalSecret;
    if (originalExpiry === undefined) delete process.env.JWT_EXPIRES_IN;
    else process.env.JWT_EXPIRES_IN = originalExpiry;
  });

  it('refreshes an SEB session token without carrying over the old expiry claims', () => {
    const oldToken = jwt.sign(
      {
        userId: 7,
        email: 'student@example.test',
        nombre: 'Student',
        rol: 'student',
        sebExchangeCodeId: 'exchange-code-id',
      },
      'jwt-refresh-test-secret',
      { expiresIn: '10m', issuer: 'examline-app' }
    );
    const oldPayload = jwt.verify(oldToken, 'jwt-refresh-test-secret');

    const renewedToken = refreshToken(oldPayload);
    const renewedPayload = jwt.verify(renewedToken, 'jwt-refresh-test-secret');

    expect(renewedPayload.exp).toBeGreaterThan(oldPayload.exp);
    expect(renewedPayload.sebExchangeCodeId).toBe('exchange-code-id');
  });
});
