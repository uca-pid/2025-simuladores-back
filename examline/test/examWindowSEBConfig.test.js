import request from "supertest";
import express from "express";
import ExamWindowRoute from "../src/routes/examWindow.route.ts";
import { parseLocalDate } from "../src/services/examWindow.service.ts";

jest.mock("../src/services/examWindow.service.ts", () => ({
  parseLocalDate: jest.fn(),
  parseFiltroFecha: jest.fn(),
  updateWindowStatuses: jest.fn(),
  startMillisecondSystem: jest.fn(),
  generateUniqueExamWindowCode: jest.fn(),
  generateCodigoParte: jest.fn(),
}));

jest.mock("../src/middleware/auth.ts", () => ({
  authenticateToken: (req, res, next) => {
    req.user = { userId: 7, rol: "professor" };
    next();
  },
  requireRole: () => (req, res, next) => next(),
}));

const prismaMock = {
  exam: {
    findFirst: jest.fn(),
    update: jest.fn(),
  },
  examWindow: {
    create: jest.fn(),
    findFirst: jest.fn(),
    update: jest.fn(),
    updateMany: jest.fn(),
  },
};

const app = express();
app.use(express.json());
app.use("/exam-windows", ExamWindowRoute(prismaMock));

describe("SEB settings synchronization", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    prismaMock.examWindow.findFirst.mockResolvedValue({
      id: 4,
      examId: 10,
      usaSEB: false,
      sebQuitUrl: "",
      sebQuitPassword: "",
      sebSettingsPassword: "",
      exam: { usaSEB: false },
    });
    prismaMock.exam.update.mockResolvedValue({});
    prismaMock.examWindow.updateMany.mockResolvedValue({ count: 1 });
    prismaMock.examWindow.update.mockImplementation(({ data }) => Promise.resolve({
      id: 4,
      ...data,
    }));
  });

  it("enables SEB only on the edited window and keeps the others as they were", async () => {
    const response = await request(app)
      .put("/exam-windows/4")
      .send({ usaSEB: true });

    expect(response.statusCode).toBe(200);
    expect(prismaMock.exam.update).toHaveBeenCalledWith({
      where: { id: 10 },
      data: { usaSEB: true },
    });
    expect(prismaMock.examWindow.updateMany).toHaveBeenCalledWith({
      where: { examId: 10 },
      data: {},
    });
    expect(response.body.usaSEB).toBe(true);
    expect(response.body.sebQuitPassword).toHaveLength(32);
    expect(response.body.sebSettingsPassword).toHaveLength(32);
  });

  it("keeps SEB of the edited window when the request does not send usaSEB", async () => {
    prismaMock.examWindow.findFirst.mockResolvedValueOnce({
      id: 4,
      examId: 10,
      usaSEB: false,
      sebQuitUrl: "",
      sebQuitPassword: "",
      sebSettingsPassword: "",
      exam: { usaSEB: true },
    });

    const response = await request(app)
      .put("/exam-windows/4")
      .send({ nombre: "Recuperatorio" });

    expect(response.statusCode).toBe(200);
    expect(response.body.usaSEB).toBe(false);
    expect(response.body).not.toHaveProperty("sebQuitPassword");
  });

  it("repairs legacy weak exit and settings passwords when SEB is enabled", async () => {
    prismaMock.examWindow.findFirst.mockResolvedValueOnce({
      id: 4,
      examId: 10,
      usaSEB: false,
      sebQuitUrl: "",
      sebQuitPassword: "12345",
      sebSettingsPassword: "12345",
      exam: { usaSEB: false },
    });

    const response = await request(app)
      .put("/exam-windows/4")
      .send({ usaSEB: true });

    expect(response.statusCode).toBe(200);
    expect(response.body.sebQuitPassword).not.toBe("12345");
    expect(response.body.sebSettingsPassword).not.toBe("12345");
  });

  it("rejects malformed duration and unsupported states before updating records", async () => {
    const invalidDuration = await request(app)
      .put("/exam-windows/4")
      .send({ duracion: "abc" });
    const invalidState = await request(app)
      .put("/exam-windows/4")
      .send({ estado: "estado-inexistente" });
    const invalidBoolean = await request(app)
      .put("/exam-windows/4")
      .send({ usaSEB: "false" });

    expect(invalidDuration.statusCode).toBe(400);
    expect(invalidState.statusCode).toBe(400);
    expect(invalidBoolean.statusCode).toBe(400);
    expect(prismaMock.examWindow.findFirst).not.toHaveBeenCalled();
    expect(prismaMock.exam.update).not.toHaveBeenCalled();
    expect(prismaMock.examWindow.updateMany).not.toHaveBeenCalled();
  });

  it("does not allow reopening a finalized exam window", async () => {
    prismaMock.examWindow.findFirst.mockResolvedValueOnce({
      id: 4,
      examId: 10,
      usaSEB: false,
      estado: "finalizada",
      sebQuitUrl: "",
      sebQuitPassword: "",
      sebSettingsPassword: "",
      exam: { usaSEB: false },
    });

    const response = await request(app)
      .put("/exam-windows/4")
      .send({ estado: "en_curso" });

    expect(response.statusCode).toBe(400);
    expect(response.body.error).toMatch(/Transición/);
    expect(prismaMock.exam.update).not.toHaveBeenCalled();
  });

  it("rejects malformed types when creating a window before changing the exam", async () => {
    const invalidId = await request(app)
      .post("/exam-windows")
      .send({
        examId: "10abc",
        modalidad: "remoto",
        cupoMaximo: 20,
        sinTiempo: true,
      });
    const invalidBoolean = await request(app)
      .post("/exam-windows")
      .send({
        examId: 10,
        modalidad: "remoto",
        cupoMaximo: 20,
        sinTiempo: true,
        usaSEB: "false",
      });

    expect(invalidId.statusCode).toBe(400);
    expect(invalidBoolean.statusCode).toBe(400);
    expect(prismaMock.exam.findFirst).not.toHaveBeenCalled();
    expect(prismaMock.exam.update).not.toHaveBeenCalled();
  });

  it("rejects an invalid start date before changing the exam", async () => {
    prismaMock.exam.findFirst.mockResolvedValue({ id: 10 });
    parseLocalDate.mockReturnValue(new Date(Number.NaN));

    const response = await request(app)
      .post("/exam-windows")
      .send({
        examId: 10,
        fechaInicio: "invalid-date",
        duracion: 60,
        modalidad: "remoto",
        cupoMaximo: 20,
      });

    expect(response.statusCode).toBe(400);
    expect(prismaMock.exam.update).not.toHaveBeenCalled();
  });
});
