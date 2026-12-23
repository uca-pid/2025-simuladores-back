// test/runDatasets.test.js
//
// Tickets #51 y #56: quién puede ejecutar código con los datasets de un examen
// en POST /code-execution/run. Se usa el control de acceso real
// (attemptAccess.service + isWindowOpenForAttempts) con Prisma mockeado.

import request from 'supertest';
import express from 'express';

let mockUsuarioActual;
jest.mock('../src/middleware/auth', () => ({
  authenticateToken: (req, res, next) => {
    req.user = mockUsuarioActual;
    next();
  },
  requireRole: () => (req, res, next) => next(),
}));

const mockExecute = jest.fn();
jest.mock('../src/services/codeExecution.service.ts', () => ({
  __esModule: true,
  default: jest.fn().mockImplementation(() => ({ executeCode: mockExecute })),
  requiereEjecucionDisponible: (req, res, next) => next(),
}));

// Cada parte "tiene" un dataset con su id en el nombre, para ver cuáles se cargaron
jest.mock('../src/services/exam.service.ts', () => {
  class DatasetFaltanteError extends Error {}
  return {
    DatasetFaltanteError,
    loadExamDatasets: jest.fn(async (parte) => [{ name: `parte${parte.id}.csv`, content: 'x' }]),
  };
});

const CodeExecutionRoute = require('../src/routes/codeExecution.route.ts').default;
const { DatasetFaltanteError, loadExamDatasets } = require('../src/services/exam.service.ts');

const PROFESORA_A = { userId: 10, rol: 'professor' };
const PROFESOR_B = { userId: 20, rol: 'professor' };
const ALUMNO = { userId: 30, rol: 'student' };

const EXAMEN = { id: 5, profesorId: PROFESORA_A.userId };
const PARTES = [
  { id: 101, orden: 1, tipo: 'programming' },
  { id: 102, orden: 2, tipo: 'programming' },
];

const ahora = Date.now();
const ventanaAbierta = {
  id: 7, activa: true, sinTiempo: false, estado: 'en_curso',
  fechaInicio: new Date(ahora - 10 * 60_000), duracion: 120,
};
const ventanaDeManana = {
  ...ventanaAbierta, estado: 'programada', fechaInicio: new Date(ahora + 24 * 3_600_000),
};

const intento = (overrides = {}) => ({
  id: 99, userId: ALUMNO.userId, examId: EXAMEN.id, examWindowId: 7,
  estado: 'en_progreso', currentPartIndex: 0, partStatus: 'en_curso',
  examWindow: ventanaAbierta,
  exam: { ...EXAMEN, partes: PARTES },
  ...overrides,
});

const prismaMock = {
  exam: { findUnique: jest.fn() },
  // validateSEBExamRequest: examen y ventanas sin SEB
  examWindow: { findFirst: jest.fn().mockResolvedValue(null), findUnique: jest.fn().mockResolvedValue(null) },
  examPart: { findMany: jest.fn() },
  examAttempt: { findFirst: jest.fn() },
  inscription: { findFirst: jest.fn() },
  examTimeExtension: { findMany: jest.fn() },
};

const app = express();
app.use(express.json());
app.use('/code-execution', CodeExecutionRoute(prismaMock));

const run = (body) => request(app).post('/code-execution/run').send({ code: 'print(1)', language: 'python', ...body });
const datasetsUsados = () => mockExecute.mock.calls[0][2].datasets.map((d) => d.name);

beforeEach(() => {
  jest.clearAllMocks();
  mockExecute.mockResolvedValue({ output: 'ok', error: null, exitCode: 0, executionTime: 1 });
  prismaMock.exam.findUnique.mockResolvedValue(EXAMEN);
  prismaMock.examPart.findMany.mockResolvedValue(PARTES);
  prismaMock.examAttempt.findFirst.mockResolvedValue(intento());
  prismaMock.inscription.findFirst.mockResolvedValue({ id: 1, userId: ALUMNO.userId, examWindowId: 7, cancelledAt: null });
  prismaMock.examTimeExtension.findMany.mockResolvedValue([]);
});

describe('Profesores (ticket #51)', () => {
  it('un profesor no puede ejecutar con los datasets del examen de otro', async () => {
    mockUsuarioActual = PROFESOR_B;
    const res = await run({ examId: EXAMEN.id });
    expect(res.statusCode).toBe(403);
    expect(mockExecute).not.toHaveBeenCalled();
  });

  it('la dueña del examen sí, con los datasets de todas las partes', async () => {
    mockUsuarioActual = PROFESORA_A;
    const res = await run({ examId: EXAMEN.id });
    expect(res.statusCode).toBe(200);
    expect(datasetsUsados()).toEqual(['parte101.csv', 'parte102.csv']);
  });
});

