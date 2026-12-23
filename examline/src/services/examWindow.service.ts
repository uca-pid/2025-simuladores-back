import { type PrismaClient } from "@prisma/client";
import { finConExtension, minutosExtraDeVentana } from "./examTimeExtension.service.ts";
import { finalizarIntentosEnCurso } from "./examAttempt.service.ts";

// Ventanas cuyos intentos se están finalizando en este proceso, para que el
// barrido cada 5s y el timer programado no corrijan lo mismo dos veces a la vez.
const finalizandoVentanas = new Set<number>();

// Número fijo para los locks de Postgres de este barrido (el otro es el id de la ventana)
const LOCK_FINALIZAR_VENTANA = 9701;

/**
 * Al vencer una ventana, finaliza y corrige los intentos que quedaron en curso
 * (igual que el cierre manual). Corre en segundo plano para no demorar el
 * barrido ni el request que lo disparó. Con varias instancias del back, el lock
 * de Postgres hace que una sola corra los tests de cada ventana (#97); las demás
 * la saltean. La escritura de cada intento igual es condicional.
 */
export function finalizarIntentosDeVentanaVencida(prisma: PrismaClient, windowId: number): Promise<void> {
  if (finalizandoVentanas.has(windowId)) return Promise.resolve();
  finalizandoVentanas.add(windowId);

  return prisma.$transaction(async (tx) => {
    const [{ ok }] = await tx.$queryRaw<{ ok: boolean }[]>`SELECT pg_try_advisory_xact_lock(${LOCK_FINALIZAR_VENTANA}::int, ${windowId}::int) AS ok`;
    if (!ok) return;
    const { finalizados, total } = await finalizarIntentosEnCurso(prisma, windowId);
    if (total > 0) {
      console.log(`Ventana ${windowId} vencida: ${finalizados}/${total} intentos finalizados`);
    }
  }, { maxWait: 10_000, timeout: 30 * 60_000 })
    .catch(error => console.error(`Error finalizando intentos de la ventana ${windowId}:`, error))
    .finally(() => finalizandoVentanas.delete(windowId));
}

/**
 * Retoma las ventanas finalizadas que todavía tienen intentos en curso, por
 * ejemplo si el proceso se cayó a mitad de la corrección (#97). Los intentos de
 * alumnos dados de baja quedan en curso a propósito (#88): no cuentan, porque si
 * no la ventana se volvería a tomar cada minuto para siempre.
 */
export async function retomarVentanasSinFinalizar(prisma: PrismaClient) {
  const intentos = await prisma.examAttempt.findMany({
    where: { estado: 'en_progreso', examWindow: { is: { estado: 'finalizada' } } },
    select: { examWindowId: true, userId: true }
  });
  if (intentos.length === 0) return;

  const inscripcionesActivas = await prisma.inscription.findMany({
    where: {
      cancelledAt: null,
      OR: intentos.map(intento => ({ examWindowId: intento.examWindowId!, userId: intento.userId }))
    },
    select: { examWindowId: true }
  });
  const ventanas = new Set(inscripcionesActivas.map(inscripcion => inscripcion.examWindowId));
  for (const windowId of ventanas) {
    await finalizarIntentosDeVentanaVencida(prisma, windowId);
  }
}

/**
 * Parsea un string de fecha/hora (con o sin separador 'T') como hora local.
 */
export function parseLocalDate(dateString: string): Date {
  let fecha: string, hora: string;

  if (dateString.includes("T")) {
    [fecha, hora] = dateString.split("T");
  } else {
    [fecha, hora] = dateString.split(" ");
  }

  const [year, month, day] = fecha.split("-").map(Number);
  const [hours, minutes] = hora.split(":").map(Number);

  return new Date(year, month - 1, day, hours, minutes);
}

const CODIGO_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // sin caracteres ambiguos (0/O, 1/I, etc.)

function randomCodigo(length = 6): string {
  let codigo = "";
  for (let i = 0; i < length; i++) {
    codigo += CODIGO_CHARS[Math.floor(Math.random() * CODIGO_CHARS.length)];
  }
  return codigo;
}

/**
 * Genera un código de acceso único para una ExamWindow, usado por los
 * estudiantes para auto-inscribirse sin ver el listado de todas las ventanas.
 */
export async function generateUniqueExamWindowCode(prisma: PrismaClient): Promise<string> {
  let codigo = randomCodigo();
  let existing = await prisma.examWindow.findUnique({ where: { codigo } });

  while (existing) {
    codigo = randomCodigo();
    existing = await prisma.examWindow.findUnique({ where: { codigo } });
  }

  return codigo;
}

/**
 * Indica si una ventana permite rendir en este momento. Las ventanas con tiempo
 * dependen de estado+horario (más los minutos extra que el profesor haya dado a
 * ese alumno o a todos); las sin tiempo, de estar activas y no cerradas por el
 * profesor (al cerrarlas pasan a 'finalizada').
 */
