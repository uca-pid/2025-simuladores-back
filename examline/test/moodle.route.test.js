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
});