describe('Alumnos (ticket #56)', () => {
  beforeEach(() => {
    mockUsuarioActual = ALUMNO;
  });

  it('sin intento en curso (inscripto en una ventana de mañana) no recibe datasets', async () => {
    prismaMock.examAttempt.findFirst.mockResolvedValue(null);
    const res = await run({ examId: EXAMEN.id });
    expect(res.statusCode).toBe(403);
    expect(res.body.code).toBe('NO_ATTEMPT_IN_PROGRESS');
    expect(mockExecute).not.toHaveBeenCalled();
  });

  it('con un intento pero la ventana todavía no empezó, no recibe datasets', async () => {
    prismaMock.examAttempt.findFirst.mockResolvedValue(intento({ examWindow: ventanaDeManana }));
    const res = await run({ examId: EXAMEN.id });
    expect(res.statusCode).toBe(403);
    expect(res.body.code).toBe('EXAM_NOT_AVAILABLE');
  });

  it('con la inscripción cancelada, no recibe datasets', async () => {
    prismaMock.inscription.findFirst.mockResolvedValue(null);
    const res = await run({ examId: EXAMEN.id });
    expect(res.statusCode).toBe(403);
  });

  it('sólo recibe los datasets de la parte actual, aunque pida otra con partId', async () => {
    const res = await run({ examId: EXAMEN.id, partId: 102 });
    expect(res.statusCode).toBe(200);
    expect(datasetsUsados()).toEqual(['parte101.csv']);
  });

  it('sin partId tampoco recibe los de todas las partes', async () => {
    const res = await run({ examId: EXAMEN.id });
    expect(res.statusCode).toBe(200);
    expect(datasetsUsados()).toEqual(['parte101.csv']);
  });

  it('entre partes (esperando continuar) no recibe datasets', async () => {
    prismaMock.examAttempt.findFirst.mockResolvedValue(intento({ partStatus: 'esperando_continuar' }));
    const res = await run({ examId: EXAMEN.id });
    expect(res.statusCode).toBe(403);
  });

  it('si la parte actual no es de programación no recibe datasets', async () => {
    prismaMock.examAttempt.findFirst.mockResolvedValue(
      intento({ exam: { ...EXAMEN, partes: [{ id: 103, orden: 1, tipo: 'multiple_choice' }, ...PARTES] } })
    );
    const res = await run({ examId: EXAMEN.id });
    expect(res.statusCode).toBe(403);
  });

  it('si falta un dataset de la parte responde con el error y no ejecuta', async () => {
    loadExamDatasets.mockRejectedValueOnce(new DatasetFaltanteError('No se pudo cargar el dataset "d.csv" del examen.'));
    const res = await run({ examId: EXAMEN.id });
    expect(res.statusCode).toBe(409);
    expect(res.body.error).toMatch(/d\.csv/);
    expect(mockExecute).not.toHaveBeenCalled();
  });

  // #81: SEB se pide según la ventana del intento del alumno, no según el examen
  it('no pide SEB si la ventana del alumno no usa SEB aunque otra ventana del examen sí (#81)', async () => {
    prismaMock.exam.findUnique.mockResolvedValue({ ...EXAMEN, usaSEB: true });
    prismaMock.examWindow.findFirst.mockResolvedValueOnce({ id: 8, examId: EXAMEN.id, usaSEB: true });
    prismaMock.examWindow.findUnique.mockResolvedValueOnce({ id: 7, examId: EXAMEN.id, usaSEB: false });
    const res = await run({ examId: EXAMEN.id });
    expect(res.statusCode).toBe(200);
    expect(prismaMock.examWindow.findUnique).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 7 } }));
  });

  it('pide SEB si la ventana del alumno usa SEB (#81)', async () => {
    prismaMock.examWindow.findUnique.mockResolvedValueOnce({ id: 7, examId: EXAMEN.id, usaSEB: true });
    const res = await run({ examId: EXAMEN.id });
    expect(res.statusCode).toBe(403);
    expect(res.body.error).toMatch(/Safe Exam Browser/);
    expect(mockExecute).not.toHaveBeenCalled();
  });

  it('sin examId no puede ejecutar: sólo se ejecuta mientras rinde', async () => {
    const res = await run({});
    expect(res.statusCode).toBe(403);
    expect(mockExecute).not.toHaveBeenCalled();
  });

  it('no puede tener dos ejecuciones a la vez en la cola', async () => {
    let terminar;
    mockExecute.mockImplementationOnce(() => new Promise((resolve) => { terminar = resolve; }));

    const primera = run({ examId: EXAMEN.id }).then((res) => res); // supertest arranca con then
    await new Promise((resolve) => setTimeout(resolve, 50));
    const segunda = await run({ examId: EXAMEN.id });
    terminar({ output: 'ok', error: null, exitCode: 0, executionTime: 1 });

    expect(segunda.statusCode).toBe(429);
    expect((await primera).statusCode).toBe(200);
    expect(mockExecute).toHaveBeenCalledTimes(1);

    // Terminada la anterior, puede volver a ejecutar
    expect((await run({ examId: EXAMEN.id })).statusCode).toBe(200);
  });
});
