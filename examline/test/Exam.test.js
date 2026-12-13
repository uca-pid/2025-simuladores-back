// test/exam.test.js
import request from 'supertest';
import express from 'express';
import cors from 'cors';
import ExamRoute from '../src/routes/exam.route.ts';

// Mock PrismaClient
const prismaMock = {
  exam: {
    create: jest.fn(),
    findMany: jest.fn(),
    findUnique: jest.fn(),
    findUniqueOrThrow: jest.fn(),
    update: jest.fn(),
  },
  examPart: {
    create: jest.fn(),
    findUnique: jest.fn(),
    update: jest.fn(),
  },
  pregunta: {
    createMany: jest.fn(),
  },
  examFile: {
    findFirst: jest.fn(),
    create: jest.fn(),
    update: jest.fn(),
  },
  inscription: {
    findFirst: jest.fn(),
  },
  examHistory: {
    upsert: jest.fn(),
  },
  examWindow: {
    findUnique: jest.fn(),
  },
  examAttempt: {
    findFirst: jest.fn(),
  },
};
// createExam corre dentro de una transacción; el mock simplemente ejecuta el
// callback pasándole el mismo prismaMock como cliente transaccional (tx).
prismaMock.$transaction = jest.fn((callback) => callback(prismaMock));
prismaMock.$executeRaw = jest.fn();

// Mock authentication middleware
let mockAlumno = null;
jest.mock('../src/middleware/auth', () => ({
  authenticateToken: (req, res, next) => {
    req.user = mockAlumno || { userId: 1, rol: 'professor', nombre: 'Test', email: 'test@test.com' };
    next();
  },
  requireRole: (roles) => (req, res, next) => next(),
}));

// Mock CodeExecutionService
const mockRunTests = jest.fn();
jest.mock('../src/services/codeExecution.service.ts', () => ({
  __esModule: true,
  default: jest.fn().mockImplementation(() => ({
    runTests: mockRunTests,
  })),
  // El bloqueo de producción (ticket #44) se prueba en ejecucionProduccion.test.js
  requiereEjecucionDisponible: (req, res, next) => next(),
}));

const app = express();
app.use(cors());
app.use(express.json());
app.use('/exams', ExamRoute(prismaMock));