export function isWindowOpenForAttempts(window: {
  activa: boolean;
  sinTiempo: boolean;
  estado: string;
  fechaInicio: Date | null;
  duracion: number | null;
}, minutosExtra = 0): boolean {
  if (!window.activa || window.estado === 'finalizada') {
    return false;
  }
  if (window.sinTiempo) {
    return true;
  }
  const now = new Date();
  const startDate = new Date(window.fechaInicio!);
  const endDate = finConExtension(window, minutosExtra);
  return window.estado === 'en_curso' && now >= startDate && now <= endDate;
}

/** Código corto que el profesor dicta para que los alumnos pasen a la siguiente parte. */
export function generateCodigoParte(): string {
  return randomCodigo(5);
}

// Convierte string de filtro a Date en hora local
export function parseFiltroFecha(dateString: string): Date {
  if (!dateString) throw new Error("No se recibió fecha válida");

  // Solo consideramos la parte de fecha, ignorando hora si existe
  const [fecha] = dateString.split("T");
  const [year, month, day] = fecha.split("-").map(Number);

  return new Date(year, month - 1, day, 0, 0, 0, 0);
}

// Función auxiliar para actualizar estados automáticamente
export async function updateWindowStatuses(
  prisma: PrismaClient,
  profesorId?: number,
  returnChanges = false,
  broadcastChanges = false
) {
  const now = new Date();

  // Obtener ventanas según el profesor (si se especifica) o todas
  const whereClause: any = {};
  if (profesorId) {
    whereClause.exam = { profesorId: profesorId };
  }

  const examWindows = await prisma.examWindow.findMany({
    where: whereClause,
    include: {
      exam: { select: { id: true, titulo: true, profesorId: true } },
      extensionesTiempo: { select: { attemptId: true, minutos: true } }
    }
  });

  let updatedWindows = [];
  const changesByProfesor = new Map();

  for (const window of examWindows) {
    // Saltar ventanas sin tiempo - no tienen transiciones automáticas
    if (window.sinTiempo) {
      continue;
    }

    // Solo procesar ventanas con tiempo
    if (!window.fechaInicio || !window.duracion) {
      continue;
    }

    const startDate = new Date(window.fechaInicio!);
    // La ventana sigue en curso hasta que termina el último alumno con tiempo extra
    const endDate = finConExtension(window, minutosExtraDeVentana(window.extensionesTiempo));
    let newStatus = window.estado;
    let shouldUpdate = false;

    // Lógica de transición automática
    if (now >= startDate && now <= endDate && window.estado !== 'en_curso' && window.estado !== 'finalizada') {
      newStatus = 'en_curso';
      shouldUpdate = true;
    } else if (now > endDate && window.estado !== 'finalizada') {
      newStatus = 'finalizada';
      shouldUpdate = true;
    }

    // Actualizar si hay cambio
    if (shouldUpdate) {
      // Condicional: si otra instancia ya hizo el cambio, ésta no lo repite
      const { count } = await prisma.examWindow.updateMany({
        where: { id: window.id, estado: window.estado },
        data: { estado: newStatus }
      });
      if (count !== 1) continue;

      if (newStatus === 'finalizada') {
        void finalizarIntentosDeVentanaVencida(prisma, window.id);
      }

      const change = {
        id: window.id,
        titulo: (window as any).exam.titulo,
        estadoAnterior: window.estado,
        estadoNuevo: newStatus,
        fechaInicio: window.fechaInicio
      };

      if (returnChanges) {
        updatedWindows.push(change);
      }

      // Agrupar cambios por profesor
      if (broadcastChanges) {
        const windowProfesorId = (window as any).exam.profesorId;
        if (!changesByProfesor.has(windowProfesorId)) {
          changesByProfesor.set(windowProfesorId, []);
        }
        changesByProfesor.get(windowProfesorId).push(change);
      }
    }
  }

  // Notificaciones WebSocket eliminadas - los cambios se reflejan al refrescar

  return updatedWindows;
}

// 🚀 Sistema ULTRA-PRECISO de Latencia en Milisegundos
let scheduledTimeouts = new Map<number, { timeout: NodeJS.Timeout, startTime: bigint, targetTime: bigint }>();
let prismaInstance: PrismaClient | null = null;

// Función de timeout de alta precisión con corrección de drift
const preciseSetTimeout = (callback: () => void, delay: number): NodeJS.Timeout => {
  const startTime = process.hrtime.bigint();
  const targetTime = startTime + BigInt(delay * 1000000); // Convertir ms a nanosegundos

  const checkTime = () => {
    const currentTime = process.hrtime.bigint();
    const remaining = Number(targetTime - currentTime) / 1000000; // Convertir ns a ms

    if (remaining <= 1) { // Si queda 1ms o menos, ejecutar inmediatamente
      callback();
    } else if (remaining < 10) { // Si quedan menos de 10ms, usar setImmediate
      setImmediate(() => {
        const finalTime = process.hrtime.bigint();
        if (finalTime >= targetTime) {
          callback();
        } else {
          setTimeout(callback, Math.max(0, Number(targetTime - finalTime) / 1000000));
        }
      });
    } else {
      // Usar setTimeout con corrección de drift
      setTimeout(checkTime, Math.min(remaining - 5, 100));
    }
  };

  return setTimeout(checkTime, Math.max(1, delay - 5));
};

