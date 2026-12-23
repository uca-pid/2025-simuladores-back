import request from "supertest";
import express from "express";
import crypto from "crypto";
import ExamStartRoute from "../src/routes/seb.route.ts";
import {
  buildSEBXml,
  configKeyFromSEBXml,
  examenPideArchivos,
  getExamWindowSEBSettings,
  isValidSEBRequest,
  sebSettingsDesde,
} from "../src/services/sebConfig.service.ts";
import {
  generateSEBPreviewToken,
  generateToken,
  verifySEBPreviewToken,
} from "../src/utils/jwt.ts";
import { getExamForSEBPreview } from "../src/services/exam.service.ts";

jest.mock("../src/middleware/auth.ts", () => ({
  authenticateToken: (req, res, next) => {
    req.user = {
      userId: Number(req.get("x-test-user-id") || 7),
      email: "student@example.org",
      nombre: "Alumno",
      rol: "student",
    };
    next();
  },
  requireRole: () => (req, res, next) => next(),
  requireOwnership: () => (req, res, next) => next(),
}));

jest.mock("../src/services/sebConfig.service.ts", () => ({
  getExamWindowSEBSettings: jest.fn(),
  buildSEBXml: jest.fn(),
  configKeyFromSEBXml: jest.fn(),
  isValidSEBRequest: jest.fn(),
  sebSettingsDesde: jest.fn(),
  examenPideArchivos: jest.fn(),
}));

jest.mock("../src/utils/jwt.ts", () => ({
  generateSEBPreviewToken: jest.fn(),
  generateToken: jest.fn(),
  verifySEBPreviewToken: jest.fn(),
}));

jest.mock("../src/services/exam.service.ts", () => ({
  getExamForSEBPreview: jest.fn(),
}));

const prismaMock = {
  sEBConfigFile: {
    create: jest.fn(),
    deleteMany: jest.fn(),
    findUnique: jest.fn(),
  },
  sEBExchangeCode: {
    create: jest.fn(),
    deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
    findUnique: jest.fn(),
    updateMany: jest.fn(),
  },
  exam: { findUnique: jest.fn() },
  examWindow: { findUnique: jest.fn() },
  inscription: { findUnique: jest.fn() },
  user: { findUnique: jest.fn() },
};

const app = express();
app.use(express.json());
app.use("/exam-start", ExamStartRoute(prismaMock));
app.use((error, req, res, next) => {
  res.status(500).json({ errors: [{ message: "Something went wrong" }] });
});

const exchangeCode = "a".repeat(64);

function activeExchange(overrides = {}) {
  return {
    id: 33,
    codeHash: "hashed-code",
    configKey: "seb-config-key",
    userId: 7,
    examId: 12,
    examWindowId: 8,
    usedAt: null,
    expiresAt: new Date(Date.now() + 60_000),
    ...overrides,
  };
}

function exchangeRequest(code = exchangeCode, configKeyHash = "valid-hash") {
  let req = request(app).post("/exam-start/exchange");
  if (configKeyHash !== null) {
    req = req.set("X-SafeExamBrowser-ConfigKeyHash", configKeyHash);
  }
  return req.send({ code });
}

