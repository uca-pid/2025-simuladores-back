import { type PrismaClient } from "@prisma/client";

/**
 * Resultado de validar que un estudiante esté inscrito en una ventana activa
 * del examen. Devuelve null si todo está en orden, o un error {status, error}
 * listo para responder.
 */
export interface FilesValidationError {
  status: number;
  error: string;
}

/**
 * Verifica que el examen exista y pertenezca al profesor indicado.
 * Devuelve el examen si es válido, o un error {status, error} listo para responder.
 */
export async function validateExamOwnership(
  prisma: PrismaClient,
  examId: number,
  profesorId: number
) {
  const exam = await prisma.exam.findUnique({
    where: { id: examId },
    select: { profesorId: true }
  });

  if (!exam) {
    return { error: { status: 404, error: 'Examen no encontrado' } as FilesValidationError };
  }

  if (exam.profesorId !== profesorId) {
    return {
      error: {
        status: 403,
        error: 'No tienes permisos para ver archivos de este examen',
        code: 'NOT_OWNER'
      } as FilesValidationError & { code?: string }
    };
  }

  return { exam };
}

/**
 * Obtiene los archivos de un estudiante para un examen (uso de profesores).
 */
export async function getStudentFiles(
  prisma: PrismaClient,
  examId: number,
  studentId: number,
  version: string,
  attemptId?: number
) {
  return prisma.examFile.findMany({
    where: {
      examId,
      userId: studentId,
      version,
      ...(attemptId ? { attemptId } : {})
    },
    select: {
      id: true,
      filename: true,
      content: true,
      version: true,
      attemptId: true,
      partId: true,
      createdAt: true,
      updatedAt: true,
      user: {
        select: {
          id: true,
          nombre: true,
          email: true
        }
      }
    },
    orderBy: {
      updatedAt: 'desc'
    }
  });
}

/**
 * Verifica que el estudiante esté inscrito en una ventana activa del examen.
 * Devuelve null si todo está en orden, o un error {status, error} listo para responder.
 * No aplica ninguna validación para roles distintos de 'student'.
 */
export async function validateStudentInscription(
  prisma: PrismaClient,
  userId: number,
  userRole: string,
  examId: number
): Promise<FilesValidationError | null> {
  if (userRole !== 'student') {
    return null;
  }

  const inscription = await prisma.inscription.findFirst({
    where: {
      userId,
      examWindow: {
        examId,
        activa: true
      },
      cancelledAt: null
    },
    include: { examWindow: true }
  });

  if (!inscription) {
    return { status: 403, error: 'No estás inscrito en una ventana activa de este examen' };
  }

  return null;
}

/**
 * A quién pertenecen los archivos que se leen o escriben: el examen y el usuario,
 * más el intento y la parte en el caso del alumno. Para otros roles (el
 * profesor probando el editor) attemptId y partId son null.
 */
export interface ContextoArchivos {
  examId: number;
  userId: number;
  attemptId: number | null;
  partId: number | null;
}

/**
 * Intento en curso del alumno en ese examen y la parte en la que está. Lo
 * resuelve el servidor (nunca el cliente), así cada parte de programación y
 * cada intento tienen su propio código. Devuelve null si no hay intento en curso.
 */
export async function resolverParteEnCurso(
  prisma: PrismaClient,
  userId: number,
  examId: number
): Promise<{ attemptId: number; partId: number } | null> {
  const attempt = await prisma.examAttempt.findFirst({
    where: { userId, examId, estado: 'en_progreso' },
    orderBy: { startedAt: 'desc' },
    include: { exam: { include: { partes: { orderBy: { orden: 'asc' }, select: { id: true } } } } }
  });
  const parte = attempt?.exam.partes[attempt.currentPartIndex];
  if (!attempt || !parte) return null;
  return { attemptId: attempt.id, partId: parte.id };
}

/** Filtro de Prisma para los archivos de un contexto. */
const whereContexto = (ctx: ContextoArchivos) => ({
  examId: ctx.examId,
  userId: ctx.userId,
  attemptId: ctx.attemptId,
  partId: ctx.partId
});

/**
 * Crea o actualiza un archivo. No usa upsert porque la clave única incluye
 * attemptId/partId, que son null fuera del alumno. Si dos guardados crean el
 * mismo archivo a la vez, el segundo choca con la clave única y actualiza.
 */
