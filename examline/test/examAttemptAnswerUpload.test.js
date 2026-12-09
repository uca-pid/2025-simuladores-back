import request from "supertest";
import express from "express";
import { v2 as cloudinary } from "cloudinary";
import ExamAttemptRoute from "../src/routes/examAttempt.route.ts";
import * as attemptService from "../src/services/examAttempt.service.ts";

jest.mock("cloudinary", () => ({
  v2: {
    uploader: { upload_stream: jest.fn() },
    utils: { private_download_url: jest.fn() },
  },
}));

jest.mock("../src/middleware/auth.ts", () => ({
  authenticateToken: (req, res, next) => {
    req.user = { userId: 7, rol: "student" };
    next();
  },
  requireRole: () => (req, res, next) => next(),
}));

jest.mock("../src/services/examAttempt.service.ts", () => ({
  validateAttemptStart: jest.fn(),
  findOrCreateAttempt: jest.fn(),
  prepareProgrammingFinishData: jest.fn(),
  prepareMultipleChoiceFinishData: jest.fn(),
  getExamFilesForResults: jest.fn(),
  getExamFilesForProfessorView: jest.fn(),
  advancePart: jest.fn(),
  continueToNextPart: jest.fn(),
  saveDraftAnswers: jest.fn(),
  getAttemptStatus: jest.fn(),
  validateActiveAttemptEnrollment: jest.fn(),
}));

const prismaMock = {
  examAttempt: { findUnique: jest.fn(), updateMany: jest.fn() },
};

const ventanaAbierta = { id: 3, usaSEB: false, activa: true, sinTiempo: true, estado: "en_curso" };
const intentoEnCurso = (cambios = {}) => ({
  id: 8,
  userId: 7,
  examId: 2,
  examWindowId: 3,
  estado: "en_progreso",
  partStatus: "en_curso",
  currentPartIndex: 0,
  ordenPreguntas: null,
  exam: { usaSEB: false, partes: [{ preguntas: [{ id: 1, tipo: "file_upload" }] }] },
  examWindow: ventanaAbierta,
  ...cambios,
});

const subirPdf = () => request(app)
  .post("/exam-attempts/upload-answer-file")
  .field("attemptId", "8")
  .attach("archivo", Buffer.from("%PDF-1.7\nanswer"), {
    filename: "respuesta.pdf",
    contentType: "application/pdf",
  });

const app = express();
app.use(express.json());
app.use("/exam-attempts", ExamAttemptRoute(prismaMock));

describe("student answer file uploads", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    attemptService.validateActiveAttemptEnrollment.mockResolvedValue(null);
    prismaMock.examAttempt.findUnique.mockResolvedValue(intentoEnCurso());
    prismaMock.examAttempt.updateMany.mockResolvedValue({ count: 1 });
    cloudinary.uploader.upload_stream.mockImplementation((options, callback) => ({
      end: jest.fn(() => callback(null, { public_id: "student-answer-files/answer.pdf" })),
    }));
    cloudinary.utils.private_download_url.mockReturnValue("https://api.cloudinary.example/download-answer");
  });

  it("sube el archivo como privado y devuelve un link de descarga que vence", async () => {
    const response = await request(app)
      .post("/exam-attempts/upload-answer-file")
      .field("attemptId", "8")
      .attach("archivo", Buffer.from("%PDF-1.7\nanswer"), {
        filename: "respuesta.pdf",
        contentType: "application/pdf",
      });

    expect(response.statusCode).toBe(201);
    expect(response.body.url).toBe("https://api.cloudinary.example/download-answer");
    expect(cloudinary.uploader.upload_stream).toHaveBeenCalledWith(
      expect.objectContaining({ type: "authenticated", resource_type: "raw" }),
      expect.any(Function)
    );
    expect(cloudinary.utils.private_download_url).toHaveBeenCalledWith(
      "student-answer-files/answer.pdf",
      "",
      expect.objectContaining({ type: "authenticated", resource_type: "raw", expires_at: expect.any(Number) })
    );
  });

  it("rejects a file whose bytes do not match its declared MIME type", async () => {
    const response = await request(app)
      .post("/exam-attempts/upload-answer-file")
      .field("attemptId", "8")
      .attach("archivo", Buffer.from("this is not a PDF"), {
        filename: "respuesta.pdf",
        contentType: "application/pdf",
      });

    expect(response.statusCode).toBe(400);
    expect(response.body.error).toMatch(/contenido del archivo/);
    expect(prismaMock.examAttempt.findUnique).not.toHaveBeenCalled();
    expect(cloudinary.uploader.upload_stream).not.toHaveBeenCalled();
  });

  it("rejects uploads for attempts that have already finished", async () => {
    prismaMock.examAttempt.findUnique.mockResolvedValue(intentoEnCurso({ estado: "finalizado" }));

    const response = await request(app)
      .post("/exam-attempts/upload-answer-file")
      .field("attemptId", "8")
      .attach("archivo", Buffer.from("%PDF-1.7\nanswer"), {
        filename: "respuesta.pdf",
        contentType: "application/pdf",
      });

    expect(response.statusCode).toBe(409);
    expect(cloudinary.uploader.upload_stream).not.toHaveBeenCalled();
  });

  it("rejects answer uploads after the student's inscription is cancelled", async () => {
    attemptService.validateActiveAttemptEnrollment.mockResolvedValue({
      status: 403,
      error: "No estás inscrito en esta ventana de examen",
    });

    const response = await request(app)
      .post("/exam-attempts/upload-answer-file")
      .field("attemptId", "8")
      .attach("archivo", Buffer.from("%PDF-1.7\nanswer"), {
        filename: "respuesta.pdf",
        contentType: "application/pdf",
      });

    expect(response.statusCode).toBe(403);
    expect(cloudinary.uploader.upload_stream).not.toHaveBeenCalled();
  });

  it("rechaza la subida si el examen ya no está disponible", async () => {
    prismaMock.examAttempt.findUnique.mockResolvedValue(intentoEnCurso({ examWindow: { ...ventanaAbierta, estado: "finalizada" } }));

    const response = await subirPdf();

    expect(response.statusCode).toBe(403);
    expect(cloudinary.uploader.upload_stream).not.toHaveBeenCalled();
  });

  it("rechaza la subida si la parte en curso no tiene preguntas de archivo", async () => {
    prismaMock.examAttempt.findUnique.mockResolvedValue(intentoEnCurso({
      exam: { usaSEB: false, partes: [{ preguntas: [{ id: 1, tipo: "multiple_choice" }] }] },
    }));

    const response = await subirPdf();

    expect(response.statusCode).toBe(400);
    expect(cloudinary.uploader.upload_stream).not.toHaveBeenCalled();
  });

  it("rechaza la subida cuando el intento llegó al máximo de archivos", async () => {
    prismaMock.examAttempt.updateMany.mockResolvedValue({ count: 0 });

    const response = await subirPdf();

    expect(response.statusCode).toBe(400);
    expect(response.body.error).toMatch(/máximo/);
    expect(cloudinary.uploader.upload_stream).not.toHaveBeenCalled();
  });
});
