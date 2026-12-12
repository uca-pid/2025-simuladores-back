// test/examWindow.test.js
import request from "supertest";
import express from "express";
import ExamWindowRoute from "../src/routes/examWindow.route";
import { finalizarIntentosDeVentanaVencida } from "../src/services/examWindow.service.ts";

jest.mock("../src/services/examWindow.service.ts", () => ({
  ...jest.requireActual("../src/services/examWindow.service.ts"),
  finalizarIntentosDeVentanaVencida: jest.fn(),
}));

jest.mock("../src/middleware/auth.ts", () => ({
  authenticateToken: (req, res, next) => {
    req.user = { userId: 2, rol: "professor" };
    next();
  },
  requireRole: () => (req, res, next) => next(),
}));

const prismaMock = {
  exam: {
    update: jest.fn(),
  },
  examWindow: {
    findFirst: jest.fn(),
    update: jest.fn(),
    updateMany: jest.fn(),
  },
  examAttempt: {
    count: jest.fn(),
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

describe("PUT /exam-windows/:id", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    prismaMock.examWindow.findFirst.mockResolvedValue({ id: 7, examId: 3, estado: "en_curso", exam: { usaSEB: false } });
    prismaMock.examWindow.update.mockResolvedValue({ id: 7, estado: "finalizada" });
  });

  it("finaliza los intentos en curso al pasar la ventana a finalizada, sin esperar la corrección (#97)", async () => {
    // Una corrección que no termina nunca no puede dejar colgado el pedido
    finalizarIntentosDeVentanaVencida.mockReturnValue(new Promise(() => {}));

    const res = await request(app).put("/exam-windows/7").send({ estado: "finalizada" });

    expect(res.statusCode).toBe(200);
    expect(finalizarIntentosDeVentanaVencida).toHaveBeenCalledWith(prismaMock, 7);
  });

  it("no finaliza intentos si no cambia el estado", async () => {
    const res = await request(app).put("/exam-windows/7").send({ nombre: "Turno tarde" });

    expect(res.statusCode).toBe(200);
    expect(finalizarIntentosDeVentanaVencida).not.toHaveBeenCalled();
  });
});

describe("POST /exam-windows/:id/cerrar", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    prismaMock.examWindow.findFirst.mockResolvedValue({ id: 7, estado: "en_curso" });
    prismaMock.examWindow.update.mockResolvedValue({ id: 7, estado: "finalizada" });
    prismaMock.examAttempt.count.mockResolvedValue(40);
    finalizarIntentosDeVentanaVencida.mockReturnValue(new Promise(() => {}));
  });

  it("cierra el examen y responde sin esperar la corrección de los intentos en curso (#97)", async () => {
    const res = await request(app).post("/exam-windows/7/cerrar");

    expect(res.statusCode).toBe(200);
    expect(res.body.total).toBe(40);
    expect(res.body.message).toMatch(/corrigiendo 40 intentos/);
    expect(prismaMock.examWindow.update).toHaveBeenCalledWith({ where: { id: 7 }, data: { estado: "finalizada" } });
    expect(finalizarIntentosDeVentanaVencida).toHaveBeenCalledWith(prismaMock, 7);
  });

  it("no cuenta a los alumnos dados de baja como intentos en corrección", async () => {
    await request(app).post("/exam-windows/7/cerrar");

    expect(prismaMock.examAttempt.count).toHaveBeenCalledWith({
      where: {
        examWindowId: 7,
        estado: "en_progreso",
        user: { inscripciones: { some: { examWindowId: 7, cancelledAt: null } } },
      },
    });
  });
});
