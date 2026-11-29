/**
 * Preguntas de una parte que le tocaron a un intento. Si la parte sortea
 * preguntas (cantidadPreguntas o pool por dificultad) o el examen las mezcla,
 * `ordenPreguntas` tiene exactamente las del alumno y en su orden: se devuelven
 * solo esas, en ese orden. Si no, son todas las de la parte, en su orden.
 *
 * Se usa para lo que ve el alumno, para exigir que responda todo antes de
 * avanzar y para corregir, así los tres trabajan sobre las mismas preguntas.
 */
export function preguntasDelIntento<T extends { id: number }>(
  preguntas: T[],
  ordenPreguntas: unknown
): T[] {
  if (!Array.isArray(ordenPreguntas)) return preguntas;

  const porId = new Map(preguntas.map(pregunta => [pregunta.id, pregunta]));
  return ordenPreguntas
    .map(id => porId.get(id as number))
    .filter((pregunta): pregunta is T => pregunta !== undefined);
}
