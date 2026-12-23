import { esRespuestaCorrecta } from "../src/services/examAttempt.service.ts";

describe("esRespuestaCorrecta con preguntas numéricas", () => {
  const pregunta = (valor, tolerancia = "0") => ({ tipo: "numeric", opciones: [valor, tolerancia] });

  it("una respuesta en blanco no cuenta como 0", () => {
    expect(esRespuestaCorrecta(pregunta("0"), "")).toBe(false);
    expect(esRespuestaCorrecta(pregunta("0"), "   ")).toBe(false);
    expect(esRespuestaCorrecta(pregunta("0.5", "1"), "")).toBe(false);
  });

  it("el 0 escrito por el alumno sí se corrige", () => {
    expect(esRespuestaCorrecta(pregunta("0"), "0")).toBe(true);
    expect(esRespuestaCorrecta(pregunta("0"), 0)).toBe(true);
    expect(esRespuestaCorrecta(pregunta("42", "0.5"), "42.3")).toBe(true);
    expect(esRespuestaCorrecta(pregunta("42", "0.5"), "43")).toBe(false);
  });
});
