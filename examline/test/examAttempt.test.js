// test/examAttempt.test.js
import request from "supertest";
import express from "express";
import ExamAttemptRoute from "../src/routes/examAttempt.route";
import {
  advancePart,
  getAttemptStatus,
  saveDraftAnswers,
} from "../src/services/examAttempt.service.ts";

// Mock PrismaClient
const prismaMock = {
  inscription: {
    findUnique: jest.fn(),
  },
  examAttempt: {
    findUnique: jest.fn(),
    findFirst: jest.fn(),
    create: jest.fn(),
    update: jest.fn(),
    findMany: jest.fn(),
  },
  exam: {
    findUnique: jest.fn(),
  },
  examWindow: {
    findUnique: jest.fn(),
  },
  examTimeExtension: {
    findMany: jest.fn(),
  },
  sEBExchangeCode: {
    findUnique: jest.fn(),
  },
  examFile: {
    findFirst: jest.fn(),
    findMany: jest.fn(),
  },
};

// Mock middlewares
jest.mock("../src/middleware/auth.ts", () => ({
  authenticateToken: (req, res, next) => {
    req.user = { userId: 1 };
    next();
  },
  requireRole: () => (req, res, next) => next(),
}));

// Mock CodeExecutionService
jest.mock("../src/services/codeExecution.service.ts", () => {
  return jest.fn().mockImplementation(() => ({
    executeCode: jest.fn().mockResolvedValue({ output: "", exitCode: 0 }),
  }));
});

const app = express();
app.use(express.json());
app.use("/exam-attempts", ExamAttemptRoute(prismaMock));

