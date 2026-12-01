// test/refreshToken.test.js
//
// Test de regresión para el bug "POST /users/refresh-token siempre devuelve 500".
// Causa: el endpoint volvía a firmar req.user (el payload ya decodificado del
// JWT, con exp/iat/iss) y jsonwebtoken rechaza firmar un payload que ya trae
// "exp" junto con la opción expiresIn.
//
// A diferencia de test/User.test.js, acá NO se mockean '../src/utils/jwt' ni
// '../src/middleware/auth': se ejercita la firma y verificación real de JWT
// (jsonwebtoken), que es justo lo que el mock del otro archivo tapaba y por
// lo que ese test no detectó el bug. Solo se mockea Prisma.

process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret-para-jwt-tests';
process.env.JWT_EXPIRES_IN = process.env.JWT_EXPIRES_IN || '2h';

const request = require('supertest');
const express = require('express');
const cors = require('cors');

const { generateToken } = require('../src/utils/jwt');
const UserRoute = require('../src/routes/user.route').default;

const usuarioDeBase = { id: 1, nombre: 'Juan', email: 'juan@b.com', rol: 'student' };

const prismaMock = {
  user: {
    findUnique: jest.fn().mockResolvedValue(usuarioDeBase),
  },
};

const app = express();
app.use(cors());
app.use(express.json());
app.use('/users', UserRoute(prismaMock));

const decodeJwtPayload = (token) =>
  JSON.parse(Buffer.from(token.split('.')[1], 'base64').toString());

describe('POST /users/refresh-token (sin mockear jsonwebtoken)', () => {
  it('con un token válido responde 200 con un token nuevo cuyo exp es posterior', async () => {
    const nowSpy = jest.spyOn(Date, 'now');

    // Generar el token "original" en un instante fijo.
    nowSpy.mockReturnValue(1_700_000_000_000);
    const originalToken = generateToken({
      userId: usuarioDeBase.id,
      email: usuarioDeBase.email,
      nombre: usuarioDeBase.nombre,
      rol: usuarioDeBase.rol,
    });
    const originalExp = decodeJwtPayload(originalToken).exp;

    // Pedir la renovación un minuto después.
    nowSpy.mockReturnValue(1_700_000_000_000 + 60_000);

    const res = await request(app)
      .post('/users/refresh-token')
      .set('Authorization', `Bearer ${originalToken}`);

    nowSpy.mockRestore();

    expect(res.statusCode).toBe(200);
    expect(typeof res.body.token).toBe('string');

    const nuevoPayload = decodeJwtPayload(res.body.token);
    expect(nuevoPayload.exp).toBeGreaterThan(originalExp);
    expect(nuevoPayload.userId).toBe(usuarioDeBase.id);
    expect(nuevoPayload.email).toBe(usuarioDeBase.email);
    expect(nuevoPayload.rol).toBe(usuarioDeBase.rol);
  });

  it('conserva el vínculo con la sesión SEB (sebExchangeCodeId) al renovar', async () => {
    const originalToken = generateToken({
      userId: usuarioDeBase.id,
      email: usuarioDeBase.email,
      nombre: usuarioDeBase.nombre,
      rol: usuarioDeBase.rol,
      sebExchangeCodeId: 'codigo-seb-123',
    });

    const res = await request(app)
      .post('/users/refresh-token')
      .set('Authorization', `Bearer ${originalToken}`);

    expect(res.statusCode).toBe(200);
    expect(decodeJwtPayload(res.body.token).sebExchangeCodeId).toBe('codigo-seb-123');
  });

  it('sin sesión SEB el token nuevo no trae sebExchangeCodeId', async () => {
    const originalToken = generateToken({
      userId: usuarioDeBase.id,
      email: usuarioDeBase.email,
      nombre: usuarioDeBase.nombre,
      rol: usuarioDeBase.rol,
    });

    const res = await request(app)
      .post('/users/refresh-token')
      .set('Authorization', `Bearer ${originalToken}`);

    expect(res.statusCode).toBe(200);
    expect(decodeJwtPayload(res.body.token)).not.toHaveProperty('sebExchangeCodeId');
  });

  it('responde 401 sin token', async () => {
    const res = await request(app).post('/users/refresh-token');
    expect(res.statusCode).toBe(401);
  });
});
