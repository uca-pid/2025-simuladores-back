import request from "supertest";
import express from "express";
import ExamWindowRoute from "../src/routes/examWindow.route.ts";

jest.mock("../src/middleware/auth.ts", () => ({
  authenticateToken: (req, res, next) => {
    req.user = { userId: 7, rol: "student" };
    next();
  },
  requireRole: () => (req, res, next) => next(),
}));

jest.mock("../src/services/examWindow.service.ts", () => ({
  parseLocalDate: jest.fn(),
  parseFiltroFecha: jest.fn(),
  updateWindowStatuses: jest.fn().mockResolvedValue(undefined),
  startMillisecondSystem: jest.fn(),
  generateUniqueExamWindowCode: jest.fn(),
  generateCodigoParte: jest.fn(),
}));

const prismaMock = {
  examWindow: {
    findMany: jest.fn(),
    findUnique: jest.fn(),
  },
};

const app = express();
app.use("/exam-windows", ExamWindowRoute(prismaMock));

const studentWindow = {
  id: 2,
  examId: 3,
  nombre: "Examen",
  fechaInicio: new Date("2026-12-01T10:00:00Z"),
  duracion: 60,
  modalidad: "virtual",
  cupoMaximo: 20,
  notas: null,
  estado: "programada",
  activa: true,
  sinTiempo: false,
  usaSEB: true,
  notasPublicadas: false,
  moodleUrl: "https://moodle.example.test",
  moodleToken: "secret-moodle-token",
  sebQuitPassword: "secret-quit-password",
  sebSettingsPassword: "secret-settings-password",
  exam: {
    id: 3,
    titulo: "Evaluación",
    eliminado: false,
    profesor: { nombre: "Docente" },
  },
  inscripciones: [{ id: 8, userId: 99 }],
  _count: { inscripciones: 5 },
};

describe("student exam-window data", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("returns only safe fields for available windows", async () => {
    prismaMock.examWindow.findMany.mockResolvedValue([studentWindow]);

    const response = await request(app).get("/exam-windows/disponibles");

    expect(response.statusCode).toBe(200);
    expect(response.body[0]).toMatchObject({
      cupoDisponible: 15,
      yaInscrito: true,
      exam: { id: 3, titulo: "Evaluación", profesor: { nombre: "Docente" } },
    });
    expect(response.body[0]).not.toHaveProperty("inscripciones");
    expect(response.body[0]).not.toHaveProperty("moodleUrl");
    expect(response.body[0]).not.toHaveProperty("moodleToken");
    expect(response.body[0]).not.toHaveProperty("sebQuitPassword");
    expect(response.body[0]).not.toHaveProperty("sebSettingsPassword");
    const select = prismaMock.examWindow.findMany.mock.calls[0][0].select;
    expect(select).not.toHaveProperty("moodleToken");
    expect(select).not.toHaveProperty("moodleUrl");
    expect(select).not.toHaveProperty("sebQuitPassword");
    expect(select).not.toHaveProperty("sebSettingsPassword");
    expect(select.inscripciones.select).not.toHaveProperty("userId");
  });

  it("returns only safe fields for a window looked up by code", async () => {
    prismaMock.examWindow.findUnique.mockResolvedValue(studentWindow);

    const response = await request(app).get("/exam-windows/por-codigo/ABC123");

    expect(response.statusCode).toBe(200);
    expect(response.body).not.toHaveProperty("inscripciones");
    expect(response.body).not.toHaveProperty("moodleToken");
    expect(response.body).not.toHaveProperty("sebQuitPassword");
    expect(response.body).not.toHaveProperty("sebSettingsPassword");
    const select = prismaMock.examWindow.findUnique.mock.calls[0][0].select;
    expect(select).not.toHaveProperty("moodleToken");
    expect(select).not.toHaveProperty("sebQuitPassword");
    expect(select.inscripciones.select).not.toHaveProperty("userId");
  });
});