beforeEach(() => {
  jest.clearAllMocks();
  isValidSEBRequest.mockImplementation((req) => req.get("X-SafeExamBrowser-ConfigKeyHash") === "valid-hash");
  getExamWindowSEBSettings.mockResolvedValue({ quitUrl: "https://exam.example.org/quit" });
  buildSEBXml.mockReturnValue("<plist />");
  configKeyFromSEBXml.mockReturnValue("seb-config-key");
  sebSettingsDesde.mockReturnValue({ quitUrl: "https://exam.example.org/quit" });
  examenPideArchivos.mockResolvedValue(false);
  generateSEBPreviewToken.mockReturnValue("short-preview-token");
  generateToken.mockReturnValue("student-session-token");
  verifySEBPreviewToken.mockReturnValue(null);
  getExamForSEBPreview.mockResolvedValue({ id: 12, partes: [] });
  jest.spyOn(console, "warn").mockImplementation(() => {});
  jest.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe("SEB download and exchange error handling", () => {
  it("returns 404 and removes an expired SEB configuration file", async () => {
    prismaMock.sEBConfigFile.findUnique.mockResolvedValue({
      id: "expired-config",
      plist: "<plist />",
      expiresAt: new Date(Date.now() - 1),
    });

    const response = await request(app).get("/exam-start/file/expired-config.seb");

    expect(response.statusCode).toBe(404);
    expect(response.text).toMatch(/Archivo SEB vencido/);
    expect(prismaMock.sEBConfigFile.deleteMany).toHaveBeenCalledWith({
      where: { id: "expired-config", expiresAt: { lte: expect.any(Date) } },
    });
  });

  it("rejects invalid exam or window IDs before querying the database", async () => {
    const response = await request(app).post("/exam-start/download/not-an-id/0");

    expect(response.statusCode).toBe(400);
    expect(response.body.error).toMatch(/IDs de examen y ventana inválidos/);
    expect(prismaMock.exam.findUnique).not.toHaveBeenCalled();
  });

  it("returns 404 when the requested exam does not exist", async () => {
    prismaMock.exam.findUnique.mockResolvedValue(null);

    const response = await request(app).post("/exam-start/download/12/8");

    expect(response.statusCode).toBe(404);
    expect(response.body.error).toMatch(/Examen no encontrado/);
  });

  it("rejects a window belonging to a different exam", async () => {
    prismaMock.exam.findUnique.mockResolvedValue({ id: 12, tipo: "multiple_choice", partes: [] });
    prismaMock.examWindow.findUnique.mockResolvedValue({ id: 8, examId: 99 });

    const response = await request(app).post("/exam-start/download/12/8");

    expect(response.statusCode).toBe(403);
    expect(response.body.error).toMatch(/no corresponde/);
    expect(prismaMock.inscription.findUnique).not.toHaveBeenCalled();
  });

  it("does not build a .seb for a window without SEB", async () => {
    prismaMock.exam.findUnique.mockResolvedValue({ id: 12, tipo: "multiple_choice", partes: [] });
    prismaMock.examWindow.findUnique.mockResolvedValue({ id: 8, examId: 12, usaSEB: false });

    const response = await request(app).post("/exam-start/download/12/8");

    expect(response.statusCode).toBe(400);
    expect(response.body.error).toMatch(/no usa Safe Exam Browser/);
    expect(getExamWindowSEBSettings).not.toHaveBeenCalled();
  });

  it("rejects students without an active inscription", async () => {
    prismaMock.exam.findUnique.mockResolvedValue({ id: 12, tipo: "multiple_choice", partes: [] });
    prismaMock.examWindow.findUnique.mockResolvedValue({ id: 8, examId: 12, usaSEB: true });
    prismaMock.inscription.findUnique.mockResolvedValue({ cancelledAt: new Date() });

    const response = await request(app).post("/exam-start/download/12/8");

    expect(response.statusCode).toBe(403);
    expect(response.body.error).toMatch(/No estás inscrito/);
    expect(getExamWindowSEBSettings).not.toHaveBeenCalled();
  });

  it("returns a clear server error when the saved SEB configuration is missing", async () => {
    prismaMock.exam.findUnique.mockResolvedValue({ id: 12, tipo: "multiple_choice", partes: [] });
    prismaMock.examWindow.findUnique.mockResolvedValue({ id: 8, examId: 12, usaSEB: true });
    prismaMock.inscription.findUnique.mockResolvedValue({ cancelledAt: null });
    getExamWindowSEBSettings.mockResolvedValue(null);

    const response = await request(app).post("/exam-start/download/12/8");

    expect(response.statusCode).toBe(500);
    expect(response.body.error).toMatch(/configuración de SEB/);
  });

  it("la prueba en SEB permite subir archivos si el examen tiene preguntas de archivo adjunto", async () => {
    examenPideArchivos.mockResolvedValue(true);

    const response = await request(app)
      .post("/exam-start/test-download")
      .send({ examId: 12, sebAllowUploads: false });

    expect(response.statusCode).toBe(200);
    expect(examenPideArchivos).toHaveBeenCalledWith(prismaMock, 12);
    expect(sebSettingsDesde).toHaveBeenCalledWith(expect.objectContaining({ sebAllowUploads: true }));
  });

  it("uses sebs:// so SEB downloads the .seb over https when the backend is https", async () => {
    const backendUrlAnterior = process.env.BACKEND_URL;
    process.env.BACKEND_URL = "https://examline.example.org";
    const appHttps = express();
    appHttps.use(express.json());
    appHttps.use("/exam-start", ExamStartRoute(prismaMock));
    if (backendUrlAnterior === undefined) delete process.env.BACKEND_URL;
    else process.env.BACKEND_URL = backendUrlAnterior;
    prismaMock.exam.findUnique.mockResolvedValue({ id: 12, tipo: "multiple_choice", partes: [] });
    prismaMock.examWindow.findUnique.mockResolvedValue({ id: 8, examId: 12, usaSEB: true });
    prismaMock.inscription.findUnique.mockResolvedValue({ cancelledAt: null });

    const response = await request(appHttps).post("/exam-start/download/12/8");

    expect(response.statusCode).toBe(200);
    expect(response.body.sebUrl).toMatch(/^sebs:\/\/examline\.example\.org\/exam-start\/file\/.+\.seb$/);
    expect(response.body.fileUrl).toMatch(/^https:\/\/examline\.example\.org\//);
  });

  it("creates a one-time exchange code and returns both SEB links", async () => {
    prismaMock.exam.findUnique.mockResolvedValue({ id: 12, tipo: "multiple_choice", partes: [] });
    prismaMock.examWindow.findUnique.mockResolvedValue({ id: 8, examId: 12, usaSEB: true });
    prismaMock.inscription.findUnique.mockResolvedValue({ cancelledAt: null });

    const response = await request(app).post("/exam-start/download/12/8");

    expect(response.statusCode).toBe(200);
    expect(response.body.sebUrl).toMatch(/^seb:\/\//);
    expect(response.body.fileUrl).toMatch(/\/exam-start\/file\/.+\.seb$/);
    expect(prismaMock.sEBExchangeCode.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        configKey: "seb-config-key",
        userId: 7,
        examId: 12,
        examWindowId: 8,
        codeHash: expect.stringMatching(/^[a-f0-9]{64}$/),
      }),
    });
    expect(prismaMock.sEBExchangeCode.deleteMany).toHaveBeenCalledWith({
      where: { expiresAt: { lt: expect.any(Date) } },
    });
    expect(prismaMock.sEBConfigFile.create).toHaveBeenCalledTimes(1);
  });

  it("stores separate JWT-free configs with one-time codes tied to each student", async () => {
    prismaMock.exam.findUnique.mockResolvedValue({ id: 12, tipo: "multiple_choice", partes: [] });
    prismaMock.examWindow.findUnique.mockResolvedValue({ id: 8, examId: 12, usaSEB: true });
    prismaMock.inscription.findUnique.mockResolvedValue({ cancelledAt: null });
    buildSEBXml.mockImplementation(({ frontUrl }) => `<plist><startURL>${frontUrl}</startURL></plist>`);

    const first = await request(app)
      .post("/exam-start/download/12/8")
      .set("x-test-user-id", "7");
    const second = await request(app)
      .post("/exam-start/download/12/8")
      .set("x-test-user-id", "8");

    const [firstParams, secondParams] = buildSEBXml.mock.calls.map(([params]) => params);
    const [firstConfig, secondConfig] = prismaMock.sEBConfigFile.create.mock.calls.map(([call]) => call.data);

    expect(first.statusCode).toBe(200);
    expect(second.statusCode).toBe(200);
    expect(firstConfig.plist).toContain(firstParams.token);
    expect(secondConfig.plist).toContain(secondParams.token);
    expect(firstParams.token).toMatch(/^[a-f0-9]{64}$/);
    expect(secondParams.token).toMatch(/^[a-f0-9]{64}$/);
    expect(secondParams.token).not.toBe(firstParams.token);
    expect(firstConfig.plist).not.toMatch(/\beyJ[A-Za-z0-9_-]+\./);
    expect(secondConfig.plist).not.toMatch(/\beyJ[A-Za-z0-9_-]+\./);
    expect(generateToken).not.toHaveBeenCalled();
    expect(prismaMock.sEBExchangeCode.create).toHaveBeenNthCalledWith(1, {
      data: expect.objectContaining({
        userId: 7,
        codeHash: crypto.createHash("sha256").update(firstParams.token).digest("hex"),
      }),
    });
    expect(prismaMock.sEBExchangeCode.create).toHaveBeenNthCalledWith(2, {
      data: expect.objectContaining({
        userId: 8,
        codeHash: crypto.createHash("sha256").update(secondParams.token).digest("hex"),
      }),
    });
  });

  it("rejects missing and malformed exchange codes", async () => {
    const missingCode = await request(app).post("/exam-start/exchange").send({});
    const malformedCode = await request(app)
      .post("/exam-start/exchange")
      .send({ code: "not-a-session-code" });

    expect(missingCode.statusCode).toBe(400);
    expect(malformedCode.statusCode).toBe(400);
    expect(prismaMock.sEBExchangeCode.findUnique).not.toHaveBeenCalled();
  });

  it("returns the standard server error response when exchange storage fails", async () => {
    prismaMock.sEBExchangeCode.findUnique.mockRejectedValue(new Error("database unavailable"));

    const response = await exchangeRequest();

    expect(response.statusCode).toBe(500);
    expect(response.body).toEqual({ errors: [{ message: "Something went wrong" }] });
  });

  it("rejects unknown, expired, and already-used exchange codes", async () => {
    prismaMock.sEBExchangeCode.findUnique
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(activeExchange({ expiresAt: new Date(Date.now() - 1) }))
      .mockResolvedValueOnce(activeExchange({ usedAt: new Date() }));

    const unknown = await exchangeRequest();
    const expired = await exchangeRequest();
    const used = await exchangeRequest();

    expect(unknown.statusCode).toBe(403);
    expect(expired.statusCode).toBe(403);
    expect(used.statusCode).toBe(403);
    expect(prismaMock.sEBExchangeCode.updateMany).not.toHaveBeenCalled();
  });

  it("rejects missing or incorrect Safe Exam Browser configuration hashes", async () => {
    prismaMock.sEBExchangeCode.findUnique.mockResolvedValue(activeExchange());

    const missingHash = await exchangeRequest(exchangeCode, null);
    const incorrectHash = await exchangeRequest(exchangeCode, "wrong-hash");

    expect(missingHash.statusCode).toBe(403);
    expect(incorrectHash.statusCode).toBe(403);
    expect(missingHash.body.error).toMatch(/configuración de Safe Exam Browser/);
    expect(prismaMock.sEBExchangeCode.updateMany).not.toHaveBeenCalled();
  });

  it("rejects a code that loses the atomic one-time-use race", async () => {
    prismaMock.sEBExchangeCode.findUnique.mockResolvedValue(activeExchange());
    prismaMock.sEBExchangeCode.updateMany.mockResolvedValue({ count: 0 });

    const response = await exchangeRequest();

    expect(response.statusCode).toBe(409);
    expect(response.body.error).toMatch(/ya está siendo utilizado/);
    expect(prismaMock.user.findUnique).not.toHaveBeenCalled();
  });

  it("rejects removed or non-student accounts after consuming an exchange code", async () => {
    prismaMock.sEBExchangeCode.findUnique.mockResolvedValue(activeExchange());
    prismaMock.sEBExchangeCode.updateMany.mockResolvedValue({ count: 1 });
    prismaMock.user.findUnique.mockResolvedValueOnce(null).mockResolvedValueOnce({
      id: 7,
      email: "professor@example.org",
      nombre: "Profesor",
      rol: "professor",
    });

    const removedUser = await exchangeRequest();
    const wrongRole = await exchangeRequest();

    expect(removedUser.statusCode).toBe(403);
    expect(wrongRole.statusCode).toBe(403);
    expect(removedUser.body.error).toMatch(/Usuario no válido/);
    expect(wrongRole.body.error).toMatch(/Usuario no válido/);
    expect(prismaMock.inscription.findUnique).not.toHaveBeenCalled();
  });

  it("rejects an inscription cancelled after the SEB file was generated", async () => {
    prismaMock.sEBExchangeCode.findUnique.mockResolvedValue(activeExchange());
    prismaMock.sEBExchangeCode.updateMany.mockResolvedValue({ count: 1 });
    prismaMock.user.findUnique.mockResolvedValue({
      id: 7,
      email: "student@example.org",
      nombre: "Alumno",
      rol: "student",
    });
    prismaMock.inscription.findUnique.mockResolvedValue({ cancelledAt: new Date() });

    const response = await exchangeRequest();

    expect(response.statusCode).toBe(403);
    expect(response.body.error).toMatch(/inscripción ya no está activa/);
    expect(generateToken).not.toHaveBeenCalled();
  });

  it("exchanges a valid code for a student session and prevents caching", async () => {
    const user = {
      id: 7,
      email: "student@example.org",
      nombre: "Alumno",
      rol: "student",
    };
    prismaMock.sEBExchangeCode.findUnique.mockResolvedValue(activeExchange());
    prismaMock.sEBExchangeCode.updateMany.mockResolvedValue({ count: 1 });
    prismaMock.user.findUnique.mockResolvedValue(user);
    prismaMock.inscription.findUnique.mockResolvedValue({ cancelledAt: null });

    const response = await exchangeRequest();

    expect(response.statusCode).toBe(200);
    expect(response.headers["cache-control"]).toBe("no-store");
    expect(response.body).toEqual({ token: "student-session-token", user, quitUrl: "https://exam.example.org/quit" });
    expect(generateToken).toHaveBeenCalledWith(expect.objectContaining({
      userId: 7,
      sebExchangeCodeId: 33,
    }));
  });
});

describe("SEB preview error handling", () => {
  it("rejects missing tokens and malformed exam IDs without verifying a token", async () => {
    const missingToken = await request(app).get("/exam-start/preview/12");
    const invalidExamId = await request(app)
      .get("/exam-start/preview/not-an-id")
      .set("Authorization", "Bearer preview-token");

    expect(missingToken.statusCode).toBe(401);
    expect(invalidExamId.statusCode).toBe(401);
    expect(verifySEBPreviewToken).not.toHaveBeenCalled();
  });

  it("rejects an invalid or expired preview token", async () => {
    verifySEBPreviewToken.mockReturnValue(null);

    const response = await request(app)
      .get("/exam-start/preview/12")
      .set("Authorization", "Bearer expired-preview-token");

    expect(response.statusCode).toBe(401);
    expect(response.body.error).toMatch(/vista previa venció/);
    expect(getExamForSEBPreview).not.toHaveBeenCalled();
  });

  it("propagates preview authorization errors and reports service failures", async () => {
    verifySEBPreviewToken.mockReturnValue(7);
    getExamForSEBPreview.mockResolvedValueOnce({
      error: { status: 404, error: "Examen no disponible" },
    });
    const unavailableExam = await request(app)
      .get("/exam-start/preview/12")
      .set("Authorization", "Bearer valid-preview-token");

    getExamForSEBPreview.mockRejectedValueOnce(new Error("database unavailable"));
    const serviceFailure = await request(app)
      .get("/exam-start/preview/12")
      .set("Authorization", "Bearer valid-preview-token");

    expect(unavailableExam.statusCode).toBe(404);
    expect(unavailableExam.body.error).toBe("Examen no disponible");
    expect(serviceFailure.statusCode).toBe(500);
    expect(serviceFailure.body.error).toMatch(/No se pudo cargar/);
  });
});
