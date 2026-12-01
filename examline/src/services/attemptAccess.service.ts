import { type PrismaClient } from "@prisma/client";
import { isWindowOpenForAttempts } from "./examWindow.service.ts";
import { getMinutosExtra } from "./examTimeExtension.service.ts";

/**
 * Controles de acceso del alumno a recursos que sólo deberían existir mientras
 * rinde: los datasets de la parte de programación (tickets #51 y #56) y sus
 * archivos de código (ticket #65).
 *
 * Antes alcanzaba con tener una inscripción no cancelada en una ventana con
 * `activa = true`. Pero `activa` sólo indica que el profesor no desactivó la
 * ventana, no que esté en curso: una ventana programada para la semana que
 * viene ya pasaba el control. Y como no se miraba el intento, se podían pedir
 * los datasets de partes que todavía no se abrieron, o editar archivos después
 * de entregar. La fuente de verdad pasa a ser el intento del alumno.
 */

export interface AccesoError {
  status: number;
  error: string;
  code: string;
}

/**
 * Busca el intento en curso del alumno en ese examen y verifica que pueda
 * seguir rindiendo ahora: intento `en_progreso`, inscripción vigente, ventana
 * abierta (con el tiempo extra que tenga) y la parte actual `en_curso`.
 * Devuelve la parte actual (según `currentPartIndex`, nunca según lo que diga
 * el cliente).
 */
export async function intentoEnCursoDelAlumno(prisma: PrismaClient, userId: number, examId: number) {
  const attempt = await prisma.examAttempt.findFirst({
    where: { userId, examId, estado: "en_progreso" },
    include: {
      examWindow: true,
      exam: { include: { partes: { orderBy: { orden: "asc" } } } },
    },
    orderBy: { id: "desc" },
  });

  if (!attempt || !attempt.examWindow || attempt.examWindowId === null) {
    return { error: { status: 403, error: "No tenés un intento en curso de este examen", code: "NO_ATTEMPT_IN_PROGRESS" } as AccesoError };
  }

  const inscription = await prisma.inscription.findFirst({
    where: { userId, examWindowId: attempt.examWindowId, cancelledAt: null },
  });
  if (!inscription) {
    return { error: { status: 403, error: "No estás inscrito en esta ventana de examen", code: "NOT_ENROLLED" } as AccesoError };
  }

  const minutosExtra = await getMinutosExtra(prisma, attempt.examWindowId, attempt.id);
  if (!isWindowOpenForAttempts(attempt.examWindow, minutosExtra)) {
    return { error: { status: 403, error: "El examen no está disponible en este momento", code: "EXAM_NOT_AVAILABLE" } as AccesoError };
  }

  if (attempt.partStatus !== "en_curso") {
    return { error: { status: 403, error: "La parte actual no está en curso", code: "PART_NOT_IN_PROGRESS" } as AccesoError };
  }

  const parte = attempt.exam.partes[attempt.currentPartIndex];
  if (!parte) {
    return { error: { status: 403, error: "La parte actual no existe", code: "PART_NOT_FOUND" } as AccesoError };
  }

  return { attempt, parte };
}

/**
 * Igual que intentoEnCursoDelAlumno, pero además exige que la parte actual sea
 * de programación: es la única situación en la que el alumno necesita ejecutar
 * código con los datasets del examen o editar sus archivos.
 */
export async function parteDeProgramacionEnCurso(prisma: PrismaClient, userId: number, examId: number) {
  const resultado = await intentoEnCursoDelAlumno(prisma, userId, examId);
  if (resultado.error) return resultado;
  if (resultado.parte!.tipo !== "programming") {
    return { error: { status: 403, error: "La parte actual no es de programación", code: "NOT_PROGRAMMING_PART" } as AccesoError };
  }
  return resultado;
}
