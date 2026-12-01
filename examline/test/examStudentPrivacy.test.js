import { getExamById } from "../src/services/exam.service.ts";

describe("student exam question privacy", () => {
  it("denies exam content after the student's inscription is cancelled", async () => {
    const prisma = {
      inscription: {
        findFirst: jest.fn().mockResolvedValue({
          cancelledAt: new Date(),
          examWindow: { examId: 42, activa: true, sinTiempo: true, estado: "programada" },
        }),
      },
      exam: { findUnique: jest.fn() },
      examHistory: { upsert: jest.fn() },
      examAttempt: { findFirst: jest.fn() },
    };

    const result = await getExamById(prisma, 42, 9, "student", 7);

    expect(result.error).toMatchObject({ status: 403, code: "NOT_ENROLLED" });
    expect(prisma.exam.findUnique).not.toHaveBeenCalled();
    expect(prisma.examHistory.upsert).not.toHaveBeenCalled();
  });

  it("does not return accepted short answers or numeric answer values", async () => {
    const exam = {
      id: 42,
      titulo: "Evaluación",
      partes: [{
        id: 1,
        orden: 1,
        tipo: "multiple_choice",
        solucionReferencia: "private solution",
        testCases: [{ input: "private input", expectedOutput: "private output" }],
        preguntas: [
          {
            id: 10,
            tipo: "short_answer",
            texto: "Escribí la respuesta",
            opciones: ["respuesta secreta"],
            correcta: null,
            correctas: null,
          },
          {
            id: 11,
            tipo: "numeric",
            texto: "Ingresá el valor",
            opciones: ["42", "0.5"],
            correcta: null,
            correctas: null,
          },
          {
            id: 12,
            tipo: "multiple_choice",
            texto: "Elegí una opción",
            opciones: ["A", "B"],
            correcta: 1,
            correctas: null,
          },
        ],
      }],
    };
    const prisma = {
      inscription: {
        findFirst: jest.fn().mockResolvedValue({
          examWindow: { examId: 42, activa: true, sinTiempo: true, estado: "programada" },
        }),
      },
      exam: {
        findUnique: jest.fn().mockResolvedValue(exam),
      },
      examHistory: {
        upsert: jest.fn().mockResolvedValue({}),
      },
      examAttempt: {
        findFirst: jest.fn().mockResolvedValue({ currentPartIndex: 0, partStatus: "en_curso" }),
      },
    };

    const result = await getExamById(prisma, 42, 9, "student", 7);
    const questions = result.exam.partes[0].preguntas;

    // short_answer y numeric: las respuestas aceptadas no se mandan (opciones vacías)
    expect(questions[0].opciones ?? []).toEqual([]);
    expect(questions[1].opciones ?? []).toEqual([]);
    expect(questions[2]).toHaveProperty("opciones");
    expect(questions[2]).not.toHaveProperty("correcta");
    expect(result.exam.partes[0]).not.toHaveProperty("solucionReferencia");
    expect(result.exam.partes[0].testCases).toEqual([{ description: "Test case" }]);
  });
});