describe("ExamAttemptRoute", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    prismaMock.inscription.findUnique.mockResolvedValue({ cancelledAt: null });
  });

  describe("POST /exam-attempts/start", () => {
    it("should reject starting an SEB window without a valid SEB session", async () => {
      prismaMock.inscription.findUnique.mockResolvedValue({
        examWindow: { activa: true, estado: "programada", sinTiempo: true },
      });
      prismaMock.examWindow.findUnique.mockResolvedValue({
        id: 1,
        examId: 1,
        usaSEB: true,
        exam: { usaSEB: true },
      });

      const res = await request(app)
        .post("/exam-attempts/start")
        .send({ examId: 1, examWindowId: 1 });

      expect(res.statusCode).toBe(403);
      expect(res.body.error).toMatch(/Safe Exam Browser/);
      expect(prismaMock.examAttempt.create).not.toHaveBeenCalled();
    });

    it("should create a new attempt if none exists", async () => {
      prismaMock.inscription.findUnique.mockResolvedValue({
        examWindow: { activa: true, estado: "programada", sinTiempo: true },
      });
      prismaMock.examWindow.findUnique.mockResolvedValue({
        id: 1,
        examId: 1,
        usaSEB: false,
        exam: { usaSEB: false },
      });
      prismaMock.examAttempt.findFirst.mockResolvedValue(null);
      prismaMock.exam.findUnique.mockResolvedValue({ id: 1, ordenAleatorio: false, partes: [] });
      prismaMock.examAttempt.create.mockResolvedValue({ id: 1, userId: 1, examId: 1, estado: "en_progreso" });

      const res = await request(app)
        .post("/exam-attempts/start")
        .send({ examId: 1, examWindowId: 1 });

      expect(res.statusCode).toBe(200);
      expect(res.body).toHaveProperty("id", 1);
    });

    it("should return existing attempt if already exists", async () => {
      prismaMock.inscription.findUnique.mockResolvedValue({
        examWindow: { activa: true, estado: "programada", sinTiempo: true },
      });
      prismaMock.examWindow.findUnique.mockResolvedValue({
        id: 1,
        examId: 1,
        usaSEB: false,
        exam: { usaSEB: false },
      });
      prismaMock.examAttempt.findFirst.mockResolvedValue({ id: 42 });

      const res = await request(app)
        .post("/exam-attempts/start")
        .send({ examId: 1, examWindowId: 1 });

      expect(res.statusCode).toBe(200);
      expect(res.body).toHaveProperty("id", 42);
    });

    it("should reject an SEB attempt status request without a valid SEB session", async () => {
      prismaMock.examAttempt.findUnique.mockResolvedValue({
        userId: 1,
        examId: 1,
        examWindowId: 1,
        exam: { usaSEB: true },
        examWindow: { usaSEB: true },
      });

      const res = await request(app).get("/exam-attempts/1/status");

      expect(res.statusCode).toBe(403);
      expect(res.body.error).toMatch(/Safe Exam Browser/);
    });

    it("should return 403 if not enrolled", async () => {
      prismaMock.inscription.findUnique.mockResolvedValue(null);

      const res = await request(app)
        .post("/exam-attempts/start")
        .send({ examId: 1, examWindowId: 1 });

      expect(res.statusCode).toBe(403);
      expect(res.body).toHaveProperty("error");
    });

    it("should reject starting an attempt when its window belongs to another exam", async () => {
      prismaMock.inscription.findUnique.mockResolvedValue({
        cancelledAt: null,
        examWindow: { activa: true, estado: "programada", sinTiempo: true },
      });
      prismaMock.examWindow.findUnique.mockResolvedValue({
        id: 2,
        examId: 99,
        usaSEB: false,
        exam: { usaSEB: false },
      });

      const res = await request(app)
        .post("/exam-attempts/start")
        .send({ examId: 1, examWindowId: 2 });

      expect(res.statusCode).toBe(403);
      expect(res.body.error).toMatch(/no corresponde/);
      expect(prismaMock.examAttempt.create).not.toHaveBeenCalled();
    });

    it("should reject malformed exam and window IDs before querying Prisma", async () => {
      const invalidExam = await request(app)
        .post("/exam-attempts/start")
        .send({ examId: "1abc", examWindowId: 1 });
      const invalidWindow = await request(app)
        .post("/exam-attempts/start")
        .send({ examId: 1, examWindowId: "1abc" });

      expect(invalidExam.statusCode).toBe(400);
      expect(invalidWindow.statusCode).toBe(400);
      expect(prismaMock.inscription.findUnique).not.toHaveBeenCalled();
    });

    it("should reject starting an attempt after its inscription is cancelled", async () => {
      prismaMock.inscription.findUnique.mockResolvedValue({
        cancelledAt: new Date(),
        examWindow: { activa: true, estado: "programada", sinTiempo: true },
      });

      const res = await request(app)
        .post("/exam-attempts/start")
        .send({ examId: 1, examWindowId: 1 });

      expect(res.statusCode).toBe(403);
      expect(res.body.error).toMatch(/No estás inscrito/);
      expect(prismaMock.examWindow.findUnique).not.toHaveBeenCalled();
    });

    it("should reject access to an existing attempt after its inscription is cancelled", async () => {
      prismaMock.examAttempt.findUnique.mockResolvedValue({
        userId: 1,
        examId: 1,
        examWindowId: 1,
        exam: { usaSEB: false },
        examWindow: { usaSEB: false },
      });
      prismaMock.inscription.findUnique.mockResolvedValue({ cancelledAt: new Date() });

      const res = await request(app).get("/exam-attempts/1/status");

      expect(res.statusCode).toBe(403);
      expect(res.body.error).toMatch(/No estás inscrito/);
      expect(prismaMock.inscription.findUnique).toHaveBeenCalledWith({
        where: { userId_examWindowId: { userId: 1, examWindowId: 1 } },
        select: { cancelledAt: true },
      });
    });

    it("should reject saving an attempt draft after its inscription is cancelled", async () => {
      prismaMock.examAttempt.findUnique.mockResolvedValue({
        userId: 1,
        examId: 1,
        examWindowId: 1,
        exam: { usaSEB: false },
        examWindow: { usaSEB: false },
      });
      prismaMock.inscription.findUnique.mockResolvedValue({ cancelledAt: new Date() });

      const res = await request(app)
        .put("/exam-attempts/1/draft")
        .send({ respuestas: { question1: "answer" } });

      expect(res.statusCode).toBe(403);
      expect(res.body.error).toMatch(/No estás inscrito/);
      expect(prismaMock.examAttempt.update).not.toHaveBeenCalled();
    });
  });

  it("blocks direct attempt progression, status, and draft service calls after cancellation", async () => {
    prismaMock.examAttempt.findUnique.mockResolvedValue({
      userId: 1,
      examWindowId: 1,
    });
    prismaMock.inscription.findUnique.mockResolvedValue({ cancelledAt: new Date() });

    const advanceResult = await advancePart(prismaMock, 1, 1, {});
    const draftResult = await saveDraftAnswers(prismaMock, 1, 1, { question1: "answer" });
    const statusResult = await getAttemptStatus(prismaMock, 1, 1);

    expect(advanceResult.error).toMatchObject({ status: 403 });
    expect(draftResult.error).toMatchObject({ status: 403 });
    expect(statusResult.error).toMatchObject({ status: 403 });
    expect(prismaMock.examAttempt.update).not.toHaveBeenCalled();
  });

  describe("PUT /exam-attempts/:attemptId/manual-grade", () => {
    it.each(["-1", "101", "not-a-number", "80abc", "0x10"])("rejects invalid grades: %s", async grade => {
      const response = await request(app)
        .put("/exam-attempts/1/manual-grade")
        .send({ calificacionManual: grade });

      expect(response.statusCode).toBe(400);
      expect(prismaMock.examAttempt.findUnique).not.toHaveBeenCalled();
      expect(prismaMock.examAttempt.update).not.toHaveBeenCalled();
    });

    it("does not grade an attempt that is still in progress", async () => {
      prismaMock.examAttempt.findUnique.mockResolvedValue({
        id: 1,
        estado: "en_progreso",
        finishedAt: null,
        exam: { profesorId: 1 },
      });

      const response = await request(app)
        .put("/exam-attempts/1/manual-grade")
        .send({ calificacionManual: 90 });

      expect(response.statusCode).toBe(409);
      expect(prismaMock.examAttempt.update).not.toHaveBeenCalled();
    });

    it("accepts a finite grade in range for a finalized attempt", async () => {
      prismaMock.examAttempt.findUnique.mockResolvedValue({
        id: 1,
        estado: "finalizado",
        exam: { profesorId: 1 },
      });
      prismaMock.examAttempt.update.mockResolvedValue({ id: 1, calificacionManual: 87.5 });

      const response = await request(app)
        .put("/exam-attempts/1/manual-grade")
        .send({ calificacionManual: "87.5" });

      expect(response.statusCode).toBe(200);
      expect(prismaMock.examAttempt.update).toHaveBeenCalledWith(expect.objectContaining({
        data: expect.objectContaining({ calificacionManual: 87.5 }),
      }));
    });
  });

  describe("POST /exam-attempts/:attemptId/heartbeat", () => {
    it("records activity for the owning student while the attempt is in progress", async () => {
      prismaMock.examAttempt.findUnique.mockResolvedValue({
        id: 1,
        userId: 1,
        examId: 1,
        examWindowId: 1,
        estado: "en_progreso",
        exam: { usaSEB: false },
        examWindow: { usaSEB: false },
      });
      prismaMock.examAttempt.update.mockResolvedValue({});

      const res = await request(app).post("/exam-attempts/1/heartbeat");

      expect(res.statusCode).toBe(200);
      expect(res.body).toEqual({ ok: true });
      expect(prismaMock.examAttempt.update).toHaveBeenCalledWith({
        where: { id: 1 },
        data: { lastActivityAt: expect.any(Date) },
      });
    });

    it("does not record activity after the attempt is finished", async () => {
      prismaMock.examAttempt.findUnique.mockResolvedValue({
        id: 1,
        userId: 1,
        examId: 1,
        examWindowId: 1,
        estado: "finalizado",
        exam: { usaSEB: false },
        examWindow: { usaSEB: false },
      });

      const res = await request(app).post("/exam-attempts/1/heartbeat");

      expect(res.statusCode).toBe(409);
      expect(prismaMock.examAttempt.update).not.toHaveBeenCalled();
    });

    it("does not let a student mark another student's attempt online", async () => {
      prismaMock.examAttempt.findUnique.mockResolvedValue({
        id: 1,
        userId: 2,
        examId: 1,
        examWindowId: 1,
        estado: "en_progreso",
        exam: { usaSEB: false },
        examWindow: { usaSEB: false },
      });

      const res = await request(app).post("/exam-attempts/1/heartbeat");

      expect(res.statusCode).toBe(403);
      expect(prismaMock.examAttempt.update).not.toHaveBeenCalled();
    });
  });

  describe("GET /exam-attempts/:attemptId/professor-view", () => {
    it("includes global and individual time extensions for the graded attempt", async () => {
      prismaMock.examAttempt.findUnique.mockResolvedValue({
        id: 21,
        userId: 2,
        examId: 5,
        examWindowId: 9,
        exam: { profesorId: 1, partes: [] },
        examWindow: { id: 9 },
        user: { id: 2, nombre: "Alumno", email: "student@example.test" },
        respuestas: [],
      });
      prismaMock.examTimeExtension.findMany.mockResolvedValue([
        { id: 1, attemptId: null, minutos: 10, motivo: null, createdAt: new Date("2026-11-29T10:00:00Z") },
        { id: 2, attemptId: 21, minutos: 5, motivo: "Corte de luz", createdAt: new Date("2026-11-29T10:10:00Z") },
      ]);

      const res = await request(app).get("/exam-attempts/21/professor-view");

      expect(res.statusCode).toBe(200);
      expect(res.body.extensionesTiempo).toEqual([
        expect.objectContaining({ attemptId: null, minutos: 10, motivo: null }),
        expect.objectContaining({ attemptId: 21, minutos: 5, motivo: "Corte de luz" }),
      ]);
      expect(prismaMock.examTimeExtension.findMany).toHaveBeenCalledWith(expect.objectContaining({
        where: { examWindowId: 9, OR: [{ attemptId: null }, { attemptId: 21 }] },
      }));
    });
  });

  describe("PUT /exam-attempts/:attemptId/save-code", () => {
    it("should save code for programming exam", async () => {
      prismaMock.examAttempt.findUnique.mockResolvedValue({
        id: 1,
        userId: 1,
        estado: "en_progreso",
        exam: { partes: [{ tipo: "programming" }] },
      });
      prismaMock.examAttempt.update.mockResolvedValue({ id: 1, codigoProgramacion: "print('ok')" });

      const res = await request(app)
        .put("/exam-attempts/1/save-code")
        .send({ codigoProgramacion: "print('ok')" });

      expect(res.statusCode).toBe(200);
      expect(res.body).toHaveProperty("message", "Código guardado exitosamente");
    });

    it("should return 404 if attempt not found", async () => {
      prismaMock.examAttempt.findUnique.mockResolvedValue(null);

      const res = await request(app)
        .put("/exam-attempts/999/save-code")
        .send({ codigoProgramacion: "print('ok')" });

      expect(res.statusCode).toBe(404);
    });
  });

  describe("GET /exam-attempts/check/:examId", () => {
    it("should return hasAttempt true if attempt exists", async () => {
      prismaMock.examAttempt.findFirst.mockResolvedValue({ id: 1 });

      const res = await request(app).get("/exam-attempts/check/1");

      expect(res.statusCode).toBe(200);
      expect(res.body).toHaveProperty("hasAttempt", true);
    });

    it("should return hasAttempt false if no attempt", async () => {
      prismaMock.examAttempt.findFirst.mockResolvedValue(null);

      const res = await request(app).get("/exam-attempts/check/1");

      expect(res.statusCode).toBe(200);
      expect(res.body).toHaveProperty("hasAttempt", false);
    });

  });

  describe("GET /exam-attempts/:attemptId/results", () => {
    const sebCheckAttempt = {
      userId: 1,
      examId: 1,
      examWindowId: 1,
      exam: { usaSEB: false },
      examWindow: { usaSEB: false },
    };

    const createResultAttempt = (notasPublicadas) => ({
      id: 1,
      userId: 1,
      examId: 1,
      examWindowId: 1,
      estado: "finalizado",
      puntaje: 10,
      testResults: [{
        description: "caso básico",
        passed: true,
        expected: "respuesta esperada",
        actual: "respuesta del alumno",
      }],
      exam: {
        partes: [{
          id: 1,
          tipo: "multiple_choice",
          solucionReferencia: "secret reference",
          testCases: [{ input: "secret input", expectedOutput: "secret output" }],
          preguntas: [{
            id: 1,
            texto: "Pregunta",
            opciones: ["A", "B"],
            correcta: 1,
            correctas: [1],
          }, {
            id: 2,
            tipo: "short_answer",
            texto: "Respuesta corta",
            opciones: ["respuesta secreta"],
            correcta: null,
            correctas: null,
          }, {
            id: 3,
            tipo: "numeric",
            texto: "Respuesta numérica",
            opciones: ["42", "0.5"],
            correcta: null,
            correctas: null,
          }],
        }],
      },
      examWindow: {
        id: 1,
        nombre: "Ventana de prueba",
        fechaInicio: null,
        notasPublicadas,
      },
      respuestas: [],
    });

    it("does not expose results before the exam window publishes grades", async () => {
      prismaMock.examAttempt.findUnique
        .mockResolvedValueOnce(sebCheckAttempt)
        .mockResolvedValueOnce(createResultAttempt(false));

      const res = await request(app).get("/exam-attempts/1/results");

      expect(res.statusCode).toBe(403);
      expect(res.body).toEqual({ error: "Los resultados todavía no fueron publicados" });
      expect(res.body).not.toHaveProperty("puntaje");
    });

    it("returns results after the exam window publishes grades", async () => {
      prismaMock.examAttempt.findUnique
        .mockResolvedValueOnce(sebCheckAttempt)
        .mockResolvedValueOnce(createResultAttempt(true));

      const res = await request(app).get("/exam-attempts/1/results");

      expect(res.statusCode).toBe(200);
      expect(res.body).toHaveProperty("puntaje", 10);
      expect(res.body.testResults[0]).toMatchObject({
        description: "caso básico",
        passed: true,
        actual: "respuesta del alumno",
      });
      expect(res.body.testResults[0]).not.toHaveProperty("expected");
      expect(res.body.exam.partes[0]).not.toHaveProperty("solucionReferencia");
      expect(res.body.exam.partes[0]).not.toHaveProperty("testCases");
      expect(res.body.exam.partes[0].preguntas[0]).not.toHaveProperty("correcta");
      expect(res.body.exam.partes[0].preguntas[0]).not.toHaveProperty("correctas");
      expect(res.body.exam.partes[0].preguntas[1]).not.toHaveProperty("opciones");
      expect(res.body.exam.partes[0].preguntas[2]).not.toHaveProperty("opciones");
    });

    it("blocks results for completed attempts without a publication window", async () => {
      const attemptWithoutWindow = createResultAttempt(true);
      attemptWithoutWindow.examWindow = null;
      prismaMock.examAttempt.findUnique
        .mockResolvedValueOnce(sebCheckAttempt)
        .mockResolvedValueOnce(attemptWithoutWindow);

      const res = await request(app).get("/exam-attempts/1/results");

      expect(res.statusCode).toBe(403);
      expect(res.body).toEqual({ error: "Los resultados todavía no fueron publicados" });
    });
  });

  it("does not select grades in the student attempt history", async () => {
    prismaMock.examAttempt.findMany.mockResolvedValue([]);

    const res = await request(app).get("/exam-attempts/my-attempts");

    expect(res.statusCode).toBe(200);
    const query = prismaMock.examAttempt.findMany.mock.calls[0][0];
    expect(query.select).not.toHaveProperty("puntaje");
  });
});
