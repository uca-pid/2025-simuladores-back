// test/examFiles.test.js
import request from "supertest";
import express from "express";
import ExamFilesRoute from "../src/routes/examFiles.route";
import { MAX_ARCHIVOS_POR_EXAMEN, MAX_BYTES_CONTENIDO_ARCHIVO } from "../src/services/examFiles.service";

// Mock PrismaClient
const prismaMock = {
  inscription: { findFirst: jest.fn() },
  examFile: {
    findMany: jest.fn(), findFirst: jest.fn(), create: jest.fn(), update: jest.fn(), upsert: jest.fn(),
    delete: jest.fn(), count: jest.fn(), deleteMany: jest.fn(), createMany: jest.fn(),
  },
  exam: { findUnique: jest.fn() },
  examWindow: { findFirst: jest.fn(), findUnique: jest.fn() },
  examAttempt: { findFirst: jest.fn() },
  examTimeExtension: { findMany: jest.fn() },
  $executeRaw: jest.fn(),
  $transaction: jest.fn((fn) => fn(prismaMock)),
};

// Intento del alumno en una parte de programación en curso, con la ventana abierta
const ahora = Date.now();
const ventanaAbierta = { id: 7, activa: true, sinTiempo: false, estado: "en_curso", fechaInicio: new Date(ahora - 10 * 60_000), duracion: 120 };
const intentoEnCurso = (overrides = {}) => ({
  id: 99, userId: 1, examId: 1, examWindowId: 7, estado: "en_progreso", currentPartIndex: 0, partStatus: "en_curso",
  examWindow: ventanaAbierta,
  exam: { id: 1, partes: [{ id: 101, orden: 1, tipo: "programming" }] },
  ...overrides,
});
const alumnoRindiendo = (overrides) => {
  prismaMock.examAttempt.findFirst.mockResolvedValue(intentoEnCurso(overrides));
  prismaMock.inscription.findFirst.mockResolvedValue({ id: 1, cancelledAt: null });
  prismaMock.examTimeExtension.findMany.mockResolvedValue([]);
  prismaMock.examFile.count.mockResolvedValue(1);
};

// Mock authenticateToken
jest.mock("../src/middleware/auth", () => ({
  authenticateToken: (req, res, next) => {
    req.user = { userId: 1, rol: "student" }; // Cambiar a "professor" para tests de profesor
    next();
  },
  requireRole: () => (req, res, next) => next()
}));

const app = express();
app.use(express.json());
app.use("/exam-files", ExamFilesRoute(prismaMock));

