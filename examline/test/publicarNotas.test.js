// test/publicarNotas.test.js
//
// Ticket #86: no se pueden publicar las notas con la ventana abierta, y los
// resultados no mandan el orden de la base de matching ni de fill_in_blank.
import request from "supertest";
import express from "express";
import ExamWindowRoute from "../src/routes/examWindow.route";
import ExamAttemptRoute from "../src/routes/examAttempt.route";

jest.mock("../src/middleware/auth.ts", () => ({
  authenticateToken: (req, res, next) => {
    req.user = { userId: 2, rol: "professor" };
    next();
  },
  requireRole: () => (req, res, next) => next(),
}));

const prismaMock = {
  examWindow: {
    findUnique: jest.fn(),
    findFirst: jest.fn(),
    update: jest.fn(),
  },
  examAttempt: {
    findUnique: jest.fn(),
    count: jest.fn(),
  },
  inscription: {
    findUnique: jest.fn(),
  },
};

const app = express();
app.use(express.json());
app.use("/exam-windows", ExamWindowRoute(prismaMock));
app.use("/exam-attempts", ExamAttemptRoute(prismaMock));

beforeEach(() => {
  jest.clearAllMocks();
  prismaMock.examAttempt.count.mockResolvedValue(0);
  prismaMock.examWindow.findFirst.mockResolvedValue(null);
  prismaMock.examWindow.update.mockImplementation(({ data }) => Promise.resolve({ id: 7, ...data }));
  prismaMock.inscription.findUnique.mockResolvedValue({ cancelledAt: null });
});

describe("PUT /exam-windows/:windowId/publicar-notas", () => {
  const ventana = (estado) => ({ id: 7, examId: 3, estado, exam: { profesorId: 2 } });

  it("no publica mientras otra ventana del mismo examen está en curso", async () => {
    prismaMock.examWindow.findUnique.mockResolvedValue(ventana("finalizada"));
    prismaMock.examWindow.findFirst.mockResolvedValue({ nombre: "Turno tarde", estado: "en_curso" });

    const res = await request(app).put("/exam-windows/7/publicar-notas").send({ notasPublicadas: true });

    expect(res.statusCode).toBe(409);
    expect(res.body.error).toMatch(/"Turno tarde" de este examen sigue en curso/);
    expect(prismaMock.examWindow.update).not.toHaveBeenCalled();
  });

  it("no publica si queda otra ventana del mismo examen que todavía no empezó", async () => {
    prismaMock.examWindow.findUnique.mockResolvedValue(ventana("finalizada"));
    prismaMock.examWindow.findFirst.mockResolvedValue({ nombre: "Turno tarde", estado: "programada" });

    const res = await request(app).put("/exam-windows/7/publicar-notas").send({ notasPublicadas: true });

    expect(res.statusCode).toBe(409);
    expect(res.body.error).toMatch(/"Turno tarde" de este examen todavía no se rindió/);
    expect(prismaMock.examWindow.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: { examId: 3, id: { not: 7 }, estado: { in: ["programada", "en_curso"] } },
    }));
    expect(prismaMock.examWindow.update).not.toHaveBeenCalled();
  });

  it("no publica con la ventana en curso", async () => {
    prismaMock.examWindow.findUnique.mockResolvedValue(ventana("en_curso"));

    const res = await request(app).put("/exam-windows/7/publicar-notas").send({ notasPublicadas: true });

    expect(res.statusCode).toBe(400);
    expect(res.body.error).toMatch(/finalizada/);
    expect(prismaMock.examWindow.update).not.toHaveBeenCalled();
  });

  it("publica con la ventana finalizada", async () => {
    prismaMock.examWindow.findUnique.mockResolvedValue(ventana("finalizada"));

    const res = await request(app).put("/exam-windows/7/publicar-notas").send({ notasPublicadas: true });

    expect(res.statusCode).toBe(200);
    expect(res.body.notasPublicadas).toBe(true);
  });

  it("no cuenta como sin calificar los intentos de alumnos dados de baja (#88)", async () => {
    prismaMock.examWindow.findUnique.mockResolvedValue(ventana("finalizada"));

    const res = await request(app).put("/exam-windows/7/publicar-notas").send({ notasPublicadas: true });

    expect(res.statusCode).toBe(200);
    expect(prismaMock.examAttempt.count).toHaveBeenCalledWith({
      where: expect.objectContaining({
        examWindowId: 7,
        calificacionManual: null,
        user: { inscripciones: { some: { examWindowId: 7, cancelledAt: null } } },
      }),
    });
  });

  it("no publica mientras se corrigen los intentos que quedaron en curso al cerrar (#97)", async () => {
    prismaMock.examWindow.findUnique.mockResolvedValue(ventana("finalizada"));
    prismaMock.examAttempt.count.mockImplementation(({ where }) => Promise.resolve(where.estado === "en_progreso" ? 3 : 0));

    const res = await request(app).put("/exam-windows/7/publicar-notas").send({ notasPublicadas: true });

    expect(res.statusCode).toBe(409);
    expect(res.body.error).toMatch(/corrigiendo 3 intentos/);
    expect(prismaMock.examWindow.update).not.toHaveBeenCalled();
  });

  it("se pueden ocultar las notas aunque la ventana siga abierta", async () => {
    prismaMock.examWindow.findUnique.mockResolvedValue(ventana("en_curso"));

    const res = await request(app).put("/exam-windows/7/publicar-notas").send({ notasPublicadas: false });

    expect(res.statusCode).toBe(200);
  });
});

describe("GET /exam-attempts/:attemptId/results", () => {
  it("no manda las opciones de matching ni de fill_in_blank", async () => {
    prismaMock.examAttempt.findUnique.mockResolvedValue({
      id: 1, userId: 2, examId: 1, examWindowId: 7, estado: "finalizado", puntaje: 50,
      exam: {
        partes: [{
          id: 1,
          tipo: "multiple_choice",
          preguntas: [
            { id: 1, tipo: "matching", opciones: ["Perro|Guau", "Gato|Miau"], correcta: null, correctas: null },
            { id: 2, tipo: "fill_in_blank", opciones: ["correcta", "distractor"], correcta: 1, correctas: null },
            { id: 3, tipo: "multiple_choice", opciones: ["A", "B"], correcta: 1, correctas: null },
          ],
        }],
      },
      examWindow: { id: 7, nombre: "Ventana", fechaInicio: null, notasPublicadas: true },
      respuestas: [],
    });

    const res = await request(app).get("/exam-attempts/1/results");

    expect(res.statusCode).toBe(200);
    const [matching, fillInBlank, multipleChoice] = res.body.exam.partes[0].preguntas;
    expect(matching).not.toHaveProperty("opciones");
    expect(fillInBlank).not.toHaveProperty("opciones");
    expect(multipleChoice.opciones).toEqual(["A", "B"]);
  });
});