async function guardarArchivo(
  prisma: PrismaClient,
  ctx: ContextoArchivos,
  filename: string,
  content: string | undefined,
  version: string
) {
  const where = { ...whereContexto(ctx), filename, version };
  const existente = await prisma.examFile.findFirst({ where });
  if (existente) {
    return prisma.examFile.update({ where: { id: existente.id }, data: { content: content || '' } });
  }
  try {
    return await prisma.examFile.create({ data: { ...where, content: content || '' } });
  } catch (error: any) {
    if (error?.code !== 'P2002') throw error;
    const creadoRecien = await prisma.examFile.findFirst({ where });
    return prisma.examFile.update({ where: { id: creadoRecien!.id }, data: { content: content || '' } });
  }
}

/**
 * Obtiene los archivos del contexto (intento y parte en curso del alumno) en una versión dada.
 */
export async function getFiles(
  prisma: PrismaClient,
  ctx: ContextoArchivos,
  version: string
) {
  return prisma.examFile.findMany({
    where: { ...whereContexto(ctx), version },
    select: {
      id: true,
      filename: true,
      content: true,
      version: true,
      createdAt: true,
      updatedAt: true
    },
    orderBy: {
      updatedAt: 'desc'
    }
  });
}

/**
 * Obtiene un archivo específico del contexto.
 */
export async function getFile(
  prisma: PrismaClient,
  ctx: ContextoArchivos,
  filename: string,
  version: string
) {
  return prisma.examFile.findFirst({
    where: { ...whereContexto(ctx), filename, version }
  });
}

/**
 * Crea o actualiza un archivo del contexto.
 */
export async function saveFile(
  prisma: PrismaClient,
  ctx: ContextoArchivos,
  filename: string,
  content: string,
  version: string
) {
  return guardarArchivo(prisma, ctx, filename, content, version);
}

/**
 * Elimina un archivo del contexto. Devuelve el archivo eliminado, o null si no existía.
 */
export async function deleteFile(
  prisma: PrismaClient,
  ctx: ContextoArchivos,
  filename: string,
  version: string
) {
  const file = await prisma.examFile.findFirst({
    where: { ...whereContexto(ctx), filename, version }
  });

  if (!file) {
    return null;
  }

  await prisma.examFile.delete({
    where: { id: file.id }
  });

  return file;
}

// Límites para los archivos que escribe el alumno (ticket #65)
export const MAX_ARCHIVOS_POR_EXAMEN = 20;
export const MAX_LARGO_NOMBRE_ARCHIVO = 100;
// Por debajo del límite de body de express.json() (100 KB) para que el error sea claro
export const MAX_BYTES_CONTENIDO_ARCHIVO = 64 * 1024;

/**
 * Valida nombre y contenido de un archivo de código del alumno. Los caracteres
 * prohibidos son los mismos que ya rechaza el front al crear un archivo, más
 * caracteres de control y nombres especiales. Devuelve un mensaje para
 * responder 400, o null si está bien.
 */
