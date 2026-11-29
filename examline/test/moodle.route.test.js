import request from "supertest";
import express from "express";
import MoodleService from "../src/services/moodle.service.ts";
import MoodleRoute from "../src/routes/moodle.route.ts";

jest.mock("../src/middleware/auth.ts", () => ({
  authenticateToken: (req, res, next) => {
    req.user = { userId: 1, rol: "professor" };
    next();
  },
  requireRole: () => (req, res, next) => next(),
}));

describe("Moodle routes", () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("does not return internal connection details from assignment failures", async () => {
    jest.spyOn(MoodleService.prototype, "getCourseAssignments")
      .mockRejectedValue(new Error("connect ECONNREFUSED 10.0.0.5:8080"));
    jest.spyOn(MoodleService.prototype, "getCourseContents")
      .mockRejectedValue(new Error("connect ECONNREFUSED 10.0.0.5:8080"));
    jest.spyOn(console, "error").mockImplementation(() => {});

    const app = express();
    app.use("/moodle", MoodleRoute({}));

    const res = await request(app).get(
      "/moodle/courses/1/assignments?moodleUrl=https%3A%2F%2Fmoodle.example.org&moodleToken=test"
    );

    expect(res.statusCode).toBe(500);
    expect(res.body).toEqual({ error: "Error obteniendo tareas del curso" });
  });
});
