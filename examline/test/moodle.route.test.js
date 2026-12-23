import request from "supertest";
import express from "express";
import MoodleService from "../src/services/moodle.service.ts";
import MoodleRoute from "../src/routes/moodle.route.ts";
import { decryptMoodleToken, isEncryptedMoodleToken } from "../src/utils/moodleToken.ts";

jest.mock("../src/middleware/auth.ts", () => ({
  authenticateToken: (req, res, next) => {
    req.user = { userId: 1, rol: "professor" };
    next();
  },
  requireRole: () => (req, res, next) => next(),
}));

describe("Moodle routes", () => {
  const prismaMock = {
    examWindow: {
      findUnique: jest.fn(),
      update: jest.fn(),
    },
  };

  const createApp = () => {
    const app = express();
    app.use(express.json());
    app.use("/moodle", MoodleRoute(prismaMock));
    return app;
  };

  beforeEach(() => {
    jest.clearAllMocks();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("does not return internal connection details from assignment failures", async () => {
    jest.spyOn(MoodleService.prototype, "getCourseAssignments")
      .mockRejectedValue(new Error("connect ECONNREFUSED 10.0.0.5:8080"));
    jest.spyOn(MoodleService.prototype, "getCourseContents")
      .mockRejectedValue(new Error("connect ECONNREFUSED 10.0.0.5:8080"));
    jest.spyOn(console, "error").mockImplementation(() => {});

    const res = await request(createApp())
      .post("/moodle/courses/1/assignments")
      .send({ moodleUrl: "https://moodle.example.org", moodleToken: "test" });

    expect(res.statusCode).toBe(500);
    expect(res.body).toEqual({ error: "Error obteniendo tareas del curso" });
  });

  it("preserves and encrypts the saved Moodle token when the config form sends it blank", async () => {
    const existingWindow = {
      id: 3,
      moodleUrl: "https://moodle.example.org",
      moodleToken: "legacy-plaintext-token",
      moodleCourseId: 5,
      moodleActivityId: 7,
      moodleSyncEnabled: true,
      exam: { profesorId: 1 },
    };
    prismaMock.examWindow.findUnique.mockResolvedValue(existingWindow);
    prismaMock.examWindow.update.mockImplementation(({ data }) =>
      Promise.resolve({ ...existingWindow, ...data })
    );
    jest.spyOn(MoodleService.prototype, "verifyMoodleConnection")
      .mockResolvedValue({ success: true });

    const response = await request(createApp())
      .put("/moodle/exam-windows/3/config")
      .send({
        moodleUrl: existingWindow.moodleUrl,
        moodleToken: "",
        moodleCourseId: 5,
        moodleActivityId: 7,
        moodleSyncEnabled: true,
      });

    const savedToken = prismaMock.examWindow.update.mock.calls[0][0].data.moodleToken;
    expect(response.statusCode).toBe(200);
    expect(isEncryptedMoodleToken(savedToken)).toBe(true);
    expect(decryptMoodleToken(savedToken)).toBe("legacy-plaintext-token");
    expect(response.body.window).not.toHaveProperty("moodleToken");
    expect(response.body.window.moodleTokenConfigured).toBe(true);
    expect(MoodleService.prototype.verifyMoodleConnection).toHaveBeenCalledWith({
      moodleUrl: existingWindow.moodleUrl,
      wsToken: "legacy-plaintext-token",
    });
  });

  describe("POST /moodle/exam-windows/:windowId/sync-grades", () => {
    const ventana = (extra) => ({
      id: 3,
      examId: 1,
      moodleUrl: "https://moodle.example.org",
      moodleToken: "legacy-plaintext-token",
      moodleActivityId: 7,
      notasPublicadas: true,
      exam: { profesorId: 1 },
      intentos: [],
      ...extra,
    });

    it("no manda nada a Moodle si las notas todavía no se publicaron", async () => {
      prismaMock.examWindow.findUnique.mockResolvedValue(ventana({ notasPublicadas: false }));
      const envio = jest.spyOn(MoodleService.prototype, "sendBulkGrades");

      const res = await request(createApp()).post("/moodle/exam-windows/3/sync-grades");

      expect(res.statusCode).toBe(409);
      expect(res.body.error).toMatch(/Publicá las notas/);
      expect(envio).not.toHaveBeenCalled();
    });

    it("manda la nota del profesor sólo de los inscriptos que siguen en la ventana", async () => {
      prismaMock.examWindow.findUnique.mockResolvedValue(ventana({
        intentos: [{ puntaje: null, calificacionManual: 85, user: { email: "manual@example.org" } }],
      }));
      prismaMock.examWindow.update.mockResolvedValue({});
      const envio = jest.spyOn(MoodleService.prototype, "sendBulkGrades")
        .mockResolvedValue([{ success: true }]);

      const res = await request(createApp()).post("/moodle/exam-windows/3/sync-grades");

      expect(res.statusCode).toBe(200);
      const filtro = prismaMock.examWindow.findUnique.mock.calls[1][0].include.intentos.where;
      expect(filtro.calificacionManual).toEqual({ not: null });
      expect(filtro).not.toHaveProperty("puntaje");
      expect(filtro.user).toEqual({ inscripciones: { some: { examWindowId: 3, cancelledAt: null } } });
      expect(envio.mock.calls[0][2]).toEqual([
        { studentId: "", studentEmail: "manual@example.org", grade: 85 },
      ]);
    });
  });
});
