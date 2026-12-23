// test/user.test.js
const request = require('supertest');
const express = require('express');
const cors = require('cors');
const bcrypt = require('bcryptjs');
const { createHash } = require('crypto');

// Mock JWT utils
jest.mock('../src/utils/jwt', () => ({
  generateToken: jest.fn(() => 'mockedToken'),
  refreshToken: jest.fn(() => 'refreshedToken'),
}));

// Mock auth middleware
jest.mock('../src/middleware/auth', () => ({
  authenticateToken: (req, res, next) => {
    req.user = { userId: 1, rol: 'professor', nombre: 'Test', email: 'test@test.com' };
    next();
  },
  requireRole: () => (req, res, next) => next(),
}));

// Sin rate limit en los tests (se prueban muchos registros seguidos desde la misma IP)
jest.mock('../src/middleware/rateLimit', () => ({
  loginRateLimit: (req, res, next) => next(),
  signupRateLimit: (req, res, next) => next(),
  forgotPasswordRateLimit: (req, res, next) => next(),
}));

// Import la ruta después de mocks
const UserRoute = require('../src/routes/user.route').default;

// Mock PrismaClient
const prismaMock = {
  user: {
    findFirst: jest.fn(),
    findMany: jest.fn(),
    findUnique: jest.fn(),
    create: jest.fn(),
    update: jest.fn(),
    delete: jest.fn(),
  },
  exam: {
    updateMany: jest.fn(),
  },
  examFile: {
    deleteMany: jest.fn(),
  },
  examAttempt: {
    count: jest.fn().mockResolvedValue(0),
    deleteMany: jest.fn(),
  },
  examHistory: {
    deleteMany: jest.fn(),
  },
  examWindow: {
    findMany: jest.fn(),
    deleteMany: jest.fn(),
  },
  examPart: {
    deleteMany: jest.fn(),
  },
  inscription: {
    deleteMany: jest.fn(),
  },
  pregunta: {
    deleteMany: jest.fn(),
  },
  exam: {
    deleteMany: jest.fn(),
  },
  questionBank: {
    deleteMany: jest.fn(),
  },
  $transaction: jest.fn(callback => callback(prismaMock)),
};

const app = express();
app.use(cors());
app.use(express.json());
app.use('/users', UserRoute(prismaMock));