describe("ExamFilesRoute", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    prismaMock.exam.findUnique.mockResolvedValue({ usaSEB: false });
    prismaMock.examWindow.findFirst.mockResolvedValue(null);
    prismaMock.examWindow.findUnique.mockResolvedValue({ id: 7, examId: 1, usaSEB: false });
    prismaMock.examAttempt.findFirst.mockResolvedValue(intentoEnCurso());
  });

  describe("GET /:examId/files", () => {
    it("should reject SEB exam files without a valid SEB session", async () => {
      prismaMock.exam.findUnique.mockResolvedValue({ usaSEB: true });
      prismaMock.examWindow.findUnique.mockResolvedValue({
        id: 7,
        examId: 1,
        usaSEB: true,
      });

      const res = await request(app).get("/exam-files/1/files");

      expect(res.statusCode).toBe(403);
      expect(prismaMock.inscription.findFirst).not.toHaveBeenCalled();
    });

    it("no pide SEB si la ventana del alumno no usa SEB aunque otra ventana del examen sí", async () => {
      prismaMock.exam.findUnique.mockResolvedValue({ usaSEB: true });
      prismaMock.inscription.findFirst.mockResolvedValue({ id: 1, examWindow: { activa: true } });
      prismaMock.examFile.findMany.mockResolvedValue([{ id: 1, filename: "main.py", version: "manual" }]);

      const res = await request(app).get("/exam-files/1/files");

      expect(res.statusCode).toBe(200);
      expect(prismaMock.examWindow.findUnique).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 7 } }));
    });

    it("should return files for a student", async () => {
      prismaMock.inscription.findFirst.mockResolvedValue({ id: 1, examWindow: { activa: true } });
      prismaMock.examFile.findMany.mockResolvedValue([{ id: 1, filename: "main.py", version: "manual" }]);

      const res = await request(app).get("/exam-files/1/files");

      expect(res.statusCode).toBe(200);
      expect(res.body).toHaveLength(1);
      expect(res.body[0]).toHaveProperty("filename", "main.py");
    });

    it("should return 403 if student not enrolled", async () => {
      prismaMock.inscription.findFirst.mockResolvedValue(null);

      const res = await request(app).get("/exam-files/1/files");

      expect(res.statusCode).toBe(403);
      expect(res.body).toHaveProperty("error");
      expect(prismaMock.inscription.findFirst).toHaveBeenCalledWith(expect.objectContaining({
        where: expect.objectContaining({ cancelledAt: null }),
      }));
    });
  });

  describe("GET /:examId/files/:filename", () => {
    it("should return a specific file", async () => {
      prismaMock.inscription.findFirst.mockResolvedValue({ id: 1, examWindow: { activa: true } });
      prismaMock.examFile.findFirst.mockResolvedValue({ id: 1, filename: "main.py" });

      const res = await request(app).get("/exam-files/1/files/main.py");

      expect(res.statusCode).toBe(200);
      expect(res.body).toHaveProperty("filename", "main.py");
    });

    it("should return 404 if file not found", async () => {
      prismaMock.inscription.findFirst.mockResolvedValue({ id: 1, examWindow: { activa: true } });
      prismaMock.examFile.findFirst.mockResolvedValue(null);

      const res = await request(app).get("/exam-files/1/files/missing.py");

      expect(res.statusCode).toBe(404);
    });
  });

  describe("POST /:examId/files", () => {
    it("guarda el archivo si el alumno está rindiendo la parte de programación", async () => {
      alumnoRindiendo();
      prismaMock.examFile.findFirst.mockResolvedValue({ id: 1 }); // ya existía
      prismaMock.examFile.update.mockResolvedValue({ id: 1, filename: "main.py", content: "print('ok')" });

      const res = await request(app)
        .post("/exam-files/1/files")
        .send({ filename: "main.py", content: "print('ok')" });

      expect(res.statusCode).toBe(200);
      expect(res.body).toHaveProperty("filename", "main.py");
      expect(prismaMock.examFile.findFirst).toHaveBeenLastCalledWith({
        where: expect.objectContaining({ filename: "main.py", version: "manual" }),
      });
      expect(prismaMock.examFile.update).toHaveBeenCalledWith({ where: { id: 1 }, data: { content: "print('ok')" } });
    });

    it("should return 400 if filename missing", async () => {
      const res = await request(app)
        .post("/exam-files/1/files")
        .send({ content: "print('ok')" });

      expect(res.statusCode).toBe(400);
    });

    it("después de entregar (sin intento en curso) no se puede editar (ticket #65)", async () => {
      alumnoRindiendo();
      prismaMock.examAttempt.findFirst.mockResolvedValue(null);

      const res = await request(app).post("/exam-files/1/files").send({ filename: "main.py", content: "trampa" });

      expect(res.statusCode).toBe(403);
      expect(prismaMock.examFile.create).not.toHaveBeenCalled();
      expect(prismaMock.examFile.update).not.toHaveBeenCalled();
    });

    it("antes del examen (ventana no abierta) no se puede editar (ticket #65)", async () => {
      alumnoRindiendo({ examWindow: { ...ventanaAbierta, estado: "programada", fechaInicio: new Date(ahora + 86_400_000) } });

      const res = await request(app).post("/exam-files/1/files").send({ filename: "main.py", content: "x" });

      expect(res.statusCode).toBe(403);
      expect(prismaMock.examFile.create).not.toHaveBeenCalled();
      expect(prismaMock.examFile.update).not.toHaveBeenCalled();
    });

    it("con la parte entregada esperando continuar no se puede editar", async () => {
      alumnoRindiendo({ partStatus: "esperando_continuar" });

      const res = await request(app).post("/exam-files/1/files").send({ filename: "main.py", content: "x" });

      expect(res.statusCode).toBe(403);
    });

    it("el alumno no puede escribir la versión submission ni otras", async () => {
      alumnoRindiendo();
      for (const version of ["submission", "reference_solution", "cualquiera"]) {
        const res = await request(app).post("/exam-files/1/files").send({ filename: "main.py", content: "x", version });
        expect(res.statusCode).toBe(400);
      }
      expect(prismaMock.examFile.create).not.toHaveBeenCalled();
      expect(prismaMock.examFile.update).not.toHaveBeenCalled();
    });

    it("rechaza nombres inválidos y contenido demasiado grande", async () => {
      alumnoRindiendo();
      for (const filename of ["../x.py", "a/b.py", "..", "x".repeat(101)]) {
        const res = await request(app).post("/exam-files/1/files").send({ filename, content: "x" });
        expect(res.statusCode).toBe(400);
      }
      const grande = "a".repeat(MAX_BYTES_CONTENIDO_ARCHIVO + 1);
      const res = await request(app).post("/exam-files/1/files").send({ filename: "main.py", content: grande });
      expect(res.statusCode).toBe(400);
    });

    it("no deja crear archivos nuevos por encima del máximo", async () => {
      alumnoRindiendo();
      prismaMock.examFile.findFirst.mockResolvedValue(null); // archivo nuevo
      prismaMock.examFile.count.mockResolvedValue(MAX_ARCHIVOS_POR_EXAMEN);

      const res = await request(app).post("/exam-files/1/files").send({ filename: "otro.py", content: "x" });

      expect(res.statusCode).toBe(400);
      expect(prismaMock.examFile.create).not.toHaveBeenCalled();
      expect(prismaMock.examFile.update).not.toHaveBeenCalled();
    });
  });

  describe("DELETE /:examId/files/:filename", () => {
    it("should delete a file", async () => {
      alumnoRindiendo();
      prismaMock.examFile.findFirst.mockResolvedValue({ id: 1, filename: "main.py" });
      prismaMock.examFile.delete.mockResolvedValue({});

      const res = await request(app).delete("/exam-files/1/files/main.py");

      expect(res.statusCode).toBe(200);
      expect(res.body).toHaveProperty("message");
    });

    it("should return 404 if file not found", async () => {
      alumnoRindiendo();
      prismaMock.examFile.findFirst.mockResolvedValue(null);

      const res = await request(app).delete("/exam-files/1/files/missing.py");

      expect(res.statusCode).toBe(404);
    });

    it("después de entregar no se puede borrar", async () => {
      alumnoRindiendo();
      prismaMock.examAttempt.findFirst.mockResolvedValue(null);

      const res = await request(app).delete("/exam-files/1/files/main.py");

      expect(res.statusCode).toBe(403);
      expect(prismaMock.examFile.delete).not.toHaveBeenCalled();
    });
  });

  describe("POST /:examId/files/submission", () => {
    it("guarda el snapshot del editor mientras el alumno rinde la parte", async () => {
      alumnoRindiendo();
      prismaMock.examFile.findFirst.mockResolvedValue(null);
      prismaMock.examFile.create.mockResolvedValue({ id: 1, filename: "main.py" });

      const res = await request(app)
        .post("/exam-files/1/files/submission")
        .send({ files: [{ filename: "main.py", content: "print('sin guardar')" }] });

      expect(res.statusCode).toBe(200);
      expect(res.body.files[0]).toHaveProperty("filename", "main.py");
      expect(prismaMock.examFile.create.mock.calls[0][0].data.version).toBe("submission");
    });

    it("should return 400 if files array missing", async () => {
      const res = await request(app).post("/exam-files/1/files/submission").send({});

      expect(res.statusCode).toBe(400);
    });

    it("después de entregar no se puede reescribir el envío (ticket #65)", async () => {
      alumnoRindiendo();
      prismaMock.examAttempt.findFirst.mockResolvedValue(null);

      const res = await request(app)
        .post("/exam-files/1/files/submission")
        .send({ files: [{ filename: "main.py", content: "otro código" }] });

      expect(res.statusCode).toBe(403);
      expect(prismaMock.examFile.create).not.toHaveBeenCalled();
      expect(prismaMock.examFile.update).not.toHaveBeenCalled();
    });

    it("rechaza nombres inválidos y demasiados archivos", async () => {
      alumnoRindiendo();
      const malNombre = await request(app)
        .post("/exam-files/1/files/submission")
        .send({ files: [{ filename: "../x.py", content: "x" }] });
      expect(malNombre.statusCode).toBe(400);

      const demasiados = Array.from({ length: MAX_ARCHIVOS_POR_EXAMEN + 1 }, (_, i) => ({ filename: `f${i}.py`, content: "x" }));
      const res = await request(app).post("/exam-files/1/files/submission").send({ files: demasiados });
      expect(res.statusCode).toBe(400);
      expect(prismaMock.examFile.create).not.toHaveBeenCalled();
    });
  });

  describe("archivos por intento y parte", () => {
    // alumnoRindiendo(): intento 99, rindiendo la parte 101
    it("lee solo los archivos del intento y la parte en curso", async () => {
      alumnoRindiendo();
      prismaMock.examFile.findMany.mockResolvedValue([]);

      await request(app).get("/exam-files/1/files");

      expect(prismaMock.examFile.findMany).toHaveBeenCalledWith(expect.objectContaining({
        where: { examId: 1, userId: 1, attemptId: 99, partId: 101, version: "manual" },
      }));
    });

    it("guarda el archivo en el intento y la parte en curso", async () => {
      alumnoRindiendo();
      prismaMock.examFile.findFirst.mockResolvedValue(null);
      prismaMock.examFile.create.mockResolvedValue({ id: 1, filename: "main.py" });

      await request(app).post("/exam-files/1/files").send({ filename: "main.py", content: "x" });

      expect(prismaMock.examFile.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ attemptId: 99, partId: 101, filename: "main.py", version: "manual" }),
      });
    });

    it("bloquea el archivo antes de buscarlo y crearlo para no duplicarlo (#98)", async () => {
      alumnoRindiendo();
      prismaMock.examFile.findFirst.mockResolvedValue(null);
      prismaMock.examFile.create.mockResolvedValue({ id: 1, filename: "main.py" });

      await request(app).post("/exam-files/1/files").send({ filename: "main.py", content: "x" });

      expect(prismaMock.$executeRaw).toHaveBeenCalledTimes(1);
      const [sql, clave] = prismaMock.$executeRaw.mock.calls[0];
      expect(sql.join("?")).toContain("pg_advisory_xact_lock");
      expect(JSON.parse(clave)).toMatchObject({ attemptId: 99, partId: 101, filename: "main.py", version: "manual" });
      const orden = prismaMock.$executeRaw.mock.invocationCallOrder[0];
      expect(orden).toBeLessThan(prismaMock.examFile.findFirst.mock.invocationCallOrder.at(-1));
      expect(orden).toBeLessThan(prismaMock.examFile.create.mock.invocationCallOrder[0]);
    });

    it("el máximo de archivos se cuenta por intento y parte", async () => {
      alumnoRindiendo();
      prismaMock.examFile.findFirst.mockResolvedValue(null);
      prismaMock.examFile.create.mockResolvedValue({ id: 1, filename: "main.py" });

      await request(app).post("/exam-files/1/files").send({ filename: "main.py", content: "x" });

      expect(prismaMock.examFile.count).toHaveBeenCalledWith({
        where: { examId: 1, userId: 1, attemptId: 99, partId: 101, version: "manual" },
      });
    });

    it("sin intento en curso no devuelve archivos ni deja guardar", async () => {
      alumnoRindiendo();
      prismaMock.examAttempt.findFirst.mockResolvedValue(null);

      const get = await request(app).get("/exam-files/1/files");
      const post = await request(app).post("/exam-files/1/files").send({ filename: "main.py", content: "x" });

      expect(get.body).toEqual([]);
      expect(prismaMock.examFile.findMany).not.toHaveBeenCalled();
      expect(post.statusCode).toBe(403);
      expect(prismaMock.examFile.create).not.toHaveBeenCalled();
    });
  });

  describe("Professor reference solution endpoints", () => {
    beforeEach(() => {
      // Cambiar usuario a profesor
      prismaMock.exam.findUnique.mockResolvedValue({ id: 1, profesorId: 1, partes: [{ tipo: "programming" }] });
    });

    it("GET /:examId/reference-solution should return reference files", async () => {
      prismaMock.examFile.findMany.mockResolvedValue([{ id: 1, filename: "main.py" }]);

      const res = await request(app).get("/exam-files/1/reference-solution");

      expect(res.statusCode).toBe(200);
      expect(res.body[0]).toHaveProperty("filename", "main.py");
    });

    it("POST /:examId/reference-solution should save reference files", async () => {
      prismaMock.examFile.findFirst.mockResolvedValue(null);
      prismaMock.examFile.create.mockResolvedValue({ id: 1, filename: "main.py" });

      const res = await request(app)
        .post("/exam-files/1/reference-solution")
        .send({ files: [{ filename: "main.py", content: "print('ok')" }] });

      expect(res.statusCode).toBe(200);
      expect(res.body.files[0]).toHaveProperty("filename", "main.py");
    });

    it("DELETE /:examId/reference-solution/:filename should delete reference file", async () => {
      prismaMock.examFile.findFirst.mockResolvedValue({ id: 1, filename: "main.py" });
      prismaMock.examFile.delete.mockResolvedValue({});

      const res = await request(app).delete("/exam-files/1/reference-solution/main.py");

      expect(res.statusCode).toBe(200);
      expect(res.body).toHaveProperty("message");
    });
  });
});
