import request from "supertest";
import express from "express";
import ExamAttemptRoute from "../src/routes/examAttempt.route.ts";
import { validateSEBRequest } from "../src/services/sebRequest.service.ts";
import { findOrCreateAttempt } from "../src/services/examAttempt.service.ts";

jest.mock("../src/middleware/auth.ts", () => ({
  authenticateToken: (req, res, next) => {
    req.user = { userId: 7, rol: "student" };
    next();
  },
  requireRole: () => (req, res, next) => next(),
}));

jest.mock("../src/services/sebRequest.service.ts", () => ({
  validateSEBRequest: jest.fn(),
  validateSEBExamRequest: jest.fn(),
}));

jest.mock("../src/services/examAttempt.service.ts", () => ({
  ...jest.requireActual("../src/services/examAttempt.service.ts"),
  validateAttemptStart: jest.fn().mockResolvedValue(null),
  validateActiveAttemptEnrollment: jest.fn().mockResolvedValue(null),
  findOrCreateAttempt: jest.fn(),
}));

const prismaMock = {
  examWindow: { findUnique: jest.fn() },
  examAttempt: { findUnique: jest.fn(), update: jest.fn() },
};

const app = express();
app.use(express.json());
app.use("/exam-attempts", ExamAttemptRoute(prismaMock));

const ALERTA = "El navegador no se identifica como Safe Exam Browser";
const conAlertas = (...alertas) => async (_prisma, _req, _examId, _windowId, salida) => {
  salida?.push(...alertas);
  return null;
};

describe("SEB alerts on attempts (#83)", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    prismaMock.examWindow.findUnique.mockResolvedValue({ id: 9, usaSEB: true });
    prismaMock.examAttempt.update.mockResolvedValue({});
  });

  it("records the alerts when the attempt starts, without showing them to the student", async () => {
    validateSEBRequest.mockImplementation(conAlertas(ALERTA));
    findOrCreateAttempt.mockResolvedValue({ id: 24, userId: 7, examId: 42, examWindowId: 9, estado: "en_progreso", sebAlertas: [] });

    const response = await request(app).post("/exam-attempts/start").send({ examId: 42, examWindowId: 9 });

    expect(response.statusCode).toBe(200);
    expect(response.body).not.toHaveProperty("sebAlertas");
    expect(prismaMock.examAttempt.update).toHaveBeenCalledWith({
      where: { id: 24 },
      data: { sebAlertas: { push: [ALERTA] } },
    });
  });

  it("does not block the student nor write anything when SEB looks real", async () => {
    validateSEBRequest.mockImplementation(conAlertas());
    findOrCreateAttempt.mockResolvedValue({ id: 24, userId: 7, examId: 42, examWindowId: 9, estado: "en_progreso", sebAlertas: [] });

    const response = await request(app).post("/exam-attempts/start").send({ examId: 42, examWindowId: 9 });

    expect(response.statusCode).toBe(200);
    expect(prismaMock.examAttempt.update).not.toHaveBeenCalled();
  });

  it("does not repeat an alert the attempt already has", async () => {
    validateSEBRequest.mockImplementation(conAlertas(ALERTA, ALERTA));
    prismaMock.examAttempt.findUnique.mockResolvedValue({
      id: 24,
      userId: 7,
      examId: 42,
      examWindowId: 9,
      estado: "en_progreso",
      sebAlertas: [ALERTA],
      exam: { usaSEB: true },
      examWindow: { usaSEB: true },
    });

    const response = await request(app).post("/exam-attempts/24/heartbeat");

    expect(response.statusCode).toBe(200);
    expect(prismaMock.examAttempt.update).toHaveBeenCalledTimes(1);
    expect(prismaMock.examAttempt.update).toHaveBeenCalledWith({
      where: { id: 24 },
      data: { lastActivityAt: expect.any(Date) },
    });
  });
});