describe('UserRoute tests', () => {
  beforeEach(() => jest.clearAllMocks());

  // ================= GET /users/:id =================
  it('GET /users/:id should return user if exists', async () => {
    prismaMock.user.findFirst.mockResolvedValue({ id: 1, nombre: 'Juan', email: 'juan@b.com', rol: 'student' });
    const res = await request(app).get('/users/1');
    expect(res.statusCode).toBe(200);
    expect(res.body).toHaveProperty('nombre', 'Juan');
  });

  it('GET /users/:id should return 404 if user not found', async () => {
    prismaMock.user.findFirst.mockResolvedValue(null);
    const res = await request(app).get('/users/999');
    expect(res.statusCode).toBe(404);
  });

  // ================= POST /signup =================
  it('POST /users/signup should create a new user', async () => {
    prismaMock.user.findFirst.mockResolvedValue(null);
    prismaMock.user.create.mockResolvedValue({ id: 2, nombre: 'Juan', email: 'juan@b.com', rol: 'student' });

    const res = await request(app).post('/users/signup').send({ nombre: 'Juan', email: 'juan@b.com', password: 'ClaveSegura1!' });
    expect(res.statusCode).toBe(202);
    expect(res.body).toHaveProperty('message');
    expect(prismaMock.user.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ email: 'juan@b.com', rol: 'student' }),
    }));
  });

  it('POST /users/signup ignora rol del body y siempre crea alumnos (ticket #47)', async () => {
    prismaMock.user.findFirst.mockResolvedValue(null);
    prismaMock.user.create.mockResolvedValue({ id: 3, nombre: 'X', email: 'x@b.com', rol: 'student' });

    for (const rol of ['professor', 'system', 'admin']) {
      const res = await request(app).post('/users/signup').send({ nombre: 'X', email: 'x@b.com', password: 'Clave#2026x', rol });
      expect(res.statusCode).toBe(202);
    }

    expect(prismaMock.user.create).toHaveBeenCalledTimes(3);
    for (const [args] of prismaMock.user.create.mock.calls) {
      expect(args.data.rol).toBe('student');
    }
  });

  it('POST /users/signup should return the generic response if email exists', async () => {
    prismaMock.user.findFirst.mockResolvedValue({ id: 1, email: 'a@b.com' });
    const res = await request(app).post('/users/signup').send({ nombre: 'Juan', email: 'a@b.com', password: 'ClaveSegura1!' });
    expect(res.statusCode).toBe(202);
    expect(res.body).toHaveProperty('message');
    expect(prismaMock.user.create).not.toHaveBeenCalled();
  });

  // ================= POST /login =================
  it('POST /users/login should succeed with correct password', async () => {
    const hashedPassword = await bcrypt.hash('123', 10);
    prismaMock.user.findFirst.mockResolvedValue({ id: 1, nombre: 'Juan', email: 'a@b.com', password: hashedPassword, rol: 'student' });

    const res = await request(app).post('/users/login').send({ email: 'a@b.com', password: '123' });
    expect(res.statusCode).toBe(200);
    expect(res.body).toHaveProperty('token', 'mockedToken');
  });

  it('POST /users/login should fail with wrong password', async () => {
    const hashedPassword = await bcrypt.hash('123', 10);
    prismaMock.user.findFirst.mockResolvedValue({ id: 1, nombre: 'Juan', email: 'a@b.com', password: hashedPassword, rol: 'student' });

    const res = await request(app).post('/users/login').send({ email: 'a@b.com', password: 'wrong' });
    expect(res.statusCode).toBe(401);
  });

  it('POST /users/login should return 401 if email not found', async () => {
    prismaMock.user.findFirst.mockResolvedValue(null);
    const res = await request(app).post('/users/login').send({ email: 'no@b.com', password: '123' });
    expect(res.statusCode).toBe(401);
  });

  // ===== Hash de contraseñas sólo en el back (hallazgo bajo del review) =====
  it('POST /users/signup rechaza contraseñas débiles (ahora se pueden validar en el back)', async () => {
    prismaMock.user.findUnique.mockResolvedValue(null);
    for (const password of ['123', 'sinmayusc#1', 'SINMINUSC#1', 'SinNumeros#', 'SinEspecial1', 'A#1' + 'a'.repeat(80)]) {
      const res = await request(app).post('/users/signup').send({ nombre: 'Juan', email: 'juan@b.com', password });
      expect(res.statusCode).toBe(400);
    }
    expect(prismaMock.user.create).not.toHaveBeenCalled();
  });

  it('POST /users/signup guarda bcrypt de la contraseña tal cual llega', async () => {
    prismaMock.user.findUnique.mockResolvedValue(null);
    prismaMock.user.create.mockResolvedValue({ id: 2, nombre: 'Juan', email: 'juan@b.com', rol: 'student' });

    await request(app).post('/users/signup').send({ nombre: 'Juan', email: 'juan@b.com', password: 'Clave#2026x' });

    const guardado = prismaMock.user.create.mock.calls[0][0].data.password;
    expect(await bcrypt.compare('Clave#2026x', guardado)).toBe(true);
  });

  it('POST /users/login migra una cuenta vieja (bcrypt del SHA-256 del front) al formato nuevo', async () => {
    const email = 'Viejo@B.com';
    const legacy = createHash('sha256').update('Clave#2026x' + email.toLowerCase()).digest('hex');
    prismaMock.user.findFirst.mockResolvedValue({ id: 5, nombre: 'Viejo', email, password: await bcrypt.hash(legacy, 4), rol: 'student' });
    prismaMock.user.update.mockResolvedValue({});

    const res = await request(app).post('/users/login').send({ email, password: 'Clave#2026x' });

    expect(res.statusCode).toBe(200);
    const nuevoHash = prismaMock.user.update.mock.calls[0][0].data.password;
    expect(await bcrypt.compare('Clave#2026x', nuevoHash)).toBe(true);
  });

  it('POST /users/login con una cuenta ya migrada no acepta el SHA-256 viejo como contraseña', async () => {
    const email = 'nuevo@b.com';
    const legacy = createHash('sha256').update('Clave#2026x' + email).digest('hex');
    prismaMock.user.findFirst.mockResolvedValue({ id: 6, nombre: 'N', email, password: await bcrypt.hash('Clave#2026x', 4), rol: 'student' });

    const res = await request(app).post('/users/login').send({ email, password: legacy });

    expect(res.statusCode).toBe(401);
  });

  it('POST /users/login de una cuenta ya migrada no vuelve a re-hashear', async () => {
    prismaMock.user.findFirst.mockResolvedValue({ id: 7, nombre: 'N', email: 'n@b.com', password: await bcrypt.hash('Clave#2026x', 4), rol: 'student' });

    const res = await request(app).post('/users/login').send({ email: 'n@b.com', password: 'Clave#2026x' });

    expect(res.statusCode).toBe(200);
    expect(prismaMock.user.update).not.toHaveBeenCalled();
  });

  // ================= POST /refresh-token =================
  it('POST /refresh-token should return new token', async () => {
    // El endpoint relee el usuario de la base antes de renovar (ticket #57)
    prismaMock.user.findUnique.mockResolvedValue({ id: 1, nombre: 'Test', email: 'test@test.com', rol: 'professor' });
    const res = await request(app).post('/users/refresh-token');
    expect(res.statusCode).toBe(200);
    expect(res.body).toHaveProperty('token', 'refreshedToken');
  });

  // ================= GET /me =================
  it('GET /me should return current user info', async () => {
    prismaMock.user.findUnique.mockResolvedValue({ id: 1, nombre: 'Test', email: 'test@test.com', rol: 'professor' });
    const res = await request(app).get('/users/me');
    expect(res.statusCode).toBe(200);
    expect(res.body).toHaveProperty('nombre', 'Test');
  });

  // ================= PUT /users/:id =================
  it('PUT /users/:id should update user', async () => {
    prismaMock.user.update.mockResolvedValue({ id: 1, nombre: 'Updated', email: 'a@b.com', rol: 'student' });
    const res = await request(app).put('/users/1').send({ nombre: 'Updated' });
    expect(res.statusCode).toBe(200);
    expect(res.body.nombre).toBe('Updated');
  });

  it('PUT /users/:id should return 403 if user cannot update', async () => {
    prismaMock.user.update.mockImplementation(() => { throw new Error(); });
    const res = await request(app).put('/users/999').send({ nombre: 'Fail' });
    expect(res.statusCode).toBe(403);
  });

  // ================= DELETE /users/:id =================
  it('DELETE /users/:id should delete user', async () => {
    prismaMock.user.findUnique.mockResolvedValue({ id: 1, nombre: 'Juan', rol: 'student', exams: [] });
    prismaMock.user.delete.mockResolvedValue({});
    
    const res = await request(app).delete('/users/1');
    expect(res.statusCode).toBe(200);
    expect(res.body.message).toMatch(/eliminado/);
  });

  // ================= POST /users/reset-password/:token =================
  describe('POST /users/reset-password/:token', () => {
    // El link trae un token de 64 caracteres hex (en la base se guarda su SHA-256)
    const TOKEN = 'a'.repeat(64);
    const usuarioConToken = {
      id: 7,
      email: 'Juan@B.com',
      resetToken: 'tok',
      resetTokenExpiry: new Date(Date.now() + 60 * 60 * 1000),
    };

    it('cambia la contraseña si el email es el de la cuenta (sin importar mayúsculas)', async () => {
      prismaMock.user.findUnique.mockResolvedValue(usuarioConToken);
      prismaMock.user.update.mockResolvedValue({});

      const res = await request(app)
        .post(`/users/reset-password/${TOKEN}`)
        .send({ password: 'Clave#2026x', email: ' juan@b.com ' });

      expect(res.statusCode).toBe(200);
      expect(prismaMock.user.update).toHaveBeenCalled();
    });

    it('rechaza un email que no es el de la cuenta y no consume el link', async () => {
      prismaMock.user.findUnique.mockResolvedValue(usuarioConToken);

      const res = await request(app)
        .post(`/users/reset-password/${TOKEN}`)
        .send({ password: 'Clave#2026x', email: 'otro@b.com' });

      expect(res.statusCode).toBe(400);
      expect(res.body.error).toMatch(/email no corresponde/);
      expect(prismaMock.user.update).not.toHaveBeenCalled();
    });

    it('exige el email', async () => {
      const res = await request(app)
        .post(`/users/reset-password/${TOKEN}`)
        .send({ password: 'hash' });

      expect(res.statusCode).toBe(400);
      expect(prismaMock.user.update).not.toHaveBeenCalled();
    });
  });
});

