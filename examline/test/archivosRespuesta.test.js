import { v2 as cloudinary } from "cloudinary";
import { refrescarLinkArchivoRespuesta } from "../src/utils/archivosRespuesta.ts";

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
