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

describe("SEB enforcement for student attempt checks", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("rejects checking an SEB-protected window without an exchange session and config hash", async () => {
    prismaMock.exam.findUnique.mockResolvedValue({ usaSEB: true });
    prismaMock.examWindow.findUnique.mockResolvedValue({
      id: 9,
      examId: 42,
      usaSEB: true,
    });

    const response = await request(app).get("/exam-attempts/check/42?windowId=9");

    expect(response.statusCode).toBe(403);
    expect(response.body.error).toMatch(/Safe Exam Browser/);
    expect(prismaMock.examAttempt.findFirst).not.toHaveBeenCalled();
  });
});
