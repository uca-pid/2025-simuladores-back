import { v2 as cloudinary } from "cloudinary";
import { refrescarLinkArchivoRespuesta, respuestaArchivoValida } from "../src/utils/archivosRespuesta.ts";
import { prepareMultipleChoiceFinishData } from "../src/services/examAttempt.service.ts";

beforeAll(() => {
  cloudinary.config({ cloud_name: "demo", api_key: "123", api_secret: "secreto" });
});

const parametros = (link) => new URL(link).searchParams;

describe("refrescarLinkArchivoRespuesta", () => {
  it("genera un link nuevo que vence para un archivo privado del alumno", () => {
    const guardado = "https://api.cloudinary.com/v1_1/demo/raw/download?public_id=student-answer-files%2F7-1-2.pdf&type=authenticated&expires_at=1";

    const link = refrescarLinkArchivoRespuesta(guardado, 7);

    expect(parametros(link).get("public_id")).toBe("student-answer-files/7-1-2.pdf");
    expect(parametros(link).get("type")).toBe("authenticated");
    expect(Number(parametros(link).get("expires_at"))).toBeGreaterThan(Date.now() / 1000);
  });

  it("los links de antes de #90 apuntan al archivo subido como upload", () => {
    const viejo = "https://res.cloudinary.com/demo/raw/authenticated/s--abc--/v1700000000/student-answer-files/7-1-2.pdf";

    expect(parametros(refrescarLinkArchivoRespuesta(viejo, 7)).get("type")).toBe("upload");
  });

  it("no genera link para archivos de otro alumno ni para otros textos", () => {
    const deOtro = "https://res.cloudinary.com/demo/raw/upload/v1/student-answer-files/8-1-2.pdf";

    expect(refrescarLinkArchivoRespuesta(deOtro, 7)).toBe(deOtro);
    expect(refrescarLinkArchivoRespuesta("https://otro.sitio/x.pdf", 7)).toBe("https://otro.sitio/x.pdf");
    expect(refrescarLinkArchivoRespuesta("texto", 7)).toBe("texto");
  });
});

describe("respuestaArchivoValida", () => {
  const propio = "https://api.cloudinary.com/v1_1/demo/raw/download?public_id=student-answer-files%2F7-1-2.pdf&type=authenticated&expires_at=1";

  it("acepta el link de un archivo propio subido a Cloudinary", () => {
    expect(respuestaArchivoValida(propio, 7)).toBe(propio);
  });

  it("rechaza links externos, de otro alumno o de dominios parecidos", () => {
    expect(respuestaArchivoValida("https://docs.google.com/document/d/abc/edit", 7)).toBeNull();
    expect(respuestaArchivoValida(propio, 8)).toBeNull();
    expect(respuestaArchivoValida("https://evilcloudinary.com/raw/upload/student-answer-files/7-1-2.pdf", 7)).toBeNull();
    expect(respuestaArchivoValida("javascript:alert(1)", 7)).toBeNull();
    expect(respuestaArchivoValida({ url: propio }, 7)).toBeNull();
  });
});

describe("prepareMultipleChoiceFinishData con preguntas de archivo", () => {
  it("no guarda como archivo entregado un link que no es un archivo subido por el alumno", async () => {
    const propio = "https://api.cloudinary.com/v1_1/demo/raw/download?public_id=student-answer-files%2F7-1-2.pdf&type=authenticated&expires_at=1";
    const prisma = {
      examPart: { findUnique: jest.fn().mockResolvedValue({ id: 3, preguntas: [
        { id: 1, tipo: "file_upload", opciones: [] },
        { id: 2, tipo: "file_upload", opciones: [] },
      ] }) },
      examAttempt: { findUnique: jest.fn().mockResolvedValue({ id: 5, userId: 7, examId: 4, ordenPreguntas: null }) },
      respuestaEstudiante: { createMany: jest.fn() },
    };

    await prepareMultipleChoiceFinishData(prisma, 5, 3, { 1: "https://docs.google.com/document/d/abc/edit", 2: propio });

    expect(prisma.respuestaEstudiante.createMany.mock.calls[0][0].data).toEqual([
      { attemptId: 5, preguntaId: 2, valor: propio },
    ]);
  });
});
