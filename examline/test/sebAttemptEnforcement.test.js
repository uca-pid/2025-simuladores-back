import request from "supertest";
import express from "express";
import ExamAttemptRoute from "../src/routes/examAttempt.route.ts";

jest.mock("../src/middleware/auth.ts", () => ({
  authenticateToken: (req, res, next) => {
    req.user = { userId: 7, rol: "student" };
    next();
  },
  requireRole: () => (req, res, next) => next(),
}));

const prismaMock = {
  inscription: {
    findUnique: jest.fn(),
  },
  exam: {
    findUnique: jest.fn(),
  },
  examWindow: {
    findUnique: jest.fn(),
    findFirst: jest.fn(),
  },
  examAttempt: {
    findFirst: jest.fn(),
  },
};

const app = express();
app.use("/exam-attempts", ExamAttemptRoute(prismaMock));

describe("SEB enforcement for student attempt status", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    prismaMock.inscription.findUnique.mockResolvedValue({ cancelledAt: null });
  });

  it("allows a student to check only their own attempt metadata outside SEB", async () => {
    prismaMock.examAttempt.findFirst.mockResolvedValue({
      id: 24,
      estado: "finalizado",
      calificacionManual: 70,
      examWindow: { notasPublicadas: false },
    });

    const response = await request(app).get("/exam-attempts/check/42?windowId=9");

    expect(response.statusCode).toBe(200);
    // Sin notas publicadas, la nota no viaja.
    expect(response.body).toEqual({
      hasAttempt: true,
      attempt: { id: 24, estado: "finalizado" },
    });
    expect(prismaMock.examAttempt.findFirst).toHaveBeenCalledWith({
      where: { userId: 7, examId: 42, examWindowId: 9 },
      select: {
        id: true,
        estado: true,
        calificacionManual: true,
        examWindow: { select: { notasPublicadas: true } },
      },
    });
    expect(prismaMock.exam.findUnique).not.toHaveBeenCalled();
    expect(prismaMock.examWindow.findUnique).not.toHaveBeenCalled();
  });

  it("includes only the professor's grade once the window has published grades", async () => {
    prismaMock.examAttempt.findFirst.mockResolvedValue({
      id: 24,
      estado: "finalizado",
      calificacionManual: 72.5,
      examWindow: { notasPublicadas: true },
    });

    const response = await request(app).get("/exam-attempts/check/42?windowId=9");

    expect(response.statusCode).toBe(200);
    expect(response.body).toEqual({
      hasAttempt: true,
      attempt: { id: 24, estado: "finalizado", calificacionManual: 72.5 },
    });
  });

  it("rejects malformed exam and window IDs without looking up an attempt", async () => {
    const invalidExam = await request(app).get("/exam-attempts/check/42x?windowId=9");
    const invalidWindow = await request(app).get("/exam-attempts/check/42?windowId=9x");

    expect(invalidExam.statusCode).toBe(400);
    expect(invalidWindow.statusCode).toBe(400);
    expect(prismaMock.examAttempt.findFirst).not.toHaveBeenCalled();
  });

  it("does not report an attempt after its inscription has been cancelled", async () => {
    prismaMock.inscription.findUnique.mockResolvedValue({ cancelledAt: new Date() });

    const response = await request(app).get("/exam-attempts/check/42?windowId=9");

    expect(response.statusCode).toBe(403);
    expect(prismaMock.examAttempt.findFirst).not.toHaveBeenCalled();
  });
});