export function validarArchivoDelAlumno(filename: unknown, content: unknown): string | null {
  if (typeof filename !== 'string' || filename.trim().length === 0) {
    return 'Nombre de archivo requerido';
  }
  if (filename.length > MAX_LARGO_NOMBRE_ARCHIVO) {
    return `El nombre de archivo no puede superar los ${MAX_LARGO_NOMBRE_ARCHIVO} caracteres`;
  }
  if (/[<>:"/\\|?*\u0000-\u001f]/.test(filename) || filename === '.' || filename === '..') {
    return 'Nombre de archivo inválido';
  }
  if (content !== undefined && content !== null && typeof content !== 'string') {
    return 'El contenido del archivo debe ser texto';
  }
  if (typeof content === 'string' && Buffer.byteLength(content, 'utf8') > MAX_BYTES_CONTENIDO_ARCHIVO) {
    return `El archivo supera el tamaño máximo (${MAX_BYTES_CONTENIDO_ARCHIVO / 1024} KB)`;
  }
  return null;
}

/**
 * Si el archivo es nuevo, verifica que el alumno no haya llegado al máximo de
 * archivos en la parte que está rindiendo (los archivos son por intento y
 * parte). Devuelve un mensaje para responder 400, o null.
 */
export async function verificarCupoDeArchivos(
  prisma: PrismaClient,
  ctx: ContextoArchivos,
  filename: string
): Promise<string | null> {
  const existente = await prisma.examFile.findFirst({
    where: { ...whereContexto(ctx), filename, version: 'manual' },
    select: { id: true }
  });
  if (existente) return null;

  const cantidad = await prisma.examFile.count({ where: { ...whereContexto(ctx), version: 'manual' } });
  if (cantidad >= MAX_ARCHIVOS_POR_EXAMEN) {
    return `No se pueden tener más de ${MAX_ARCHIVOS_POR_EXAMEN} archivos en el examen`;
  }
  return null;
}

/**
 * Guarda múltiples archivos como versión de envío ("submission") del contexto
 * (intento y parte en curso del alumno), creando o actualizando cada uno.
 *
 * La versión de envío es un snapshot de lo que el alumno tenía en el editor al
 * finalizar, incluidos los cambios sin guardar: sirve como respaldo para que el
 * profesor la vea si el alumno se olvidó de guardar o tuvo un problema. La
 * corrección automática usa siempre la versión "manual" (lo guardado).
 */
export async function saveSubmissionFiles(
  prisma: PrismaClient,
  ctx: ContextoArchivos,
  files: Array<{ filename: string; content?: string }>
) {
  const savedFiles = [];

  for (const fileData of files) {
    const { filename, content } = fileData;

    if (!filename) {
      continue; // Saltar archivos sin nombre
    }

    savedFiles.push(await guardarArchivo(prisma, ctx, filename, content, 'submission'));
  }

  return savedFiles;
}

/**
 * Verifica que el examen exista y que el usuario sea el profesor propietario.
 * Devuelve el examen si es válido, o un error {status, error} listo para responder.
 */
export async function validateExamOwnerForReferenceSolution(
  prisma: PrismaClient,
  examId: number,
  userId: number,
  action: 'ver' | 'modificar' | 'eliminar'
) {
  const exam = await prisma.exam.findUnique({
    where: { id: examId },
    include: { partes: true }
  });

  if (!exam) {
    return { error: { status: 404, error: 'Examen no encontrado' } as FilesValidationError };
  }

  if (exam.profesorId !== userId) {
    const messages: Record<typeof action, string> = {
      ver: 'No tienes permiso para ver la solución de referencia',
      modificar: 'No tienes permiso para modificar la solución de referencia',
      eliminar: 'No tienes permiso para eliminar archivos de referencia'
    };
    return { error: { status: 403, error: messages[action] } as FilesValidationError };
  }

  return { exam };
}

/**
 * Obtiene los archivos de solución de referencia de un examen.
 */
export async function getReferenceSolutionFiles(
  prisma: PrismaClient,
  examId: number,
  profesorId: number
) {
  return prisma.examFile.findMany({
    where: {
      examId,
      userId: profesorId,
      version: 'reference_solution'
    },
    select: {
      id: true,
      filename: true,
      content: true,
      version: true,
      createdAt: true,
      updatedAt: true
    },
    orderBy: {
      filename: 'asc'
    }
  });
}

/**
 * Guarda/actualiza múltiples archivos de solución de referencia para un examen.
 */
export async function saveReferenceSolutionFiles(
  prisma: PrismaClient,
  examId: number,
  profesorId: number,
  files: Array<{ filename: string; content?: string }>
) {
  const savedFiles = [];

  for (const fileData of files) {
    const { filename, content } = fileData;

    if (!filename) {
      continue;
    }

    const file = await guardarArchivo(
      prisma,
      { examId, userId: profesorId, attemptId: null, partId: null },
      filename,
      content,
      'reference_solution'
    );

    savedFiles.push(file);
  }

  return savedFiles;
}

/**
 * Elimina un archivo de solución de referencia. Devuelve el archivo eliminado,
 * o null si no existía.
 */
export async function deleteReferenceSolutionFile(
  prisma: PrismaClient,
  examId: number,
  profesorId: number,
  filename: string
) {
  const file = await prisma.examFile.findFirst({
    where: {
      examId,
      userId: profesorId,
      filename,
      version: 'reference_solution'
    }
  });

  if (!file) {
    return null;
  }

  await prisma.examFile.delete({
    where: { id: file.id }
  });

  return file;
}
