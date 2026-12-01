import request from "supertest";
import express from "express";
import UserRoute from "../src/routes/user.route.ts";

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

  it("normalizes email casing and returns the same signup response for existing and new accounts", async () => {
    prismaMock.user.findFirst
      .mockResolvedValueOnce({ id: 3 })
      .mockResolvedValueOnce(null);
    prismaMock.user.create.mockResolvedValue({ id: 4 });

    const duplicateResponse = await request(app).post("/users/signup").send({
      nombre: "Alumno",
      email: "  ALUMNO@Example.Org ",
      password: "hashed-password",
    });
    const newAccountResponse = await request(app).post("/users/signup").send({
      nombre: "Nuevo",
      email: "Nuevo@Example.Org",
      password: "hashed-password",
    });

    expect(duplicateResponse.statusCode).toBe(202);
    expect(duplicateResponse.body).toEqual(newAccountResponse.body);
    expect(prismaMock.user.findFirst).toHaveBeenNthCalledWith(1, {
      where: { email: { equals: "alumno@example.org", mode: "insensitive" } },
      select: { id: true },
    });
    expect(prismaMock.user.create.mock.calls[0][0].data.email).toBe("nuevo@example.org");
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
      examAttempt: { deleteMany: jest.fn() },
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
