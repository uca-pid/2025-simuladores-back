import request from "supertest";
import express from "express";
import bcrypt from "bcryptjs";
import crypto from "crypto";
import UserRoute from "../src/routes/user.route.ts";
import { sendPasswordResetEmail } from "../src/utils/email.ts";

let mockAuthenticatedUser = { userId: 1, rol: "student" };

jest.mock("../src/middleware/auth.ts", () => ({
  authenticateToken: (req, res, next) => {
    req.user = mockAuthenticatedUser;
    next();
  },
  requireRole: () => (req, res, next) => next(),
}));

jest.mock("../src/middleware/rateLimit.ts", () => ({
  loginRateLimit: (req, res, next) => next(),
  signupRateLimit: (req, res, next) => next(),
  forgotPasswordRateLimit: (req, res, next) => next(),
}));

jest.mock("../src/utils/jwt.ts", () => ({
  generateToken: jest.fn(() => "test-session-token"),
  refreshToken: jest.fn(),
}));

jest.mock("../src/utils/email.ts", () => ({
  sendPasswordResetEmail: jest.fn(),
}));

const prismaMock = {
  user: {
    findUnique: jest.fn(),
    findFirst: jest.fn(),
    create: jest.fn(),
    update: jest.fn(),
    delete: jest.fn(),
  },
  examAttempt: { count: jest.fn() },
  examFile: { deleteMany: jest.fn() },
  examHistory: { deleteMany: jest.fn() },
  examWindow: { findMany: jest.fn(), deleteMany: jest.fn() },
  inscription: { deleteMany: jest.fn() },
  pregunta: { deleteMany: jest.fn() },
  examPart: { deleteMany: jest.fn() },
  exam: { deleteMany: jest.fn() },
  questionBank: { deleteMany: jest.fn() },
  $transaction: jest.fn(),
};

const app = express();
app.use(express.json());
app.use("/users", UserRoute(prismaMock));

