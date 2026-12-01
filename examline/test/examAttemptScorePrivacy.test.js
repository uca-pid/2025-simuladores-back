import request from "supertest";
import express from "express";
import ExamAttemptRoute from "../src/routes/examAttempt.route.ts";
import * as attemptService from "../src/services/examAttempt.service.ts";

jest.mock("../src/middleware/auth.ts", () => ({
  authenticateToken: (req, res, next) => {
    req.user = { userId: 7, rol: "student" };
    next();
  },
  requireRole: () => (req, res, next) => next(),
}));

jest.mock("../src/services/examAttempt.service.ts", () => ({
  validateAttemptStart: jest.fn(),
  findOrCreateAttempt: jest.fn(),
  prepareProgrammingFinishData: jest.fn(),
  prepareMultipleChoiceFinishData: jest.fn(),
  getExamFilesForResults: jest.fn(),
  getExamFilesForProfessorView: jest.fn(),
  advancePart: jest.fn(),
  continueToNextPart: jest.fn(),
  saveDraftAnswers: jest.fn(),
  getAttemptStatus: jest.fn(),
  validateActiveAttemptEnrollment: jest.fn(),
}));

const prisma = {
  exam: {
    findUnique: jest.fn(),
  },
  examAttempt: {
    findUnique: jest.fn(),
    update: jest.fn(),
  },
};

const app = express();
app.use(express.json());
app.use("/exam-attempts", ExamAttemptRoute(prisma));

const nonSEBAttempt = {
  id: 8,
  userId: 7,
  examId: 42,
  examWindowId: 9,
  exam: { usaSEB: false },
  examWindow: { usaSEB: false },
};

describe("student attempt score privacy", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("does not return an existing score when starting or resuming an attempt", async () => {
    prisma.exam.findUnique.mockResolvedValue({ usaSEB: false });
    attemptService.findOrCreateAttempt.mockResolvedValue({
      id: 8,
      estado: "finalizado",
      puntaje: 100,
      testResults: [{ passed: true }],
    });

    const response = await request(app)
      .post("/exam-attempts/start")
      .send({ examId: 42 });

    expect(response.statusCode).toBe(200);
    expect(response.body).not.toHaveProperty("puntaje");
    expect(response.body).not.toHaveProperty("testResults");
  });

  it("does not return scores or hidden test results when finishing an attempt", async () => {
    prisma.examAttempt.findUnique
      .mockResolvedValueOnce(nonSEBAttempt)
      .mockResolvedValueOnce({
        ...nonSEBAttempt,
        estado: "en_progreso",
        exam: { partes: [{ id: 1, orden: 1, tipo: "multiple_choice" }] },
      });
    attemptService.prepareMultipleChoiceFinishData.mockResolvedValue({
      puntaje: 100,
      testResults: [{ passed: true }],
    });
    prisma.examAttempt.update.mockResolvedValue({
      id: 8,
      estado: "finalizado",
      puntaje: 100,
      testResults: [{ passed: true }],
      calificacionManual: null,
    });

    const response = await request(app)
      .put("/exam-attempts/8/finish")
      .send({ respuestas: {} });

    expect(response.statusCode).toBe(200);
    expect(response.body).not.toHaveProperty("puntaje");
    expect(response.body).not.toHaveProperty("testResults");
    expect(response.body).not.toHaveProperty("calificacionManual");
  });

  it("does not return scores or hidden test results when advancing a part", async () => {
    prisma.examAttempt.findUnique.mockResolvedValue(nonSEBAttempt);
    attemptService.advancePart.mockResolvedValue({
      attempt: {
        id: 8,
        estado: "finalizado",
        puntaje: 90,
        testResults: [{ passed: false }],
      },
    });

    const response = await request(app).post("/exam-attempts/8/advance-part").send({});

    expect(response.statusCode).toBe(200);
    expect(response.body).not.toHaveProperty("puntaje");
    expect(response.body).not.toHaveProperty("testResults");
  });
});
