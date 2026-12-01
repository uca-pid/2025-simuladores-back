import request from "supertest";
import express from "express";
import ExamWindowRoute from "../src/routes/examWindow.route.ts";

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
    update: jest.fn(),
  },
  examWindow: {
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

  it("synchronizes the exam and its windows when SEB changes without a part-mode update", async () => {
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
      data: { usaSEB: true },
    });
    expect(response.body.usaSEB).toBe(true);
    expect(response.body.sebQuitPassword).toHaveLength(32);
    expect(response.body.sebSettingsPassword).toHaveLength(32);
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
});
