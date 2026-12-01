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

  it("de las partes que no son la actual sólo manda id, orden y tipo (ticket #56)", async () => {
    const exam = {
      id: 42,
      titulo: "Evaluación",
      partes: [
        { id: 1, examId: 42, orden: 1, tipo: "multiple_choice", preguntas: [] },
        {
          id: 2, examId: 42, orden: 2, tipo: "programming",
          enunciadoProgramacion: "consigna secreta de la parte 2",
          enunciadoUrl: "https://example.org/consigna.pdf",
          codigoInicial: "print('pista')",
          datasetFiles: [{ url: "https://res.cloudinary.com/x/raw/upload/datos.csv", nombre: "datos.csv" }],
          datasetCsvUrl: "https://res.cloudinary.com/x/raw/upload/viejo.csv",
          datasetCsvNombre: "viejo.csv",
          testCases: [{ input: "1", expectedOutput: "2" }],
          solucionReferencia: "solución",
          preguntas: [],
        },
      ],
    };
    const prisma = {
      inscription: {
        findFirst: jest.fn().mockResolvedValue({
          examWindow: { examId: 42, activa: true, sinTiempo: true, estado: "programada" },
        }),
      },
      exam: { findUnique: jest.fn().mockResolvedValue(exam) },
      examHistory: { upsert: jest.fn().mockResolvedValue({}) },
      examAttempt: { findFirst: jest.fn().mockResolvedValue({ currentPartIndex: 0, partStatus: "en_curso" }) },
    };

    const result = await getExamById(prisma, 42, 9, "student", 7);
    const parte2 = result.exam.partes[1];

    expect(result.exam.partes).toHaveLength(2);
    expect(parte2).toEqual({ id: 2, examId: 42, orden: 2, tipo: "programming", preguntas: [], testCases: undefined });
    expect(JSON.stringify(result.exam)).not.toMatch(/consigna secreta|datos\.csv|viejo\.csv|pista|solución/);
  });

  it("no manda al alumno las contraseñas de SEB del examen (#48)", async () => {
    const exam = {
      id: 42, titulo: "Con SEB", usaSEB: true,
      sebQuitPassword: "salida-secreta", sebSettingsPassword: "config-secreta", sebQuitUrl: "https://ejemplo.org/salir",
      partes: [{ id: 1, examId: 42, orden: 1, tipo: "multiple_choice", preguntas: [] }],
    };
    const prisma = {
      inscription: { findFirst: jest.fn().mockResolvedValue({ examWindow: { examId: 42, activa: true, sinTiempo: true, estado: "programada" } }) },
      exam: { findUnique: jest.fn().mockResolvedValue(exam) },
      examHistory: { upsert: jest.fn().mockResolvedValue({}) },
      examAttempt: { findFirst: jest.fn().mockResolvedValue({ currentPartIndex: 0, partStatus: "en_curso" }) },
    };

    const result = await getExamById(prisma, 42, 9, "student", 7);

    expect(result.exam).not.toHaveProperty("sebQuitPassword");
    expect(result.exam).not.toHaveProperty("sebSettingsPassword");
    expect(JSON.stringify(result.exam)).not.toMatch(/salida-secreta|config-secreta/);
    expect(result.exam.usaSEB).toBe(true);
  });
});