describe('ExamRoute tests', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  // ================= POST /create =================
  it('POST /create should create multiple choice exam', async () => {
    prismaMock.exam.create.mockResolvedValue({ id: 1, profesorId: 1 });
    prismaMock.examPart.create.mockResolvedValue({ id: 10 });
    prismaMock.pregunta.createMany.mockResolvedValue({ count: 1 });
    prismaMock.exam.findUniqueOrThrow.mockResolvedValue({
      id: 1,
      titulo: 'Test Exam',
      tipo: 'multiple_choice',
      profesorId: 1,
      partes: [{ id: 10, orden: 1, tipo: 'multiple_choice', preguntas: [{ id: 1, texto: 'Q1' }] }],
    });

    const res = await request(app)
      .post('/exams/create')
      .send({
        titulo: 'Test Exam',
        partes: [
          {
            orden: 1,
            tipo: 'multiple_choice',
            preguntas: [{ texto: 'Q1', correcta: 0, opciones: ['a', 'b'] }],
          },
        ],
      });

    expect(res.statusCode).toBe(201);
    expect(res.body.tipo).toBe('multiple_choice');
    expect(prismaMock.exam.create).toHaveBeenCalled();
  });

  it('POST /create should fail if programming exam missing language', async () => {
    const res = await request(app)
      .post('/exams/create')
      .send({ titulo: 'Prog Exam', partes: [{ orden: 1, tipo: 'programming' }] });

    expect(res.statusCode).toBe(400);
    expect(res.body.error).toMatch(/lenguaje/);
  });

  it('POST /create should create programming exam with reference files', async () => {
    prismaMock.exam.create.mockResolvedValue({ id: 2, profesorId: 1 });
    prismaMock.examPart.create.mockResolvedValue({ id: 20 });
    prismaMock.exam.findUniqueOrThrow.mockResolvedValue({
      id: 2,
      titulo: 'Prog Exam',
      tipo: 'programming',
      profesorId: 1,
      partes: [{ id: 20, orden: 1, tipo: 'programming', preguntas: [] }],
    });

    prismaMock.examFile.findFirst.mockResolvedValue(null);
    prismaMock.examFile.create.mockResolvedValue({});

    const res = await request(app)
      .post('/exams/create')
      .send({
        titulo: 'Prog Exam',
        partes: [
          {
            orden: 1,
            tipo: 'programming',
            lenguajeProgramacion: 'python',
            enunciadoProgramacion: 'Do something',
            testCases: [{ description: 'Imprime hi', input: '', expectedOutput: 'hi' }],
          },
        ],
        referenceFiles: [
          { filename: 'solution.py', content: 'print("hi")' },
        ],
      });

    expect(res.statusCode).toBe(201);
    expect(prismaMock.examFile.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ filename: 'solution.py', version: 'reference_solution', attemptId: null, partId: null }),
    });
  });

  it('POST /create rechaza un sorteo por dificultad con 0 preguntas en total', async () => {
    const res = await request(app)
      .post('/exams/create')
      .send({
        titulo: 'MC',
        partes: [{
          orden: 1,
          tipo: 'multiple_choice',
          cantidadFaciles: 0,
          cantidadMedias: 0,
          cantidadDificiles: 0,
          preguntas: [{ texto: 'P1', tipo: 'true_false', dificultad: 'media', opciones: ['V', 'F'], correcta: 0 }],
        }],
      });

    expect(res.statusCode).toBe(400);
    expect(res.body.error).toMatch(/al menos una pregunta/);
  });

  it('POST /create rechaza un test case con puntos vacíos', async () => {
    const res = await request(app)
      .post('/exams/create')
      .send({
        titulo: 'Prog Exam',
        partes: [{
          orden: 1,
          tipo: 'programming',
          lenguajeProgramacion: 'python',
          enunciadoProgramacion: 'Do something',
          testCases: [
            { description: 'a', input: '', expectedOutput: 'hi', puntos: 1 },
            { description: 'b', input: '', expectedOutput: 'hi', puntos: '' },
          ],
        }],
      });

    expect(res.statusCode).toBe(400);
    expect(res.body.error).toMatch(/test case 2: los puntos/);
  });

  it('POST /create guarda los puntos de los test cases como número', async () => {
    prismaMock.exam.create.mockResolvedValue({ id: 2, profesorId: 1 });
    prismaMock.examPart.create.mockResolvedValue({ id: 20 });
    prismaMock.exam.findUniqueOrThrow.mockResolvedValue({ id: 2, profesorId: 1, partes: [] });

    const res = await request(app)
      .post('/exams/create')
      .send({
        titulo: 'Prog Exam',
        partes: [{
          orden: 1,
          tipo: 'programming',
          lenguajeProgramacion: 'python',
          enunciadoProgramacion: 'Do something',
          testCases: [{ description: 'a', input: '', expectedOutput: 'hi', puntos: '2.5' }],
        }],
      });

    expect(res.statusCode).toBe(201);
    expect(JSON.stringify(prismaMock.examPart.create.mock.calls)).toContain('"puntos":2.5');
  });

  // ================= GET / =================
  it('GET / should return exams for professor', async () => {
    prismaMock.exam.findMany.mockResolvedValue([{ id: 1, titulo: 'Exam1', partes: [] }]);

    const res = await request(app).get('/exams');
    expect(res.statusCode).toBe(200);
    expect(Array.isArray(res.body)).toBe(true);
    expect(prismaMock.exam.findMany).toHaveBeenCalled();
  });

  // ================= GET /:examId =================
  it('GET /:examId should return exam for professor', async () => {
    prismaMock.exam.findUnique.mockResolvedValue({
      id: 1,
      tipo: 'multiple_choice',
      profesorId: 1,
      partes: [],
    });

    const res = await request(app).get('/exams/1');
    expect(res.statusCode).toBe(200);
    expect(res.body.id).toBe(1);
  });

  // #81: SEB se pide según la ventana del alumno, no según el examen
  describe('GET /:examId para un alumno de un examen con una ventana con SEB y otra sin SEB (#81)', () => {
    beforeEach(() => {
      mockAlumno = { userId: 5, rol: 'student' };
      prismaMock.exam.findUnique.mockResolvedValue({ id: 1, profesorId: 99, usaSEB: true, partes: [] });
      prismaMock.inscription.findFirst.mockResolvedValue({
        examWindow: { id: 2, examId: 1, activa: true, sinTiempo: true, estado: 'en_curso' },
      });
      prismaMock.examAttempt.findFirst.mockResolvedValue(null);
    });

    afterEach(() => {
      mockAlumno = null;
    });

    it('no pide SEB al alumno de la ventana sin SEB', async () => {
      prismaMock.examWindow.findUnique.mockResolvedValue({ id: 2, examId: 1, usaSEB: false });

      const res = await request(app).get('/exams/1?windowId=2');

      expect(res.statusCode).toBe(200);
      expect(res.body.id).toBe(1);
    });

    it('pide SEB al alumno de la ventana con SEB', async () => {
      prismaMock.examWindow.findUnique.mockResolvedValue({ id: 3, examId: 1, usaSEB: true });

      const res = await request(app).get('/exams/1?windowId=3');

      expect(res.statusCode).toBe(403);
      expect(res.body.error).toMatch(/Safe Exam Browser/);
    });
  });

  // ================= POST /parts/:partId/test-solution =================
  it('POST /parts/:partId/test-solution should run tests for programming exam', async () => {
    prismaMock.examPart.findUnique.mockResolvedValue({
      id: 10,
      tipo: 'programming',
      testCases: [{ input: '1+1', expectedOutput: '2' }],
      lenguajeProgramacion: 'python',
      solucionReferencia: 'print(2)',
      exam: { profesorId: 1 },
    });

    mockRunTests.mockResolvedValue({ score: 100, passedTests: 1, totalTests: 1 });

    const res = await request(app)
      .post('/exams/parts/10/test-solution')
      .send({ useReferenceSolution: true });

    expect(res.statusCode).toBe(200);
    expect(res.body.success).toBe(true);
    expect(mockRunTests).toHaveBeenCalled();
  });

  // ================= POST /test-solution-preview =================
  it('POST /test-solution-preview should run preview tests', async () => {
    mockRunTests.mockResolvedValue({ score: 100, passedTests: 1, totalTests: 1 });

    const res = await request(app)
      .post('/exams/test-solution-preview')
      .send({
        code: 'print(2)',
        language: 'python',
        testCases: [{ input: '', expectedOutput: '2' }],
      });

    expect(res.statusCode).toBe(200);
    expect(res.body.success).toBe(true);
    expect(mockRunTests).toHaveBeenCalled();
  });

  // #87: si falta un dataset no se corren los tests sin el archivo
  it('POST /parts/:partId/test-solution responde 409 si falta un dataset (#87)', async () => {
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    prismaMock.examPart.findUnique.mockResolvedValue({
      id: 10,
      tipo: 'programming',
      testCases: [{ input: '', expectedOutput: '2' }],
      lenguajeProgramacion: 'python',
      solucionReferencia: 'print(2)',
      datasetFiles: [{ url: 'datos/viejo.csv', nombre: 'viejo.csv' }],
      exam: { profesorId: 1 },
    });

    const res = await request(app)
      .post('/exams/parts/10/test-solution')
      .send({ useReferenceSolution: true });

    expect(res.statusCode).toBe(409);
    expect(res.body.error).toMatch(/viejo\.csv/);
    expect(mockRunTests).not.toHaveBeenCalled();
    console.warn.mockRestore();
  });

  it('POST /test-solution-preview responde 409 si no se puede descargar un dataset (#87)', async () => {
    const entornoOriginal = process.env.CLOUDINARY_URL;
    process.env.CLOUDINARY_URL = 'cloudinary://key:secret@micloud';
    const fetchSpy = jest.spyOn(global, 'fetch').mockRejectedValue(new Error('404'));
    const consoleError = jest.spyOn(console, 'error').mockImplementation(() => {});

    const res = await request(app)
      .post('/exams/test-solution-preview')
      .send({
        code: 'print(2)',
        language: 'python',
        testCases: [{ input: '', expectedOutput: '2' }],
        datasetFiles: [{ url: 'https://res.cloudinary.com/micloud/raw/upload/v1700000000/datasets/123-456.csv', nombre: 'd.csv' }],
      });

    if (entornoOriginal === undefined) delete process.env.CLOUDINARY_URL;
    else process.env.CLOUDINARY_URL = entornoOriginal;
    fetchSpy.mockRestore();
    consoleError.mockRestore();

    expect(res.statusCode).toBe(409);
    expect(res.body.error).toMatch(/d\.csv/);
    expect(mockRunTests).not.toHaveBeenCalled();
  });

  // ================= PUT /parts/:partId/reference-solution =================
  it('PUT /parts/:partId/reference-solution should update reference solution', async () => {
    prismaMock.examPart.findUnique.mockResolvedValue({
      id: 10,
      tipo: 'programming',
      exam: { profesorId: 1 },
    });

    prismaMock.examPart.update.mockResolvedValue({
      id: 10,
      solucionReferencia: 'print(2)',
    });

    const res = await request(app)
      .put('/exams/parts/10/reference-solution')
      .send({ solucionReferencia: 'print(2)' });

    expect(res.statusCode).toBe(200);
    expect(res.body.success).toBe(true);
    expect(prismaMock.examPart.update).toHaveBeenCalled();
  });
});

