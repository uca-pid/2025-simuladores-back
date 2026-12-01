// test/mezclaOpciones.test.js
//
// Ticket #54: la mezcla de opciones de fill_in_blank y matching se podía
// revertir porque la seed era "userId:examId:preguntaId" (datos que el alumno
// conoce) y el algoritmo está en el repo. Ahora la seed es un HMAC con
// SHUFFLE_SECRET. Se usan las funciones reales.

const {
  seededPermutation,
  questionOptionsSeed,
  secretoMezcla,
} = require('../src/utils/seededShuffle.ts');
const {
  mezclarOpcionesParaAlumno,
  traducirRespuestaAlumno,
  prepararPreguntaParaAlumno,
} = require('../src/utils/ofuscacionOpciones.ts');

const SECRETO_A = 'a'.repeat(64);
const SECRETO_B = 'b'.repeat(64);
const ENTORNO_ORIGINAL = { ...process.env };

afterEach(() => {
  process.env = { ...ENTORNO_ORIGINAL };
});

/** Lo que podía hacer un alumno antes: recalcular con el código del repo. */
const permutacionSinSecreto = (n, userId, examId, preguntaId) =>
  seededPermutation(n, `${userId}:${examId}:${preguntaId}`);

describe('seed de la mezcla (ticket #54)', () => {
  it('sin SHUFFLE_SECRET (o con uno corto) no se puede generar', () => {
    delete process.env.SHUFFLE_SECRET;
    expect(() => secretoMezcla()).toThrow(/SHUFFLE_SECRET/);
    process.env.SHUFFLE_SECRET = 'corto';
    expect(() => questionOptionsSeed(1, 1, 1)).toThrow(/SHUFFLE_SECRET/);
  });

  it('la seed ya no es el texto userId:examId:preguntaId', () => {
    process.env.SHUFFLE_SECRET = SECRETO_A;
    expect(questionOptionsSeed(7, 3, 42)).not.toBe('7:3:42');
    expect(questionOptionsSeed(7, 3, 42)).toMatch(/^[0-9a-f]{64}$/);
  });

  it('el alumno ya no puede recalcular la permutación con el código del repo', () => {
    process.env.SHUFFLE_SECRET = SECRETO_A;
    const n = 6;
    let coincidencias = 0;
    for (let preguntaId = 1; preguntaId <= 50; preguntaId++) {
      const real = seededPermutation(n, questionOptionsSeed(7, 3, preguntaId));
      const delAtacante = permutacionSinSecreto(n, 7, 3, preguntaId);
      if (JSON.stringify(real) === JSON.stringify(delAtacante)) coincidencias++;
    }
    // Con 6 opciones hay 720 permutaciones: acertar por azar es raro
    expect(coincidencias).toBeLessThanOrEqual(2);
  });

  it('es estable para el mismo alumno (refrescar la página no cambia el orden)', () => {
    process.env.SHUFFLE_SECRET = SECRETO_A;
    expect(questionOptionsSeed(7, 3, 42)).toBe(questionOptionsSeed(7, 3, 42));
  });

  it('depende del secreto', () => {
    process.env.SHUFFLE_SECRET = SECRETO_A;
    const conA = questionOptionsSeed(7, 3, 42);
    process.env.SHUFFLE_SECRET = SECRETO_B;
    expect(questionOptionsSeed(7, 3, 42)).not.toBe(conA);
  });
});

describe('mezcla y corrección siguen siendo consistentes', () => {
  beforeEach(() => {
    process.env.SHUFFLE_SECRET = SECRETO_A;
  });

  it('fill_in_blank: elegir las opciones correctas mostradas se traduce a los índices reales', () => {
    // Las primeras 2 opciones (índices 0 y 1) son las correctas
    const pregunta = { id: 11, tipo: 'fill_in_blank', opciones: ['sol', 'luna', 'mar', 'tierra', 'aire'], correcta: 2 };
    const mostrada = mezclarOpcionesParaAlumno(pregunta, 7, 3);

    const posicionesElegidas = ['sol', 'luna'].map((texto) => mostrada.opciones.indexOf(texto));
    expect(traducirRespuestaAlumno(pregunta, posicionesElegidas, 7, 3)).toEqual([0, 1]);
  });

  it('matching: la respuesta elegida para cada concepto se traduce a su índice real', () => {
    // Conceptos: 0..1; respuesta del concepto i en opciones[2 + i]
    const pregunta = { id: 12, tipo: 'matching', opciones: ['perro', 'gato', 'ladra', 'maúlla'], correcta: 2 };
    const mostrada = mezclarOpcionesParaAlumno(pregunta, 7, 3);

    const elegidas = ['ladra', 'maúlla'].map((texto) => mostrada.opciones.indexOf(texto));
    expect(traducirRespuestaAlumno(pregunta, elegidas, 7, 3)).toEqual([2, 3]);
  });
});

describe('prepararPreguntaParaAlumno', () => {
  beforeEach(() => {
    process.env.SHUFFLE_SECRET = SECRETO_A;
  });

  it('fill_in_blank no manda correcta', () => {
    const p = prepararPreguntaParaAlumno({ id: 1, tipo: 'fill_in_blank', opciones: ['a', 'b', 'c'], correcta: 1 }, 7, 3);
    expect(p).not.toHaveProperty('correcta');
  });

  it('matching conserva correcta (cantidad de conceptos, que el front necesita)', () => {
    const p = prepararPreguntaParaAlumno({ id: 2, tipo: 'matching', opciones: ['x', 'y', '1', '2'], correcta: 2 }, 7, 3);
    expect(p.correcta).toBe(2);
    expect(p.opciones.slice(0, 2)).toEqual(['x', 'y']);
  });

  it('multiple_choice y multiple_response no mandan correcta ni correctas', () => {
    const mc = prepararPreguntaParaAlumno({ id: 3, tipo: 'multiple_choice', opciones: ['a', 'b'], correcta: 0 }, 7, 3);
    const mr = prepararPreguntaParaAlumno({ id: 4, tipo: 'multiple_response', opciones: ['a', 'b'], correctas: [0, 1] }, 7, 3);
    expect(mc).not.toHaveProperty('correcta');
    expect(mr).not.toHaveProperty('correctas');
  });
});
