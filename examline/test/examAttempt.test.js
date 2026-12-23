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
    updateMany: jest.fn(),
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
  const CodeExecutionService = jest.fn().mockImplementation(() => ({
    executeCode: jest.fn().mockResolvedValue({ output: "", exitCode: 0 }),
  }));
  // ejecucionDisponible (ticket #44): en los tests la ejecución está disponible
  return Object.assign(CodeExecutionService, { ejecucionDisponible: () => true });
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
        examWindow: { examId: 1, activa: true, estado: "programada", sinTiempo: true },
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
        examWindow: { examId: 1, activa: true, estado: "programada", sinTiempo: true },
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
        examWindow: { examId: 1, activa: true, estado: "programada", sinTiempo: true },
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

    it("does not require SEB when the student's window doesn't use it even if another window of the exam does (#81)", async () => {
      prismaMock.inscription.findUnique.mockResolvedValue({
        examWindow: { examId: 1, activa: true, estado: "programada", sinTiempo: true },
      });
      prismaMock.examWindow.findUnique.mockResolvedValue({
        id: 2,
        examId: 1,
        usaSEB: false,
        exam: { usaSEB: true },
      });
      prismaMock.examAttempt.findFirst.mockResolvedValue({ id: 42 });

      const res = await request(app)
        .post("/exam-attempts/start")
        .send({ examId: 1, examWindowId: 2 });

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

    it("should return 400 and not create an attempt without examWindowId", async () => {
      const res = await request(app)
        .post("/exam-attempts/start")
        .send({ examId: 1 });

      expect(res.statusCode).toBe(400);
      expect(prismaMock.examAttempt.create).not.toHaveBeenCalled();
    });

    it("should return 403 if the window belongs to another exam", async () => {
      prismaMock.inscription.findUnique.mockResolvedValue({
        examWindow: { examId: 2, activa: true, estado: "programada", sinTiempo: true },
      });

      const res = await request(app)
        .post("/exam-attempts/start")
        .send({ examId: 1, examWindowId: 1 });

      expect(res.statusCode).toBe(403);
      expect(prismaMock.examAttempt.create).not.toHaveBeenCalled();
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

  it("rejects draft answers after the student's time is over", async () => {
    prismaMock.examAttempt.findUnique.mockResolvedValue({
      id: 1,
      userId: 1,
      examWindowId: 1,
      estado: "en_progreso",
      partStatus: "en_curso",
      examWindow: {
        id: 1, activa: true, sinTiempo: false, estado: "en_curso",
        fechaInicio: new Date(Date.now() - 2 * 60 * 60 * 1000), duracion: 60,
      },
    });
    prismaMock.inscription.findUnique.mockResolvedValue({ cancelledAt: null });
    prismaMock.examTimeExtension.findMany.mockResolvedValue([]);

    const result = await saveDraftAnswers(prismaMock, 1, 1, { 1: 0 });

    expect(result.error).toMatchObject({ status: 403 });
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

  describe("endpoints legacy eliminados", () => {
    it.each([
      ["/exam-attempts/1/finish"],
      ["/exam-attempts/1/save-code"],
    ])("PUT %s ya no existe", async (ruta) => {
      const res = await request(app).put(ruta).send({ respuestas: {}, codigoProgramacion: "x" });

      expect(res.statusCode).toBe(404);
      expect(prismaMock.examAttempt.update).not.toHaveBeenCalled();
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
        .mockResolvedValueOnce(createResultAttempt(false));

      const res = await request(app).get("/exam-attempts/1/results");

      expect(res.statusCode).toBe(403);
      expect(res.body).toEqual({ error: "Los resultados todavía no fueron publicados" });
      expect(res.body).not.toHaveProperty("puntaje");
    });

    it("en un examen con SEB deja ver las notas publicadas desde un navegador común", async () => {
      const intento = createResultAttempt(true);
      prismaMock.examAttempt.findUnique.mockResolvedValueOnce({
        ...intento,
        exam: { ...intento.exam, usaSEB: true },
        examWindow: { ...intento.examWindow, usaSEB: true },
      });

      const res = await request(app).get("/exam-attempts/1/results");

      expect(res.statusCode).toBe(200);
      expect(res.body).toHaveProperty("puntaje", 10);
    });

    it("cada pregunta dice si el alumno la contestó bien, sin revelar la respuesta correcta", async () => {
      const intento = createResultAttempt(true);
      prismaMock.examAttempt.findUnique.mockResolvedValueOnce({
        ...intento,
        respuestas: [
          { preguntaId: 1, valor: 1 },          // multiple choice: correcta (índice 1)
          { preguntaId: 2, valor: "otra cosa" }, // short answer: incorrecta
        ],                                       // la numérica (3) quedó sin responder
      });

      const res = await request(app).get("/exam-attempts/1/results");

      expect(res.statusCode).toBe(200);
      const preguntas = res.body.exam.partes[0].preguntas;
      expect(preguntas.map((p) => p.resultadoAlumno)).toEqual(["correcta", "incorrecta", "sin_responder"]);
      expect(JSON.stringify(res.body)).not.toMatch(/respuesta secreta|"correcta":|"correctas":/);
    });

    it("los resultados no traen las contraseñas de SEB del examen (#48)", async () => {
      const intento = createResultAttempt(true);
      prismaMock.examAttempt.findUnique.mockResolvedValueOnce({
        ...intento,
        exam: { ...intento.exam, usaSEB: true, sebQuitPassword: "salida-secreta", sebSettingsPassword: "config-secreta" },
      });

      const res = await request(app).get("/exam-attempts/1/results");

      expect(res.statusCode).toBe(200);
      expect(JSON.stringify(res.body)).not.toMatch(/salida-secreta|config-secreta/);
    });

    it("no muestra resultados si el alumno fue dado de baja de la ventana (#62)", async () => {
      prismaMock.examAttempt.findUnique.mockResolvedValueOnce(createResultAttempt(true));
      prismaMock.inscription.findUnique.mockResolvedValueOnce({ cancelledAt: new Date() });

      const res = await request(app).get("/exam-attempts/1/results");

      expect(res.statusCode).toBe(403);
      expect(res.body).not.toHaveProperty("puntaje");
    });

    it("returns results after the exam window publishes grades", async () => {
      prismaMock.examAttempt.findUnique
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

  describe("GET /exam-attempts/:attemptId/status (ventana vencida)", () => {
    const intentoEnCurso = (examWindow) => ({
      id: 5, userId: 1, examId: 1, estado: "en_progreso", partStatus: "en_curso",
      currentPartIndex: 0, puntaje: null, examWindow,
      exam: { partes: [], _count: { partes: 1 } },
    });

    it("con la ventana finalizada no corrige en el request: lo deja al proceso en segundo plano", async () => {
      const ventana = { id: 70, estado: "finalizada", activa: true, sinTiempo: true };
      prismaMock.examAttempt.findUnique.mockResolvedValue(intentoEnCurso(ventana));
      prismaMock.$transaction = jest.fn(() => new Promise(() => {}));

      const res = await request(app).get("/exam-attempts/5/status");

      expect(res.statusCode).toBe(200);
      expect(res.body.estado).toBe("en_progreso");
      expect(res.body.examenCerrado).toBe(true);
      expect(prismaMock.examAttempt.updateMany).not.toHaveBeenCalled();
      expect(prismaMock.$transaction).toHaveBeenCalledTimes(1);
      delete prismaMock.$transaction;
    });

    it("si vence el tiempo del alumno, dos consultas a la vez corrigen el intento una sola vez", async () => {
      const { finalizarSiVencido } = await import("../src/services/examAttempt.service.ts");
      const haceUnaHora = new Date(Date.now() - 60 * 60 * 1000);
      const ventana = { id: 7, estado: "en_curso", activa: true, sinTiempo: false, fechaInicio: haceUnaHora, duracion: 30 };
      const prisma = {
        examAttempt: {
          findUnique: jest.fn().mockResolvedValue(intentoEnCurso(ventana)),
          updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        },
        examTimeExtension: { findMany: jest.fn().mockResolvedValue([]) },
      };

      const resultados = await Promise.all([finalizarSiVencido(prisma, 5), finalizarSiVencido(prisma, 5)]);

      expect(resultados.filter(Boolean)).toHaveLength(1);
      expect(prisma.examAttempt.updateMany).toHaveBeenCalledTimes(1);
    });

    it("no toca el intento si la ventana sigue abierta", async () => {
      const ventana = { id: 7, estado: "en_curso", activa: true, sinTiempo: true };
      prismaMock.examAttempt.findUnique.mockResolvedValue(intentoEnCurso(ventana));

      const res = await request(app).get("/exam-attempts/5/status");

      expect(res.statusCode).toBe(200);
      expect(res.body.estado).toBe("en_progreso");
      expect(prismaMock.examAttempt.updateMany).not.toHaveBeenCalled();
      expect(res.body.finAt).toBeNull(); // ventana sin tiempo
    });

    it("devuelve finAt con los minutos extra del alumno", async () => {
      const inicio = new Date(Date.now() - 10 * 60 * 1000);
      const ventana = { id: 7, estado: "en_curso", activa: true, sinTiempo: false, fechaInicio: inicio, duracion: 60 };
      prismaMock.examAttempt.findUnique.mockResolvedValue(intentoEnCurso(ventana));
      prismaMock.examTimeExtension = {
        findMany: jest.fn().mockResolvedValue([{ attemptId: 5, minutos: 15 }]),
      };

      const res = await request(app).get("/exam-attempts/5/status");

      expect(res.statusCode).toBe(200);
      expect(new Date(res.body.finAt).getTime()).toBe(inicio.getTime() + 75 * 60 * 1000);
      expect(res.body).toHaveProperty("serverNow");
    });
  });
});

describe("updateWindowStatuses", () => {
  it("al vencer la ventana finaliza los intentos que quedaron en curso", async () => {
    const { updateWindowStatuses } = await import("../src/services/examWindow.service.ts");
    const haceUnaHora = new Date(Date.now() - 60 * 60 * 1000);
    const prisma = {
      examWindow: {
        findMany: jest.fn().mockResolvedValue([{
          id: 7, estado: "en_curso", sinTiempo: false, fechaInicio: haceUnaHora, duracion: 30,
          exam: { id: 1, titulo: "Parcial", profesorId: 2 }, extensionesTiempo: [],
        }]),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      $queryRaw: jest.fn().mockResolvedValue([{ ok: true }]),
      $transaction: jest.fn((fn) => fn(prisma)),
      examAttempt: {
        findMany: jest.fn().mockResolvedValue([{ id: 5 }]),
        findUnique: jest.fn().mockResolvedValue({
          id: 5, userId: 1, examId: 1, estado: "en_progreso", partStatus: "en_curso",
          currentPartIndex: 0, puntaje: null, exam: { partes: [] },
        }),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
    };

    await updateWindowStatuses(prisma);
    // La finalización corre en segundo plano: esperar a que termine
    for (let i = 0; i < 10; i++) await new Promise(resolve => setImmediate(resolve));

    expect(prisma.examWindow.updateMany).toHaveBeenCalledWith({ where: { id: 7, estado: "en_curso" }, data: { estado: "finalizada" } });
    expect(prisma.examAttempt.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ examWindowId: 7, estado: "en_progreso" }) })
    );
    expect(prisma.examAttempt.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 5, estado: "en_progreso" }, data: expect.objectContaining({ estado: "finalizado" }) })
    );
  });
});

describe("finalizarIntentosDeVentanaVencida", () => {
  it("si otra instancia tiene el lock de la ventana, no corrige nada", async () => {
    const { finalizarIntentosDeVentanaVencida } = await import("../src/services/examWindow.service.ts");
    const prisma = {
      $queryRaw: jest.fn().mockResolvedValue([{ ok: false }]),
      $transaction: jest.fn((fn) => fn(prisma)),
      examAttempt: { findMany: jest.fn() },
    };

    await finalizarIntentosDeVentanaVencida(prisma, 8);

    expect(prisma.examAttempt.findMany).not.toHaveBeenCalled();
  });

  it("retoma las ventanas finalizadas que quedaron con intentos en curso", async () => {
    const { retomarVentanasSinFinalizar } = await import("../src/services/examWindow.service.ts");
    const prisma = {
      $queryRaw: jest.fn().mockResolvedValue([{ ok: true }]),
      $transaction: jest.fn((fn) => fn(prisma)),
      examAttempt: {
        findMany: jest.fn()
          .mockResolvedValueOnce([{ examWindowId: 9, userId: 1 }]) // intentos en curso de ventanas finalizadas
          .mockResolvedValue([]), // los que corrige finalizarIntentosEnCurso
      },
      inscription: { findMany: jest.fn().mockResolvedValue([{ examWindowId: 9 }]) },
    };

    await retomarVentanasSinFinalizar(prisma);

    expect(prisma.examAttempt.findMany.mock.calls[0][0].where).toEqual({ estado: "en_progreso", examWindow: { is: { estado: "finalizada" } } });
    expect(prisma.inscription.findMany.mock.calls[0][0].where).toEqual({ cancelledAt: null, OR: [{ examWindowId: 9, userId: 1 }] });
    expect(prisma.examAttempt.findMany.mock.calls[1][0].where.examWindowId).toBe(9);
  });

  it("no vuelve a tomar una ventana cuyos intentos en curso son sólo de alumnos dados de baja (#88)", async () => {
    const { retomarVentanasSinFinalizar } = await import("../src/services/examWindow.service.ts");
    const prisma = {
      $transaction: jest.fn(),
      examAttempt: { findMany: jest.fn().mockResolvedValue([{ examWindowId: 11, userId: 4 }]) },
      inscription: { findMany: jest.fn().mockResolvedValue([]) },
    };

    await retomarVentanasSinFinalizar(prisma);

    expect(prisma.$transaction).not.toHaveBeenCalled();
  });
});

// Ventana abierta en la que está inscripto el alumno de los tests de advancePart
const ventanaSinTiempo = { id: 7, activa: true, sinTiempo: true, estado: "en_curso" };
const inscripcionActiva = { findUnique: jest.fn().mockResolvedValue({ cancelledAt: null }) };

describe("nota final con varias partes", () => {
  it("calcularPuntajeFinal promedia todas las partes", async () => {
    const { calcularPuntajeFinal } = await import("../src/services/examAttempt.service.ts");

    expect(calcularPuntajeFinal({ 0: 100, 1: 0, 2: 0 }, 3)).toBeCloseTo(33.33, 2);
    expect(calcularPuntajeFinal({ 0: 0, 1: 0, 2: 100 }, 3)).toBeCloseTo(33.33, 2);
    // Parte que nunca abrió cuenta 0
    expect(calcularPuntajeFinal({ 0: 90 }, 3)).toBe(30);
    // Parte cerrada sin nota automática (solo preguntas de corrección manual) no entra
    expect(calcularPuntajeFinal({ 0: 80, 1: null }, 2)).toBe(80);
    expect(calcularPuntajeFinal({ 0: null }, 1)).toBeUndefined();
  });

  it("si otro pedido ya cerró la parte, advancePart no la vuelve a cerrar", async () => {
    const { advancePart } = await import("../src/services/examAttempt.service.ts");
    const partes = [{ id: 10, tipo: "multiple_choice", orden: 1, preguntas: [] }];
    const prisma = {
      examAttempt: {
        findUnique: jest.fn()
          .mockResolvedValueOnce({
            id: 5, userId: 1, examId: 1, estado: "en_progreso", partStatus: "en_curso",
            currentPartIndex: 0, puntaje: null, puntajesPartes: null,
            examWindowId: 7, examWindow: ventanaSinTiempo, exam: { partes },
          })
          .mockResolvedValueOnce({ id: 5, userId: 1, examId: 1, ordenPreguntas: null }),
        updateMany: jest.fn().mockResolvedValue({ count: 0 }),
      },
      examPart: { findUnique: jest.fn().mockResolvedValue(partes[0]) },
      respuestaEstudiante: { createMany: jest.fn().mockResolvedValue({ count: 0 }) },
      inscription: inscripcionActiva,
    };

    const result = await advancePart(prisma, 5, 1, { respuestas: {} });

    expect(result.error).toMatchObject({ status: 409 });
    expect(prisma.examAttempt.updateMany.mock.calls[0][0].where).toMatchObject({ id: 5, partStatus: "en_curso", currentPartIndex: 0 });
  });

  it("si otro pedido ya pasó a la siguiente parte, continueToNextPart no la vuelve a avanzar (#96)", async () => {
    const { continueToNextPart } = await import("../src/services/examAttempt.service.ts");
    const partes = [
      { id: 10, tipo: "multiple_choice", orden: 1, preguntas: [] },
      { id: 11, tipo: "multiple_choice", orden: 2, preguntas: [] },
    ];
    const prisma = {
      examAttempt: {
        findUnique: jest.fn().mockResolvedValue({
          id: 5, userId: 1, examId: 1, estado: "en_progreso", partStatus: "esperando_continuar",
          currentPartIndex: 0, partesHabilitadas: 0,
          examWindowId: 7, examWindow: ventanaSinTiempo, exam: { partes },
        }),
        updateMany: jest.fn().mockResolvedValue({ count: 0 }),
        update: jest.fn().mockResolvedValue({ id: 5, currentPartIndex: 1, partStatus: "en_curso" }),
      },
      inscription: inscripcionActiva,
    };

    const result = await continueToNextPart(prisma, 5, 1);

    expect(result.error).toMatchObject({ status: 409 });
    expect(prisma.examAttempt.update).not.toHaveBeenCalled();
    expect(prisma.examAttempt.updateMany.mock.calls[0][0].where).toMatchObject({ id: 5, partStatus: "esperando_continuar", currentPartIndex: 0 });
  });

  it("advancePart en la última de 3 partes (100/0/0) deja 33,3", async () => {
    const { advancePart } = await import("../src/services/examAttempt.service.ts");
    const pregunta = { id: 30, tipo: "short_answer", opciones: ["Paris"], correcta: null, puntos: 1 };
    const partes = [
      { id: 10, tipo: "multiple_choice", orden: 1, preguntas: [] },
      { id: 11, tipo: "multiple_choice", orden: 2, preguntas: [] },
      { id: 12, tipo: "multiple_choice", orden: 3, preguntas: [pregunta] },
    ];
    const prisma = {
      examAttempt: {
        findUnique: jest.fn()
          .mockResolvedValueOnce({
            id: 5, userId: 1, examId: 1, estado: "en_progreso", partStatus: "en_curso",
            currentPartIndex: 2, puntaje: 0, puntajesPartes: { 0: 100, 1: 0 },
            examWindowId: 7, examWindow: ventanaSinTiempo, exam: { partes },
          })
          .mockResolvedValueOnce({ id: 5, userId: 1, examId: 1, ordenPreguntas: null })
          .mockImplementationOnce(() => Promise.resolve({ id: 5, ...prisma.examAttempt.updateMany.mock.calls[0][0].data })),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      examPart: { findUnique: jest.fn().mockResolvedValue(partes[2]) },
      respuestaEstudiante: { createMany: jest.fn().mockResolvedValue({ count: 1 }) },

      inscription: inscripcionActiva,
    };

    const result = await advancePart(prisma, 5, 1, { respuestas: { 30: "Londres" } });

    expect(result.error).toBeUndefined();
    expect(result.attempt.estado).toBe("finalizado");
    expect(result.attempt.puntaje).toBeCloseTo(33.33, 2);
    expect(result.attempt.puntajesPartes).toEqual({ 0: 100, 1: 0, 2: 0 });
  });

  it("el cierre forzado también promedia todas las partes", async () => {
    const { finalizarIntentosEnCurso } = await import("../src/services/examAttempt.service.ts");
    const prisma = {
      examAttempt: {
        findMany: jest.fn().mockResolvedValue([{ id: 5 }]),
        // Cerró la parte 2 de 3 y estaba esperando continuar
        findUnique: jest.fn().mockResolvedValue({
          id: 5, userId: 1, examId: 1, estado: "en_progreso", partStatus: "esperando_continuar",
          currentPartIndex: 1, puntaje: 0, puntajesPartes: { 0: 100, 1: 0 },
          exam: { partes: [{ id: 10, tipo: "multiple_choice" }, { id: 11, tipo: "multiple_choice" }, { id: 12, tipo: "multiple_choice" }] },
        }),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
    };

    await finalizarIntentosEnCurso(prisma, 7);

    const { data } = prisma.examAttempt.updateMany.mock.calls[0][0];
    expect(data.puntaje).toBeCloseTo(33.33, 2);
  });

  it("el cierre no finaliza intentos de alumnos dados de baja", async () => {
    const { finalizarIntentosEnCurso } = await import("../src/services/examAttempt.service.ts");
    const prisma = { examAttempt: { findMany: jest.fn().mockResolvedValue([]) } };

    await finalizarIntentosEnCurso(prisma, 7);

    expect(prisma.examAttempt.findMany.mock.calls[0][0].where.user).toEqual({
      inscripciones: { some: { examWindowId: 7, cancelledAt: null } },
    });
  });
});

describe("advancePart con pool sorteado", () => {
  it("avanza respondiendo solo las preguntas que le tocaron", async () => {
    const { advancePart } = await import("../src/services/examAttempt.service.ts");
    const preguntas = [1, 2, 3, 4, 5].map(id => ({ id, tipo: "essay", opciones: [], correcta: null, puntos: 1 }));
    const partes = [
      { id: 10, tipo: "multiple_choice", orden: 1, cantidadPreguntas: 2, preguntas },
      { id: 11, tipo: "multiple_choice", orden: 2, preguntas: [] },
    ];
    const prisma = {
      examAttempt: {
        findUnique: jest.fn()
          .mockResolvedValueOnce({
            id: 5, userId: 1, examId: 1, estado: "en_progreso", partStatus: "en_curso",
            currentPartIndex: 0, puntaje: null, puntajesPartes: null, ordenPreguntas: [4, 2],
            examWindowId: 7, examWindow: ventanaSinTiempo, exam: { partes },
          })
          .mockResolvedValueOnce({ id: 5, userId: 1, examId: 1, ordenPreguntas: [4, 2] })
          .mockImplementationOnce(() => Promise.resolve({ id: 5, ...prisma.examAttempt.updateMany.mock.calls[0][0].data })),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      examPart: { findUnique: jest.fn().mockResolvedValue(partes[0]) },
      respuestaEstudiante: { createMany: jest.fn().mockResolvedValue({ count: 2 }) },

      inscription: inscripcionActiva,
    };

    const result = await advancePart(prisma, 5, 1, { respuestas: { 4: "respuesta", 2: "otra" } });

    expect(result.error).toBeUndefined();
    expect(result.attempt.partStatus).toBe("esperando_continuar");
  });

  it("sigue exigiendo todas las preguntas que le tocaron", async () => {
    const { advancePart } = await import("../src/services/examAttempt.service.ts");
    const preguntas = [1, 2, 3].map(id => ({ id, tipo: "essay", opciones: [] }));
    const prisma = {
      examAttempt: {
        findUnique: jest.fn().mockResolvedValue({
          id: 5, userId: 1, examId: 1, estado: "en_progreso", partStatus: "en_curso",
          currentPartIndex: 0, ordenPreguntas: [3, 1], examWindowId: 7, examWindow: ventanaSinTiempo,
          exam: { partes: [{ id: 10, tipo: "multiple_choice", preguntas }] },
        }),
      },

      inscription: inscripcionActiva,
    };

    const result = await advancePart(prisma, 5, 1, { respuestas: { 3: "solo una" } });

    expect(result.error.status).toBe(400);
  });
});

describe("intentos viejos sin ventana (ticket #93)", () => {
  it("no se pueden avanzar ni continuar", async () => {
    const { advancePart, continueToNextPart } = await import("../src/services/examAttempt.service.ts");
    const prisma = {
      examAttempt: {
        findUnique: jest.fn().mockResolvedValue({
          id: 5, userId: 1, examId: 1, estado: "en_progreso", partStatus: "en_curso",
          currentPartIndex: 0, examWindowId: null, examWindow: null,
          exam: { partes: [{ id: 10, tipo: "multiple_choice", preguntas: [] }] },
        }),
        update: jest.fn(),
      },
    };

    const avance = await advancePart(prisma, 5, 1, {});
    const continuar = await continueToNextPart(prisma, 5, 1);

    expect(avance.error.status).toBe(403);
    expect(continuar.error.status).toBe(403);
    expect(prisma.examAttempt.update).not.toHaveBeenCalled();
  });
});

describe("puntos de los test cases", () => {
  it("un valor vacío, en 0 o inválido vale 1", async () => {
    const { puntosDeTestCase } = await import("../src/services/examAttempt.service.ts");

    expect(puntosDeTestCase({ puntos: 3 })).toBe(3);
    expect(puntosDeTestCase({ puntos: "2.5" })).toBe(2.5);
    expect(puntosDeTestCase({ puntos: "" })).toBe(1);
    expect(puntosDeTestCase({ puntos: 0 })).toBe(1);
    expect(puntosDeTestCase({})).toBe(1);
  });

  it("con puntos 1, \"\" y 1 la nota se calcula con números, no concatenando", async () => {
    const { evaluateProgrammingTestCases } = await import("../src/services/examAttempt.service.ts");
    // El mock de ejecución devuelve siempre output "": pasan los test cases que esperan ""
    const testCases = [
      { description: "a", expectedOutput: "", puntos: 1 },
      { description: "b", expectedOutput: "otra cosa", puntos: "" },
      { description: "c", expectedOutput: "", puntos: 1 },
    ];

    const { puntaje } = await evaluateProgrammingTestCases("print()", "python", testCases);

    expect(puntaje).toBeCloseTo(66.67, 2);
  });
});

describe("corrección de programación por intento y parte", () => {
  it("busca el main.py de este intento y esta parte", async () => {
    const { prepareProgrammingFinishData } = await import("../src/services/examAttempt.service.ts");
    const prisma = {
      examPart: { findUnique: jest.fn().mockResolvedValue({ id: 21, lenguajeProgramacion: "python", testCases: [] }) },
      examFile: { findFirst: jest.fn().mockResolvedValue({ content: "print(2)" }) },
    };

    const result = await prepareProgrammingFinishData(prisma, { examId: 1, userId: 1, partId: 21, attemptId: 9 });

    expect(prisma.examFile.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ attemptId: 9, partId: 21, filename: "main.py", version: "manual" }),
    }));
    expect(result.updateData.codigoProgramacion).toBe("print(2)");
  });

  it("si falta un dataset deja el intento sin puntaje automático para corregirlo a mano (#87)", async () => {
    const { prepareProgrammingFinishData } = await import("../src/services/examAttempt.service.ts");
    const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
    const prisma = {
      examPart: {
        findUnique: jest.fn().mockResolvedValue({
          id: 21, lenguajeProgramacion: "python",
          testCases: [{ description: "a", expectedOutput: "", puntos: 1 }],
          datasetFiles: [{ url: "datos/viejo.csv", nombre: "viejo.csv" }],
        }),
      },
      examFile: { findFirst: jest.fn().mockResolvedValue({ content: "print(2)" }) },
    };

    const result = await prepareProgrammingFinishData(prisma, { examId: 1, userId: 1, partId: 21, attemptId: 9 });
    warn.mockRestore();

    expect(result.error).toBeUndefined();
    expect(result.updateData.codigoProgramacion).toBe("print(2)");
    expect(result.updateData).not.toHaveProperty("puntaje");
    expect(result.updateData).not.toHaveProperty("testResults");
  });
});

