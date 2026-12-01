import request from "supertest";
import express from "express";
import ExamStartRoute from "../src/routes/seb.route.ts";

const app = express();
app.use(express.json());
app.use("/exam-start", ExamStartRoute({}));

beforeEach(() => {
  jest.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe("SEB download authentication errors", () => {
  it.each([
    ["/exam-start/download/12/8", { examId: undefined }],
    ["/exam-start/test-download", { examId: 12 }],
  ])("returns 401 for %s when the session token is missing", async (path, body) => {
    let req = request(app).post(path);
    if (body.examId !== undefined) req = req.send(body);
    const response = await req;

    expect(response.statusCode).toBe(401);
    expect(response.body).toEqual({
      error: "Token de acceso requerido",
      code: "NO_TOKEN",
    });
  });

  it("returns 403 when the student session token is invalid or expired", async () => {
    const response = await request(app)
      .post("/exam-start/download/12/8")
      .set("Authorization", "Bearer invalid-or-expired-token");

    expect(response.statusCode).toBe(403);
    expect(response.body).toEqual({
      error: "Token inválido o expirado",
      code: "INVALID_TOKEN",
    });
  });
});