// ================= getExamById (alumno) =================
describe('getExamById para alumnos', () => {
  it('no manda la respuesta de short_answer ni numeric en opciones', async () => {
    const { getExamById } = await import('../src/services/exam.service.ts');
    const prisma = {
      inscription: {
        findFirst: jest.fn().mockResolvedValue({
          examWindow: { id: 7, examId: 1, activa: true, sinTiempo: true, estado: 'en_curso' },
        }),
      },
      exam: {
        findUnique: jest.fn().mockResolvedValue({
          id: 1,
          profesorId: 99,
          partes: [{
            id: 10,
            tipo: 'multiple_choice',
            orden: 1,
            preguntas: [
              { id: 1, tipo: 'short_answer', texto: 'Capital de Francia', opciones: ['Paris'], correcta: null },
              { id: 2, tipo: 'numeric', texto: '2 + 2', opciones: ['4', '0'], correcta: null },
              { id: 3, tipo: 'multiple_choice', texto: 'Elegí', opciones: ['a', 'b'], correcta: 0 },
            ],
          }],
        }),
      },
      examHistory: { upsert: jest.fn() },
      examAttempt: { findFirst: jest.fn().mockResolvedValue({ id: 3, currentPartIndex: 0, ordenPreguntas: null }) },
    };

    const { exam, error } = await getExamById(prisma, 1, 7, 'student', 5);

    expect(error).toBeUndefined();
    const [shortAnswer, numeric, multipleChoice] = exam.partes[0].preguntas;
    expect(shortAnswer.opciones).toEqual([]);
    expect(numeric.opciones).toEqual([]);
    expect(multipleChoice.opciones).toHaveLength(2);
    expect(multipleChoice).not.toHaveProperty('correcta');
  });

  const prismaConPool = (attempt) => ({
    inscription: {
      findFirst: jest.fn().mockResolvedValue({
        examWindow: { id: 7, examId: 1, activa: true, sinTiempo: true, estado: 'en_curso' },
      }),
    },
    exam: {
      findUnique: jest.fn().mockResolvedValue({
        id: 1,
        profesorId: 99,
        partes: [{
          id: 10, tipo: 'multiple_choice', orden: 1, cantidadPreguntas: 2,
          preguntas: [1, 2, 3, 4, 5].map(id => ({ id, tipo: 'essay', texto: `P${id}`, opciones: [] })),
        }],
      }),
    },
    examHistory: { upsert: jest.fn() },
    examAttempt: { findFirst: jest.fn().mockResolvedValue(attempt) },
  });

  it('con pool sorteado manda solo las preguntas del alumno, en su orden', async () => {
    const { getExamById } = await import('../src/services/exam.service.ts');
    const prisma = prismaConPool({ id: 3, currentPartIndex: 0, ordenPreguntas: [4, 2] });

    const { exam } = await getExamById(prisma, 1, 7, 'student', 5);

    expect(exam.partes[0].preguntas.map(p => p.id)).toEqual([4, 2]);
  });

  it('sin intento iniciado no manda preguntas', async () => {
    const { getExamById } = await import('../src/services/exam.service.ts');
    const prisma = prismaConPool(null);

    const { exam } = await getExamById(prisma, 1, 7, 'student', 5);

    expect(exam.partes[0].preguntas).toEqual([]);
  });
});
