// test/examWindow.test.js
import request from "supertest";
import express from "express";
import ExamWindowRoute from "../src/routes/examWindow.route";

jest.mock("../src/middleware/auth.ts", () => ({
  authenticateToken: (req, res, next) => {
    req.user = { userId: 2, rol: "professor" };
    next();
  },
  requireRole: () => (req, res, next) => next(),
}));

const prismaMock = {
  examWindow: {
    findFirst: jest.fn(),
    updateMany: jest.fn(),
  },
};

const app = express();
app.use(express.json());
app.use("/exam-windows", ExamWindowRoute(prismaMock));

describe("POST /exam-windows/:id/habilitar-parte", () => {
  const ventana = { id: 7, modoAvanceParte: "manual", partesHabilitadas: 1, exam: { _count: { partes: 3 } } };

  beforeEach(() => {
    jest.clearAllMocks();
    prismaMock.examWindow.findFirst.mockResolvedValue(ventana);
  });

  it("habilita la siguiente parte solo si nadie la cambió en el medio", async () => {
    prismaMock.examWindow.updateMany.mockResolvedValue({ count: 1 });

    const res = await request(app).post("/exam-windows/7/habilitar-parte");

    expect(res.statusCode).toBe(200);
    expect(res.body.partesHabilitadas).toBe(2);
    expect(prismaMock.examWindow.updateMany).toHaveBeenCalledWith({
      where: { id: 7, partesHabilitadas: 1 },
      data: { partesHabilitadas: 2 },
    });
  });

  it("si otro pedido ya la habilitó (doble clic), no habilita otra parte", async () => {
    prismaMock.examWindow.updateMany.mockResolvedValue({ count: 0 });

    const res = await request(app).post("/exam-windows/7/habilitar-parte");

    expect(res.statusCode).toBe(409);
  });
});
