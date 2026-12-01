import request from "supertest";
import express from "express";
import { v2 as cloudinary } from "cloudinary";
import ExamAttemptRoute from "../src/routes/examAttempt.route.ts";
import * as attemptService from "../src/services/examAttempt.service.ts";

jest.mock("cloudinary", () => ({
  v2: {
    uploader: { upload_stream: jest.fn() },
    url: jest.fn(),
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
  examAttempt: { findUnique: jest.fn() },
};

const app = express();
app.use(express.json());
app.use("/exam-attempts", ExamAttemptRoute(prismaMock));

describe("student answer file uploads", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    attemptService.validateActiveAttemptEnrollment.mockResolvedValue(null);
    prismaMock.examAttempt.findUnique.mockResolvedValue({
      userId: 7,
      examId: 2,
      examWindowId: 3,
      estado: "en_progreso",
      exam: { usaSEB: false },
      examWindow: { usaSEB: false },
    });
    cloudinary.uploader.upload_stream.mockImplementation((options, callback) => ({
      end: jest.fn(() => callback(null, { public_id: "student-answer-files/answer.pdf" })),
    }));
    cloudinary.url.mockReturnValue("https://res.cloudinary.example/signed-answer");
  });

  it("stores a validated answer as authenticated and returns a signed delivery URL", async () => {
    const response = await request(app)
      .post("/exam-attempts/upload-answer-file")
      .field("attemptId", "8")
      .attach("archivo", Buffer.from("%PDF-1.7\nanswer"), {
        filename: "respuesta.pdf",
        contentType: "application/pdf",
      });

    expect(response.statusCode).toBe(201);
    expect(response.body.url).toBe("https://res.cloudinary.example/signed-answer");
    expect(cloudinary.uploader.upload_stream).toHaveBeenCalledWith(
      expect.objectContaining({ access_mode: "authenticated", resource_type: "raw" }),
      expect.any(Function)
    );
    expect(cloudinary.url).toHaveBeenCalledWith(
      "student-answer-files/answer.pdf",
      expect.objectContaining({ type: "authenticated", sign_url: true, resource_type: "raw" })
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
    prismaMock.examAttempt.findUnique.mockResolvedValue({
      userId: 7,
      examId: 2,
      examWindowId: 3,
      estado: "finalizado",
      exam: { usaSEB: false },
      examWindow: { usaSEB: false },
    });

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
});