describe("User routes", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockAuthenticatedUser = { userId: 1, rol: "student" };
  });

  it("matches /me before /:id and returns the authenticated user", async () => {
    prismaMock.user.findUnique.mockResolvedValue({
      id: 1,
      nombre: "Alumno",
      email: "alumno@example.org",
      rol: "student",
    });

    const response = await request(app).get("/users/me");

    expect(response.statusCode).toBe(200);
    expect(response.body.id).toBe(1);
    expect(prismaMock.user.findFirst).not.toHaveBeenCalled();
  });

  it("does not allow a professor to enumerate unrelated users", async () => {
    mockAuthenticatedUser = { userId: 9, rol: "professor" };
    prismaMock.user.findFirst.mockResolvedValue(null);

    const response = await request(app).get("/users/12");

    expect(response.statusCode).toBe(404);
    expect(prismaMock.user.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        id: 12,
        OR: expect.arrayContaining([
          { id: 9 },
          expect.objectContaining({ inscripciones: expect.any(Object) }),
        ]),
      }),
    }));
  });

  it("rechaza un nombre que no es texto al actualizar el perfil", async () => {
    mockAuthenticatedUser = { userId: 5, rol: "student" };

    const response = await request(app).put("/users/5").send({ nombre: { set: "x" } });

    expect(response.statusCode).toBe(400);
    expect(prismaMock.user.update).not.toHaveBeenCalled();
  });

  it("normalizes email casing and returns the same signup response for existing and new accounts", async () => {
    prismaMock.user.findFirst
      .mockResolvedValueOnce({ id: 3 })
      .mockResolvedValueOnce(null);
    prismaMock.user.create.mockResolvedValue({ id: 4 });

    const duplicateResponse = await request(app).post("/users/signup").send({
      nombre: "Alumno",
      email: "  ALUMNO@Example.Org ",
      password: "StrongPassword1!",
    });
    const newAccountResponse = await request(app).post("/users/signup").send({
      nombre: "Nuevo",
      email: "Nuevo@Example.Org",
      password: "StrongPassword1!",
    });

    expect(duplicateResponse.statusCode).toBe(202);
    expect(duplicateResponse.body).toEqual(newAccountResponse.body);
    expect(prismaMock.user.findFirst).toHaveBeenNthCalledWith(1, {
      where: { email: { equals: "alumno@example.org", mode: "insensitive" } },
      select: { id: true },
    });
    expect(prismaMock.user.create.mock.calls[0][0].data.email).toBe("nuevo@example.org");
    await expect(bcrypt.compare(
      "StrongPassword1!",
      prismaMock.user.create.mock.calls[0][0].data.password
    )).resolves.toBe(true);
  });

  it("hashes the password on signup even when the email is already registered (#98)", async () => {
    const hashSpy = jest.spyOn(bcrypt, "hash");
    prismaMock.user.findFirst.mockResolvedValue({ id: 3 });

    const response = await request(app).post("/users/signup").send({
      nombre: "Alumno",
      email: "alumno@example.org",
      password: "StrongPassword1!",
    });

    expect(response.statusCode).toBe(202);
    expect(hashSpy).toHaveBeenCalledWith("StrongPassword1!", expect.anything());
    expect(prismaMock.user.create).not.toHaveBeenCalled();
    hashSpy.mockRestore();
  });

  it("stores the email in lowercase so the unique index also stops a simultaneous signup with other casing (#98)", async () => {
    prismaMock.user.findFirst.mockResolvedValue(null);
    // Otro registro con el mismo email ganó la carrera entre la búsqueda y el create
    prismaMock.user.create.mockRejectedValue(Object.assign(new Error("Unique constraint failed"), { code: "P2002" }));

    const response = await request(app).post("/users/signup").send({
      nombre: "Alumno",
      email: "  Alumno@Example.ORG ",
      password: "StrongPassword1!",
    });

    expect(response.statusCode).toBe(202);
    expect(prismaMock.user.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ email: "alumno@example.org" }),
    });
  });

  it("rejects weak passwords on the server before creating an account", async () => {
    const response = await request(app).post("/users/signup").send({
      nombre: "Alumno",
      email: "alumno@example.org",
      password: "short",
    });

    expect(response.statusCode).toBe(400);
    expect(response.body.error).toMatch(/al menos 8 caracteres/);
    expect(prismaMock.user.create).not.toHaveBeenCalled();
  });

  it("normalizes email lookup for login and password recovery", async () => {
    prismaMock.user.findFirst.mockResolvedValue(null);

    const loginResponse = await request(app).post("/users/login").send({
      email: "  ALUMNO@Example.Org ",
      password: "wrong-password",
    });
    const recoveryResponse = await request(app).post("/users/forgot-password").send({
      email: " ALUMNO@Example.Org ",
    });

    expect(loginResponse.statusCode).toBe(401);
    expect(prismaMock.user.findFirst).toHaveBeenNthCalledWith(1, {
      where: { email: { equals: "alumno@example.org", mode: "insensitive" } },
    });
    expect(prismaMock.user.findFirst).toHaveBeenNthCalledWith(2, {
      where: { email: { equals: "alumno@example.org", mode: "insensitive" } },
    });
    expect(recoveryResponse.statusCode).toBe(200);
  });

  it("answers a login without a text email as a client error, not 500 (#67)", async () => {
    const missingEmail = await request(app).post("/users/login").send({ password: "wrong-password" });
    const objectEmail = await request(app).post("/users/login").send({
      email: { contains: "@" },
      password: "wrong-password",
    });

    expect(missingEmail.statusCode).toBe(401);
    expect(objectEmail.statusCode).toBe(401);
    expect(prismaMock.user.findFirst).not.toHaveBeenCalled();
  });

  it("stores only a reset-token hash and accepts the original token once", async () => {
    prismaMock.user.findFirst.mockResolvedValue({
      id: 5,
      email: "alumno@example.org",
      nombre: "Alumno",
    });
    prismaMock.user.findUnique
      .mockResolvedValueOnce({ id: 5, email: "alumno@example.org", resetTokenExpiry: new Date(Date.now() + 60_000) })
      .mockResolvedValueOnce(null);

    const recoveryResponse = await request(app)
      .post("/users/forgot-password")
      .send({ email: "alumno@example.org" });
    const resetToken = sendPasswordResetEmail.mock.calls[0][2];
    const resetTokenHash = crypto.createHash("sha256").update(resetToken).digest("hex");
    const resetResponse = await request(app)
      .post(`/users/reset-password/${resetToken}`)
      .send({ password: "NewPassword1!", email: "alumno@example.org" });
    const reusedTokenResponse = await request(app)
      .post(`/users/reset-password/${resetToken}`)
      .send({ password: "NewPassword1!", email: "alumno@example.org" });

    expect(recoveryResponse.statusCode).toBe(200);
    expect(prismaMock.user.update.mock.calls[0][0].data.resetToken).toMatch(/^[a-f0-9]{64}$/);
    expect(prismaMock.user.update.mock.calls[0][0].data.resetToken).not.toBe(resetToken);
    expect(sendPasswordResetEmail).toHaveBeenCalledWith(
      "alumno@example.org",
      "Alumno",
      resetToken
    );
    expect(prismaMock.user.findUnique).toHaveBeenCalledWith({ where: { resetToken: resetTokenHash } });
    expect(resetResponse.statusCode).toBe(200);
    expect(reusedTokenResponse.statusCode).toBe(400);
    await expect(bcrypt.compare(
      "NewPassword1!",
      prismaMock.user.update.mock.calls[1][0].data.password
    )).resolves.toBe(true);
  });

  it("increments tokenVersion on password reset so old sessions stop working (#94)", async () => {
    prismaMock.user.findUnique.mockResolvedValueOnce({
      id: 5,
      email: "alumno@example.org",
      resetTokenExpiry: new Date(Date.now() + 60_000),
    });

    const response = await request(app)
      .post(`/users/reset-password/${"a".repeat(64)}`)
      .send({ password: "NewPassword1!", email: "alumno@example.org" });

    expect(response.statusCode).toBe(200);
    expect(prismaMock.user.update).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: 5 },
      data: expect.objectContaining({ tokenVersion: { increment: 1 } }),
    }));
  });

  it("accepts raw passwords from the new client and upgrades legacy client-hashed credentials", async () => {
    const email = "alumno@example.org";
    const plainPassword = "LegacyPassword1!";
    const legacyPassword = crypto.createHash("sha256")
      .update(`${plainPassword}${email}`)
      .digest("hex");
    prismaMock.user.findFirst.mockResolvedValue({
      id: 6,
      email,
      nombre: "Alumno",
      rol: "student",
      password: await bcrypt.hash(legacyPassword, 10),
    });

    const response = await request(app).post("/users/login").send({
      email,
      password: plainPassword,
    });

    expect(response.statusCode).toBe(200);
    await expect(bcrypt.compare(
      plainPassword,
      prismaMock.user.update.mock.calls[0][0].data.password
    )).resolves.toBe(true);
  });

  it("changing the password from the profile closes other sessions and returns a new token for this one", async () => {
    mockAuthenticatedUser = { userId: 5, rol: "student", sesionDesde: 1700000000 };
    prismaMock.user.findUnique.mockResolvedValue({
      id: 5,
      email: "alumno@example.org",
      nombre: "Alumno",
      rol: "student",
      password: await bcrypt.hash("OldPassword1!", 10),
    });
    prismaMock.user.update.mockResolvedValue({
      id: 5, nombre: "Alumno", email: "alumno@example.org", rol: "student", tokenVersion: 3,
    });
    const { generateToken } = jest.requireMock("../src/utils/jwt.ts");

    const response = await request(app).put("/users/5").send({
      password: "NewPassword1!",
      currentPassword: "OldPassword1!",
    });

    expect(response.statusCode).toBe(200);
    expect(prismaMock.user.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ tokenVersion: { increment: 1 } }),
    }));
    expect(generateToken).toHaveBeenCalledWith(expect.objectContaining({ userId: 5, tokenVersion: 3, sesionDesde: 1700000000 }));
    expect(response.body.token).toBe("test-session-token");
    expect(response.body).not.toHaveProperty("tokenVersion");
  });

  it("blocks account deletion when a professor's exams contain student attempts", async () => {
    const tx = {
      user: {
        findUnique: jest.fn().mockResolvedValue({
          id: 1,
          nombre: "Profesor",
          rol: "professor",
          exams: [{ id: 10 }],
        }),
        delete: jest.fn(),
      },
      examAttempt: { count: jest.fn().mockResolvedValue(1), deleteMany: jest.fn() },
    };
    prismaMock.$transaction.mockImplementation(callback => callback(tx));

    const response = await request(app).delete("/users/1");

    expect(response.statusCode).toBe(409);
    expect(tx.examAttempt.deleteMany).not.toHaveBeenCalled();
    expect(tx.user.delete).not.toHaveBeenCalled();
  });

  it("blocks deleting a student account that already took exams, so attempts and grades stay on record", async () => {
    const tx = {
      user: {
        findUnique: jest.fn().mockResolvedValue({ id: 1, nombre: "Alumno", rol: "student", exams: [] }),
        delete: jest.fn(),
      },
      examAttempt: { count: jest.fn().mockResolvedValue(2), deleteMany: jest.fn() },
    };
    prismaMock.$transaction.mockImplementation(callback => callback(tx));

    const response = await request(app).delete("/users/1");

    expect(response.statusCode).toBe(409);
    expect(response.body.error).toMatch(/exámenes rendidos/);
    expect(tx.examAttempt.count).toHaveBeenCalledWith({ where: { userId: 1 } });
    expect(tx.examAttempt.deleteMany).not.toHaveBeenCalled();
    expect(tx.user.delete).not.toHaveBeenCalled();
  });

  it("performs permitted account cleanup inside one Prisma transaction", async () => {
    const tx = {
      user: {
        findUnique: jest.fn().mockResolvedValue({
          id: 1,
          nombre: "Alumno",
          rol: "student",
          exams: [],
        }),
        delete: jest.fn(),
      },
      examFile: { deleteMany: jest.fn() },
      examAttempt: { count: jest.fn().mockResolvedValue(0), deleteMany: jest.fn() },
      examHistory: { deleteMany: jest.fn() },
      inscription: { deleteMany: jest.fn() },
      questionBank: { deleteMany: jest.fn() },
    };
    prismaMock.$transaction.mockImplementation(callback => callback(tx));

    const response = await request(app).delete("/users/1");

    expect(response.statusCode).toBe(200);
    expect(prismaMock.$transaction).toHaveBeenCalledTimes(1);
    expect(tx.examAttempt.deleteMany).toHaveBeenCalledWith({ where: { userId: 1 } });
    expect(tx.user.delete).toHaveBeenCalledWith({ where: { id: 1 } });
    expect(prismaMock.user.delete).not.toHaveBeenCalled();
  });
});
