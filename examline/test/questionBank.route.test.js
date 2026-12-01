import request from "supertest";
import express from "express";
import QuestionBankRoute from "../src/routes/questionBank.route.ts";

jest.mock("../src/middleware/auth", () => ({
  authenticateToken: (req, res, next) => {
    req.user = { userId: 4, rol: "professor" };
    next();
  },
}));

const prismaMock = {
  user: { findUnique: jest.fn() },
  questionBank: { findMany: jest.fn() },
};

const app = express();
app.use("/question-bank", QuestionBankRoute(prismaMock));

describe("question bank route dependency", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("uses the application Prisma client passed to the router", async () => {
    prismaMock.user.findUnique.mockResolvedValue({ id: 4, rol: "professor" });
    prismaMock.questionBank.findMany.mockResolvedValue([{ id: 12, texto: "Pregunta" }]);

    const response = await request(app).get("/question-bank");

    expect(response.statusCode).toBe(200);
    expect(response.body).toEqual([{ id: 12, texto: "Pregunta" }]);
    expect(prismaMock.user.findUnique).toHaveBeenCalledWith({ where: { id: 4 } });
  });
});