// Función para programar timeout exacto con precisión de milisegundos
const scheduleExactStateChange = async (windowId: number, changeTime: Date, newState: string, profesorId: number) => {
  if (!prismaInstance) return;

  const now = Date.now();
  const targetTime = changeTime.getTime();
  const delay = targetTime - now;

  // Solo programar si es en el futuro y dentro de las próximas 12 horas
  if (delay > 0 && delay <= 12 * 60 * 60 * 1000) {
    // Cancelar timeout anterior si existe
    const existing = scheduledTimeouts.get(windowId);
    if (existing) {
      clearTimeout(existing.timeout);
    }

    const startTime = process.hrtime.bigint();
    const targetTimeNs = startTime + BigInt(delay * 1000000);

    // Programar timeout de alta precisión
    const timeout = preciseSetTimeout(async () => {
      const executionTime = process.hrtime.bigint();
      const actualDelay = Number(executionTime - startTime) / 1000000;

      try {
        // Broadcast WebSocket eliminado - cambios de estado se reflejan al refrescar

        // Actualizar BD en paralelo
        if (prismaInstance) {
          setImmediate(async () => {
            try {
              // Si mientras tanto el profesor dio más tiempo, no finalizar
              // todavía: la próxima programación usa el fin actualizado.
              if (newState === 'finalizada') {
                const actual = await prismaInstance!.examWindow.findUnique({
                  where: { id: windowId },
                  include: { extensionesTiempo: { select: { attemptId: true, minutos: true } } }
                });
                if (!actual || actual.estado === 'finalizada') return;
                const fin = finConExtension(actual, minutosExtraDeVentana(actual.extensionesTiempo));
                if (Date.now() < fin.getTime()) return;
              }

              const { count } = await prismaInstance!.examWindow.updateMany({
                where: { id: windowId, estado: { not: newState } },
                data: { estado: newState }
              });
              if (count !== 1) return;
              console.log(`💾 BD actualizada para ventana ${windowId}`);

              if (newState === 'finalizada') {
                await finalizarIntentosDeVentanaVencida(prismaInstance!, windowId);
              }
            } catch (error) {
              console.error(`❌ Error BD:`, error);
            }
          });
        }

        // Remover timeout
        scheduledTimeouts.delete(windowId);
      } catch (error) {
        console.error(`❌ Error en cambio programado:`, error);
      }
    }, delay);

    scheduledTimeouts.set(windowId, { timeout, startTime, targetTime: targetTimeNs });
  }
};

// Sistema híbrido: Timeouts exactos + Verificador de respaldo ultra-rápido
export const startMillisecondSystem = (prisma: PrismaClient) => {
  prismaInstance = prisma;

  // 1. Programar cambios exactos inmediatamente
  const scheduleUpcomingChanges = async () => {
    try {
      const now = new Date();
      const next12Hours = new Date(now.getTime() + 12 * 60 * 60 * 1000);

      // Obtener ventanas que van a cambiar en las próximas 12 horas
      const upcomingWindows = await prisma.examWindow.findMany({
        where: {
          OR: [
            {
              estado: 'programada',
              fechaInicio: {
                gte: now,
                lte: next12Hours
              }
            },
            {
              estado: 'en_curso'
            }
          ]
        },
        include: {
          exam: { select: { profesorId: true } },
          extensionesTiempo: { select: { attemptId: true, minutos: true } }
        }
      });

      for (const window of upcomingWindows) {
        if (window.sinTiempo || !window.fechaInicio || !window.duracion) continue;
        const startDate = new Date(window.fechaInicio);
        const endDate = finConExtension(window, minutosExtraDeVentana(window.extensionesTiempo));

        // Programar inicio si está programada
        if (window.estado === 'programada' && startDate > now) {
          await scheduleExactStateChange(
            window.id,
            startDate,
            'en_curso',
            (window.exam as any).profesorId
          );
        }

        // Programar fin si está en curso o va a empezar
        if (endDate > now) {
          await scheduleExactStateChange(
            window.id,
            endDate,
            'finalizada',
            (window.exam as any).profesorId
          );
        }
      }

    } catch (error) {
      console.error('❌ Error programando cambios exactos:', error);
    }
  };

  // Ejecutar inmediatamente
  scheduleUpcomingChanges();

  // 2. Re-programar cambios exactos cada 2 minutos
  setInterval(() => {
    scheduleUpcomingChanges();
  }, 2 * 60 * 1000);

  // 3. Verificador de respaldo ultra-rápido cada 5 segundos
  const backupInterval = setInterval(async () => {
    try {
      await updateWindowStatuses(prisma, undefined, false, true);
    } catch (error) {
      console.error('❌ Error en verificador de respaldo:', error);
    }
  }, 5000); // 5 segundos como respaldo ultra-rápido

  // 4. Cada minuto, retomar ventanas finalizadas con intentos sin finalizar
  setInterval(() => {
    retomarVentanasSinFinalizar(prisma)
      .catch(error => console.error('❌ Error retomando ventanas sin finalizar:', error));
  }, 60 * 1000);

  return { backupInterval };
};
