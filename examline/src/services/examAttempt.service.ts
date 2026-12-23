import { Prisma, type PrismaClient } from "@prisma/client";
import { DatasetFaltanteError, loadExamDatasets } from "./exam.service.ts";
import { finalizarIntentosDeVentanaVencida, isWindowOpenForAttempts } from "./examWindow.service.ts";
import { getMinutosExtra, finConExtension } from "./examTimeExtension.service.ts";
import { traducirRespuestaAlumno } from "../utils/ofuscacionOpciones.ts";
import { respuestaArchivoValida } from "../utils/archivosRespuesta.ts";
import { preguntasDelIntento } from "../utils/preguntasDelIntento.ts";

/**
 * Resultado de validar disponibilidad de una inscripción/ventana para iniciar un intento.
 */
export interface StartAttemptValidationError {
  status: number;
  error: string;
}

export async function validateActiveAttemptEnrollment(
  prisma: PrismaClient,
  userId: number,
  examWindowId: number | null | undefined
): Promise<PartAdvanceError | null> {
  if (examWindowId == null) return null;

  const inscription = await prisma.inscription.findUnique({
    where: { userId_examWindowId: { userId, examWindowId } },
    select: { cancelledAt: true }
  });

  if (!inscription || inscription.cancelledAt) {
    return { status: 403, error: "No estás inscrito en esta ventana de examen" };
  }

  return null;
}

/**
 * Verifica que el estudiante esté inscrito y que la ventana esté disponible para iniciar el intento.
 * Devuelve null si todo está en orden, o un error {status, error} listo para responder.
 */
export async function validateAttemptStart(
  prisma: PrismaClient,
  userId: number,
  examWindowId: number,
  examId: number
): Promise<StartAttemptValidationError | null> {
  const inscription = await prisma.inscription.findUnique({
    where: {
      userId_examWindowId: { userId, examWindowId }
    },
    include: {
      examWindow: true
    }
  });

  if (!inscription || inscription.cancelledAt) {
    return { status: 403, error: "No estás inscrito en esta ventana" };
  }

  // La ventana tiene que ser del examen pedido: si no, un alumno inscripto en la
  // ventana de un examen podría iniciar un intento de cualquier otro.
  if (inscription.examWindow.examId !== examId) {
    return { status: 403, error: "Esta ventana no corresponde a este examen" };
  }

  // Verificar que la ventana esté activa
  if (!inscription.examWindow.activa) {
    return { status: 403, error: "Esta ventana de examen ha sido desactivada por el profesor" };
  }

  // Verificar disponibilidad del examen (horario más el tiempo extra que tenga
  // el alumno si ya había empezado, o cierre manual del profesor)
  let minutosExtra = 0;
  if (!inscription.examWindow.sinTiempo) {
    const intento = await prisma.examAttempt.findFirst({
      where: { userId, examWindowId },
      select: { id: true }
    });
    minutosExtra = await getMinutosExtra(prisma, examWindowId, intento?.id);
  }
  if (!isWindowOpenForAttempts(inscription.examWindow, minutosExtra)) {
    return { status: 403, error: "El examen no está disponible" };
  }

  return null;
}

/** Baraja un array in-place con Fisher-Yates y lo devuelve (nuevo array, no muta el original). */
function shuffle<T>(arr: T[]): T[] {
  const copia = [...arr];
  for (let i = copia.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copia[i], copia[j]] = [copia[j], copia[i]];
  }
  return copia;
}

/** Una parte tiene pool balanceado si definió alguna cantidad por dificultad (0 es válido). */
function tienePoolBalanceado(parte: { cantidadFaciles: number | null; cantidadMedias: number | null; cantidadDificiles: number | null }) {
  return parte.cantidadFaciles !== null || parte.cantidadMedias !== null || parte.cantidadDificiles !== null;
}

/**
 * Determina qué preguntas le tocan a un alumno para una parte dada. Si la parte no tiene
 * pool balanceado configurado, devuelve todas sus preguntas (comportamiento legacy). Si lo
 * tiene, sortea aleatoriamente `cantidadX` preguntas de cada nivel de dificultad del pool
 * completo de esa parte -- así todos los alumnos reciben la misma cantidad de fáciles/medias/
 * difíciles, sin importar qué preguntas puntuales les tocaron (sorteo justo, ver conversación).
 */
function seleccionarPreguntasDeParte<T extends { id: number; dificultad: string }>(
  parte: { preguntas: T[]; cantidadFaciles: number | null; cantidadMedias: number | null; cantidadDificiles: number | null; cantidadPreguntas: number | null }
): T[] {
  if (parte.cantidadPreguntas !== null) {
    const idsSeleccionados = new Set(
      shuffle(parte.preguntas).slice(0, parte.cantidadPreguntas).map(pregunta => pregunta.id)
    );
    return parte.preguntas.filter(pregunta => idsSeleccionados.has(pregunta.id));
  }
  if (!tienePoolBalanceado(parte)) {
    return parte.preguntas;
  }

  const porNivel = (nivel: string) => parte.preguntas.filter(p => p.dificultad === nivel);
  const tomarAlAzar = (pool: T[], cantidad: number | null) => shuffle(pool).slice(0, cantidad ?? 0);

  const seleccionadas = [
    ...tomarAlAzar(porNivel('facil'), parte.cantidadFaciles),
    ...tomarAlAzar(porNivel('media'), parte.cantidadMedias),
    ...tomarAlAzar(porNivel('dificil'), parte.cantidadDificiles),
  ];

  // La dificultad define el pool del que se elige, no el orden de presentación.
  // Si el examen no está configurado como aleatorio, el orden debe seguir siendo
  // el establecido por el profesor.
  const idsSeleccionados = new Set(seleccionadas.map(pregunta => pregunta.id));
  return parte.preguntas.filter(pregunta => idsSeleccionados.has(pregunta.id));
}

/**
 * Busca un intento existente para userId/examId/examWindowId (o crea uno nuevo si no existe),
 * generando el orden aleatorio de preguntas cuando corresponda. Maneja la condición de carrera
 * en la creación mediante el código de error P2002 de Prisma.
 */
export async function findOrCreateAttempt(
  prisma: PrismaClient,
  userId: number,
  examId: number,
  examWindowId: number | null | undefined
) {
  // Verificar si ya existe un intento
  // Usar findFirst en lugar de findUnique para manejar mejor el null
  const existingAttempt = await prisma.examAttempt.findFirst({
    where: {
      userId,
      examId,
      examWindowId: examWindowId || null
    }
  });

  if (existingAttempt) {
    return existingAttempt;
  }

  // Obtener el examen para verificar si tiene orden aleatorio
  const exam = await prisma.exam.findUnique({
    where: { id: examId },
    include: { partes: { include: { preguntas: true }, orderBy: { orden: 'asc' } } }
  });

  if (!exam) {
    return null;
  }

  // Preparar datos del intento
  const attemptData: any = {
    userId,
    examId,
    examWindowId: examWindowId ?? null,
    respuestas: {},
    estado: "en_progreso",
    lastActivityAt: new Date()
  };

  // Para cada parte: si tiene pool balanceado configurado (cantidadFaciles/Medias/Dificiles),
  // sortea esa cantidad de cada nivel de dificultad del pool completo de `preguntas` de esa
  // parte. Si no, usa todas las preguntas de la parte tal cual (comportamiento legacy).
  // Dentro de cada parte el resultado se mezcla si el examen tiene ordenAleatorio, preservando
  // siempre el orden entre partes.
  const poolSeleccionado = exam.partes.flatMap(p => seleccionarPreguntasDeParte(p));

  if (exam.ordenAleatorio || exam.partes.some(p => tienePoolBalanceado(p) || p.cantidadPreguntas !== null)) {
    const preguntaIds = exam.ordenAleatorio ? shuffle(poolSeleccionado.map(p => p.id)) : poolSeleccionado.map(p => p.id);
    attemptData.ordenPreguntas = preguntaIds;
  }

  // Crear nuevo intento con manejo de race condition
  try {
    const attempt = await prisma.examAttempt.create({
      data: attemptData
    });
    return attempt;
  } catch (createError: any) {
    // Si falla por constraint único (race condition), buscar el intento existente
    if (createError.code === 'P2002') {
      const retryAttempt = await prisma.examAttempt.findFirst({
        where: {
          userId,
          examId,
          examWindowId: examWindowId || null
        }
      });
      if (retryAttempt) {
        return retryAttempt;
      }
    }
    throw createError;
  }
}

/**
 * Puntos que vale un test case. Los exámenes guardados antes de validar este
 * campo pueden tener `puntos` vacío (""), en 0 o como texto: si no es un número
 * mayor a 0, el test vale 1 (así "" no concatena strings en la suma).
 */
export function puntosDeTestCase(testCase: { puntos?: unknown }): number {
  const puntos = Number(testCase?.puntos);
  return Number.isFinite(puntos) && puntos > 0 ? puntos : 1;
}

/**
 * Ejecuta los test cases de un examen de programación contra el código enviado y devuelve
 * el puntaje (porcentaje de tests pasados) junto con el detalle de cada test.
 */
export async function evaluateProgrammingTestCases(
  codigo: string,
  lenguajeProgramacion: string,
  testCases: any[],
  datasets?: Array<{ name: string; content: string }>
): Promise<{ puntaje: number; testResults: any[] }> {
  const CodeExecutionService = (await import('./codeExecution.service.ts')).default;
  const codeExecutionService = new CodeExecutionService();

  let puntosObtenidos = 0;
  const totalPuntos = testCases.reduce((acc, tc) => acc + puntosDeTestCase(tc), 0);
  const testResults: any[] = [];

  for (const testCase of testCases) {
    try {
      const result = await codeExecutionService.executeCode(
        codigo,
        lenguajeProgramacion as 'python' | 'javascript' | 'c',
        {
          input: testCase.input || '',
          timeout: 10000,
          datasets
        }
      );

      // Comparar output (eliminar espacios en blanco extra)
      const expectedOutput = (testCase.expectedOutput || '').replace(/\r\n/g, '\n').trim();
      const actualOutput = (result.output || '').replace(/\r\n/g, '\n').trim();
      const passed = actualOutput === expectedOutput && result.exitCode === 0;

      if (passed) {
        puntosObtenidos += puntosDeTestCase(testCase);
      }

      testResults.push({
        description: testCase.description || 'Test sin descripción',
        passed,
        expected: expectedOutput,
        actual: actualOutput,
        error: result.error,
        executionTime: result.executionTime
      });
    } catch (error: any) {
      if (error?.name === 'EjecucionNoDisponibleError') throw error;
      console.error('Error ejecutando test case:', error);
      testResults.push({
        description: testCase.description || 'Test sin descripción',
        passed: false,
        expected: testCase.expectedOutput,
        actual: '',
        error: error.message,
        executionTime: 0
      });
    }
  }

  // Calcular puntaje como porcentaje de puntos obtenidos sobre el total
  // (si ningún test case tiene `puntos` propio, todos valen 1 y esto
  // equivale al viejo cálculo de tests pasados / total tests).
  const puntajePorcentaje = totalPuntos > 0 ? (puntosObtenidos / totalPuntos) * 100 : 0;

  return { puntaje: puntajePorcentaje, testResults };
}

/**
 * Resultado de preparar los datos de actualización para finalizar un intento de examen
 * de tipo 'programming'.
 */
export interface ProgrammingFinishResult {
  error?: { status: number; error: string };
  updateData?: any;
}

/**
 * Prepara los datos de actualización necesarios para finalizar un intento de un examen
 * de tipo 'programming': localiza el archivo principal guardado manualmente, y si el
 * examen tiene test cases, los ejecuta para calcular el puntaje automático.
 */
export async function prepareProgrammingFinishData(
  prisma: PrismaClient,
  attempt: { examId: number; userId: number; partId: number; attemptId: number }
): Promise<ProgrammingFinishResult> {
  // 🔒 Obtener el archivo principal guardado manualmente
  // Convención: main.py (Python), main.js (JavaScript) o main.c (C)
  const exam = await prisma.examPart.findUnique({
    where: { id: attempt.partId }
  });

  if (!exam) {
    return { error: { status: 404, error: "Parte de examen no encontrada" } };
  }

  // Determinar el nombre del archivo principal según el lenguaje
  const MAIN_FILE_NAMES: Record<string, string> = { python: 'main.py', javascript: 'main.js', c: 'main.c' };
  const mainFileName = MAIN_FILE_NAMES[exam.lenguajeProgramacion as string] || 'main.js';

  // Buscar el archivo principal guardado manualmente (versión "manual") de
  // este intento y esta parte: no el de otra parte ni el de un intento anterior
  const mainFile = await prisma.examFile.findFirst({
    where: {
      examId: attempt.examId,
      userId: attempt.userId,
      attemptId: attempt.attemptId,
      partId: attempt.partId,
      filename: mainFileName,
      version: 'manual'
    },
    orderBy: {
      updatedAt: 'desc' // Obtener la versión más reciente
    }
  });

  // Validar que existe el archivo principal (permite contenido vacío)
  if (!mainFile) {
    return {
      error: {
        status: 400,
        error: `Debes guardar el archivo principal "${mainFileName}" antes de finalizar el examen`
      }
    };
  }

  // Usar el contenido del archivo guardado manualmente (puede estar vacío)
  const codigoParaEvaluar = mainFile.content || '';
  const updateData: any = { codigoProgramacion: codigoParaEvaluar };

  // Evaluación automática con test cases. Si la ejecución no está disponible
  // (producción con EJECUCION_CODIGO=local, ticket #44) no se corren los tests:
  // el intento queda sin puntaje automático para que el profesor lo corrija a
  // mano, en vez de ponerle 0 por un problema del servidor.
  const { ejecucionDisponible } = await import('./codeExecution.service.ts');
  if (!ejecucionDisponible()) {
    console.warn(`Corrección automática omitida (ejecución de código no disponible): examen ${attempt.examId}, alumno ${attempt.userId}`);
  } else if (exam.testCases && Array.isArray(exam.testCases) && exam.testCases.length > 0) {
    // Los datasets de la parte (CSV/TXT) se dejan junto al código del alumno
    // para que open("archivo.csv") funcione igual que durante el examen.
    // Si falta un dataset, el intento queda sin puntaje automático para que lo
    // corrija el profesor, en vez de sacar 0 por correr sin el archivo.
    let datasets;
    try {
      datasets = await loadExamDatasets(exam);
    } catch (error) {
      if (!(error instanceof DatasetFaltanteError)) throw error;
      console.warn(`Corrección automática omitida (${error.message}): examen ${attempt.examId}, alumno ${attempt.userId}`);
    }
    if (datasets) {
      const { puntaje, testResults } = await evaluateProgrammingTestCases(
        codigoParaEvaluar,
        exam.lenguajeProgramacion as string,
        exam.testCases as any[],
        datasets
      );

      updateData.puntaje = puntaje;
      updateData.testResults = testResults;
    }
  }

  return { updateData };
}

/**
 * Prepara los datos de actualización necesarios para finalizar un intento de un examen
 * de tipo 'multiple_choice': guarda las respuestas del estudiante en RespuestaEstudiante
 * y calcula el puntaje automático comparando contra las respuestas correctas.
 */
/**
 * true si la respuesta (en índices reales, ya traducida) es correcta. Es el
 * mismo criterio con el que se corrige la parte (prepareMultipleChoiceFinishData)
 * y se usa también para mostrarle al alumno qué contestó bien, sin revelarle
 * cuál era la respuesta correcta.
 */
export function esRespuestaCorrecta(pregunta: any, respuestaEstudiante: any): boolean {
  if (respuestaEstudiante === undefined || respuestaEstudiante === null) return false;
  // Evaluar según el tipo de pregunta
  if (pregunta.tipo === 'fill_in_blank') {
    // Para fill_in_blank, la respuesta debe ser un array con los ÍNDICES de las respuestas correctas en orden
    if (Array.isArray(respuestaEstudiante) && Array.isArray(pregunta.opciones)) {
      // pregunta.correcta indica cuántas respuestas correctas hay
      // Las primeras N opciones son las correctas (en orden)
      const numRespuestasCorrectas = pregunta.correcta || 0;
      const respuestasCorrectasTexto = pregunta.opciones.slice(0, numRespuestasCorrectas);

      // Verificar que el estudiante seleccionó el número correcto de opciones
      if (respuestaEstudiante.length === numRespuestasCorrectas) {
        // Convertir los índices del estudiante a los textos de las respuestas
        const respuestasEstudianteTexto = respuestaEstudiante.map((indice: number) => {
          // Validar que el índice está en rango
          if (indice >= 0 && indice < pregunta.opciones.length) {
            return pregunta.opciones[indice];
          }
          return null;
        });

        // Verificar que cada respuesta esté en la posición correcta comparando los textos
        let todasCorrectas = true;
        for (let i = 0; i < numRespuestasCorrectas; i++) {
          const estudianteTexto = String(respuestasEstudianteTexto[i] || '').trim();
          const correctaTexto = String(respuestasCorrectasTexto[i] || '').trim();
          if (estudianteTexto !== correctaTexto) {
            todasCorrectas = false;
            break;
          }
        }

        if (todasCorrectas) {
          return true;
        }
      }
    }
  } else if (pregunta.tipo === 'matching') {
    // Para matching, la respuesta es un array donde cada índice representa un concepto
    // y el valor es el índice de la respuesta seleccionada
    // Formato: [respuestaParaConcepto0, respuestaParaConcepto1, ...]
    if (Array.isArray(respuestaEstudiante) && Array.isArray(pregunta.opciones)) {
      const numConceptos = pregunta.correcta || 0;

      // Verificar que el estudiante respondió para todos los conceptos
      if (respuestaEstudiante.length === numConceptos) {
        let todasCorrectas = true;

        // Verificar cada emparejamiento
        for (let i = 0; i < numConceptos; i++) {
          // La respuesta correcta para el concepto i es la que está en la posición (correcta + i)
          const indiceRespuestaCorrecta = numConceptos + i;
          const indiceRespuestaEstudiante = respuestaEstudiante[i];

          // Comparar los índices de las respuestas
          if (indiceRespuestaEstudiante !== indiceRespuestaCorrecta) {
            todasCorrectas = false;
            break;
          }
        }

        if (todasCorrectas) {
          return true;
        }
      }
    }
  } else if (pregunta.tipo === 'short_answer') {
    // La respuesta aceptable se compara sin distinguir mayúsculas/espacios extra;
    // `opciones` tiene todas las variantes de respuesta aceptadas por el profesor.
    if (Array.isArray(pregunta.opciones)) {
      const estudianteTexto = String(respuestaEstudiante || '').trim().toLowerCase();
      const aceptadas = pregunta.opciones.map((o: string) => String(o || '').trim().toLowerCase());
      if (estudianteTexto && aceptadas.includes(estudianteTexto)) {
        return true;
      }
    }
  } else if (pregunta.tipo === 'numeric') {
    // opciones = [valorCorrecto, tolerancia]
    if (Array.isArray(pregunta.opciones)) {
      const valorCorrecto = Number(pregunta.opciones[0]);
      const tolerancia = Number(pregunta.opciones[1]) || 0;
      // Number('') da 0: en blanco es sin responder, no el valor 0
      const enBlanco = typeof respuestaEstudiante !== 'number' && String(respuestaEstudiante).trim() === '';
      const valorEstudiante = Number(respuestaEstudiante);
      if (!enBlanco && !isNaN(valorEstudiante) && Math.abs(valorEstudiante - valorCorrecto) <= tolerancia) {
        return true;
      }
    }
  } else if (pregunta.tipo === 'multiple_response') {
    // Selección múltiple (checkbox): correcta solo si marcó EXACTAMENTE el
    // mismo conjunto de opciones que `correctas` (sin importar el orden).
    if (Array.isArray(respuestaEstudiante) && Array.isArray(pregunta.correctas)) {
      const marcadas = [...respuestaEstudiante].sort((a, b) => a - b);
      const esperadas = [...pregunta.correctas].sort((a: number, b: number) => a - b);
      const mismoConjunto = marcadas.length === esperadas.length &&
        marcadas.every((v, idx) => v === esperadas[idx]);
      if (mismoConjunto) {
        return true;
      }
    }
  } else {
    // Para multiple_choice y true_false, comparar índice directamente
    if (respuestaEstudiante === pregunta.correcta) {
      return true;
    }
  }
  return false;
}

export async function prepareMultipleChoiceFinishData(
  prisma: PrismaClient,
  attemptId: number,
  partId: number,
  respuestasMostradas: any
): Promise<any> {
  const updateData: any = {};

  const parte = await prisma.examPart.findUnique({
    where: { id: partId },
    include: { preguntas: true }
  });
  const attempt = await prisma.examAttempt.findUnique({ where: { id: attemptId } });

  // El alumno ve las opciones mezcladas y responde con posiciones mostradas:
  // se traducen a índices reales antes de guardar y corregir (ver ofuscacionOpciones.ts)
  let respuestas = respuestasMostradas;
  if (respuestasMostradas && typeof respuestasMostradas === 'object' && parte && attempt) {
    const porId = new Map(parte.preguntas.map(p => [p.id, p]));
    respuestas = Object.fromEntries(Object.entries(respuestasMostradas).flatMap(([preguntaId, valor]) => {
      const pregunta = porId.get(parseInt(preguntaId));
      // Archivo: sólo uno propio subido con /upload-answer-file. Otro link (por
      // ejemplo a un documento que se sigue editando) queda como sin adjuntar.
      if (pregunta?.tipo === 'file_upload') {
        const archivo = respuestaArchivoValida(valor, attempt.userId);
        return archivo ? [[preguntaId, archivo]] : [];
      }
      return [[preguntaId, pregunta ? traducirRespuestaAlumno(pregunta, valor, attempt.userId, attempt.examId) : valor]];
    }));
  }

  // Guardar respuestas en la nueva tabla RespuestaEstudiante
  if (respuestas && typeof respuestas === 'object') {
    const respuestasArray = Object.entries(respuestas).map(([preguntaId, valor]) => ({
      attemptId,
      preguntaId: parseInt(preguntaId),
      valor
    }));

    // Crear todas las respuestas en batch
    await prisma.respuestaEstudiante.createMany({
      data: respuestasArray,
      skipDuplicates: true
    });
  }

  // Calcular puntaje automáticamente (solo sobre las preguntas de esta parte).
  // Si el examen usa pool balanceado y/o orden aleatorio, `ordenPreguntas` tiene
  // exactamente el subconjunto de preguntas que le tocó a ESTE alumno (puede ser
  // menor al pool completo de la parte). Hay que calificar solo sobre esas,
  // nunca sobre el pool entero, o el denominador quedaría mal para el alumno.
  const preguntasAEvaluar = parte ? preguntasDelIntento(parte.preguntas, attempt?.ordenPreguntas) : undefined;

  if (preguntasAEvaluar && preguntasAEvaluar.length > 0) {
    // Puntaje ponderado: cada pregunta auto-corregible suma su `puntos` (peso)
    // si la respuesta es correcta, sobre el total de puntos posibles (no la
    // cantidad de preguntas) -- así una pregunta que vale más pesa más en la nota.
    let puntosObtenidos = 0;

    // Essay y Archivo Adjunto no tienen corrección automática: el profesor las
    // califica manualmente (ver ManualGradingModal). No entran en este cálculo;
    // el profesor ajusta la nota final con `calificacionManual` una vez leídas.
    const preguntasAutoCorregibles = preguntasAEvaluar.filter(
      p => p.tipo !== 'essay' && p.tipo !== 'file_upload'
    );
    const totalPuntos = preguntasAutoCorregibles.reduce((sum, p) => sum + (p.puntos || 1), 0);

    // IMPORTANTE: Las respuestas ahora vienen con preguntaId como key (no índice)
    // para soportar orden aleatorio de preguntas
    preguntasAutoCorregibles.forEach((pregunta) => {
      if (esRespuestaCorrecta(pregunta, respuestas?.[pregunta.id])) {
        puntosObtenidos += (pregunta.puntos || 1);
      }
    });

    // Calcular puntaje sobre 100 (si la parte es 100% essay/archivo adjunto, queda
    // en null hasta que el profesor la corrija manualmente).
    if (totalPuntos > 0) {
      const puntaje = (puntosObtenidos / totalPuntos) * 100;
      updateData.puntaje = puntaje;
    }
  }

  return updateData;
}

export interface PartAdvanceError {
  status: number;
  error: string;
}

/**
 * Verifica que el intento exista, pertenezca al usuario, y que la ventana
 * (si tiene tiempo) siga vigente. Devuelve el intento con exam+partes+examWindow.
 */
async function loadAttemptForPartTransition(
  prisma: PrismaClient,
  attemptId: number,
  userId: number
) {
  const attempt = await prisma.examAttempt.findUnique({
    where: { id: attemptId },
    include: {
      exam: { include: { partes: { include: { preguntas: true }, orderBy: { orden: 'asc' } } } },
      examWindow: true
    }
  });

  if (!attempt) {
    return { error: { status: 404, error: "Intento no encontrado" } as PartAdvanceError };
  }

  if (attempt.userId !== userId) {
    return { error: { status: 403, error: "No autorizado" } as PartAdvanceError };
  }

  // Desde #52 no se crean intentos sin ventana; los viejos no se pueden seguir
  // avanzando porque no hay inscripción ni horario contra los cuales validarlos
  if (!attempt.examWindow) {
    return { error: { status: 403, error: "Este intento no pertenece a ninguna ventana de examen" } as PartAdvanceError };
  }

  const enrollmentError = await validateActiveAttemptEnrollment(prisma, userId, attempt.examWindowId);
  if (enrollmentError) return { error: enrollmentError };

  const minutosExtra = attempt.examWindow.sinTiempo ? 0 : await getMinutosExtra(prisma, attempt.examWindow.id, attempt.id);
  if (!isWindowOpenForAttempts(attempt.examWindow, minutosExtra)) {
    return { error: { status: 403, error: "El examen no está disponible en este momento" } as PartAdvanceError };
  }

  return { attempt };
}

/**
 * Avanza el intento: valida que la parte en curso esté completa (todas sus
 * preguntas multiple_choice respondidas, o el archivo principal guardado para
 * programación vía prepareProgrammingFinishData) y, según si es la última
 * parte, finaliza el intento completo o lo deja a la espera de "continuar".
 *
 * El índice de parte SIEMPRE se deriva de currentPartIndex en servidor —
 * nunca se confía en un índice provisto por el cliente, para que un
 * estudiante no pueda saltar partes ni reabrir una ya cerrada.
 */
/** Puntaje de cada parte cerrada (índice → puntaje; null si la parte no tiene nota automática). */
type PuntajesPartes = Record<string, number | null>;

/**
 * Lee los puntajes por parte de un intento. Los intentos que empezaron antes de
 * existir `puntajesPartes` solo tienen en `puntaje` el de la última parte
 * cerrada: se usa como mejor aproximación para esa parte.
 */
function leerPuntajesPartes(attempt: {
  puntajesPartes: Prisma.JsonValue | null;
  puntaje: number | null;
  currentPartIndex: number;
  partStatus: string;
}): PuntajesPartes {
  if (attempt.puntajesPartes && typeof attempt.puntajesPartes === 'object' && !Array.isArray(attempt.puntajesPartes)) {
    return { ...(attempt.puntajesPartes as PuntajesPartes) };
  }
  const ultimaCerrada = attempt.partStatus === 'esperando_continuar'
    ? attempt.currentPartIndex
    : attempt.currentPartIndex - 1;
  if (ultimaCerrada >= 0 && typeof attempt.puntaje === 'number') {
    return { [ultimaCerrada]: attempt.puntaje };
  }
  return {};
}

/**
 * Nota final: promedio simple de todas las partes del examen (no pondera por
 * cantidad de preguntas ni test cases). Una parte sin puntaje registrado (no
 * la llegó a abrir) cuenta 0; una parte cerrada sin nota automática (null) no
 * entra en el promedio. Devuelve undefined si ninguna parte tiene nota.
 */
export function calcularPuntajeFinal(puntajes: PuntajesPartes, totalPartes: number): number | undefined {
  const notas: number[] = [];
  for (let i = 0; i < totalPartes; i++) {
    const puntaje = puntajes[i];
    if (puntaje === null) continue;
    notas.push(typeof puntaje === 'number' ? puntaje : 0);
  }
  const hayAlgunaNota = Object.values(puntajes).some(p => typeof p === 'number');
  if (!hayAlgunaNota || notas.length === 0) return undefined;
  return notas.reduce((a, b) => a + b, 0) / notas.length;
}

export async function advancePart(
  prisma: PrismaClient,
  attemptId: number,
  userId: number,
  body: { respuestas?: any; codigoProgramacion?: string }
) {
  const loaded = await loadAttemptForPartTransition(prisma, attemptId, userId);
  if (loaded.error) return { error: loaded.error };
  const attempt = loaded.attempt!;

  if (attempt.estado !== 'en_progreso') {
    return { error: { status: 400, error: "El intento ya fue finalizado" } as PartAdvanceError };
  }

  if (attempt.partStatus !== 'en_curso') {
    return { error: { status: 400, error: "La parte actual no está en curso" } as PartAdvanceError };
  }

  const partes = attempt.exam.partes;
  const parte = partes[attempt.currentPartIndex];
  if (!parte) {
    return { error: { status: 400, error: "Índice de parte inválido" } as PartAdvanceError };
  }

  if (parte.tipo === 'multiple_choice') {
    const respuestas = body.respuestas || {};
    // Solo las preguntas que le tocaron al alumno: con pool sorteado no ve el resto
    const preguntaIds = preguntasDelIntento(parte.preguntas, attempt.ordenPreguntas).map(p => p.id);
    const respondidas = new Set(Object.keys(respuestas).map(k => parseInt(k)));
    const faltantes = preguntaIds.filter(id => !respondidas.has(id));
    if (faltantes.length > 0) {
      return {
        error: {
          status: 400,
          error: "Debes responder todas las preguntas de esta parte antes de continuar"
        } as PartAdvanceError
      };
    }
  }

  const isLastPart = attempt.currentPartIndex === partes.length - 1;

  // Datos de esta parte que se van agregando al intento (puntaje se agrega
  // como promedio simple entre partes al finalizar).
  let partUpdateData: any = {};
  let partScore: number | undefined;

  if (parte.tipo === 'multiple_choice') {
    partUpdateData = await prepareMultipleChoiceFinishData(prisma, attemptId, parte.id, body.respuestas);
    partScore = partUpdateData.puntaje;
  } else if (parte.tipo === 'programming') {
    const result = await prepareProgrammingFinishData(prisma, {
      examId: attempt.examId,
      userId,
      partId: parte.id,
      attemptId
    });
    if (result.error) {
      return { error: result.error as PartAdvanceError };
    }
    partUpdateData = result.updateData || {};
    partScore = partUpdateData.puntaje;
  }

  // Cada parte cerrada guarda su propio puntaje; la nota final los promedia todos.
  const puntajesPartes = leerPuntajesPartes(attempt);
  puntajesPartes[attempt.currentPartIndex] = typeof partScore === 'number' ? partScore : null;

  if (!isLastPart) {
    const updated = await actualizarSiNoCambio(prisma, attempt, {
      partStatus: 'esperando_continuar',
      respuestasBorrador: Prisma.DbNull,
      puntajesPartes,
      ...(partUpdateData.codigoProgramacion ? { codigoProgramacion: partUpdateData.codigoProgramacion } : {}),
      ...(partScore !== undefined ? { puntaje: partScore } : {})
    });
    if (!updated) return { error: { status: 409, error: "El intento cambió mientras tanto, recargá la página" } as PartAdvanceError };
    return { attempt: updated };
  }

  // Última parte: finalizar el intento completo con el promedio de todas las partes.
  const finalScore = calcularPuntajeFinal(puntajesPartes, partes.length);

  const updated = await actualizarSiNoCambio(prisma, attempt, {
    estado: 'finalizado',
    partStatus: 'finalizada',
    finishedAt: new Date(),
    respuestasBorrador: Prisma.DbNull,
    puntajesPartes,
    ...(partUpdateData.codigoProgramacion ? { codigoProgramacion: partUpdateData.codigoProgramacion } : {}),
    ...(partUpdateData.testResults ? { testResults: partUpdateData.testResults } : {}),
    ...(finalScore !== undefined ? { puntaje: finalScore } : {})
  });
  if (!updated) return { error: { status: 409, error: "El intento cambió mientras tanto, recargá la página" } as PartAdvanceError };

  return { attempt: updated };
}

// Actualiza el intento sólo si sigue como se leyó: con dos pedidos al mismo
// tiempo, sólo uno cierra o avanza la parte (#96)
async function actualizarSiNoCambio(
  prisma: PrismaClient,
  attempt: { id: number; currentPartIndex: number; partStatus: string },
  data: Prisma.ExamAttemptUpdateManyMutationInput
) {
  const { count } = await prisma.examAttempt.updateMany({
    where: { id: attempt.id, estado: 'en_progreso', currentPartIndex: attempt.currentPartIndex, partStatus: attempt.partStatus },
    data
  });
  if (count !== 1) return null;
  return prisma.examAttempt.findUnique({ where: { id: attempt.id } });
}

/**
 * Confirma el paso a la siguiente parte tras el "esperando_continuar" de
 * advancePart. El índice siempre avanza en +1 exactamente: no hay índice
 * objetivo provisto por el cliente, así que no hay forma de saltar partes.
 */
export async function continueToNextPart(
  prisma: PrismaClient,
  attemptId: number,
  userId: number,
  codigo?: string
) {
  const loaded = await loadAttemptForPartTransition(prisma, attemptId, userId);
  if (loaded.error) return { error: loaded.error };
  const attempt = loaded.attempt!;

  if (attempt.partStatus !== 'esperando_continuar') {
    return { error: { status: 400, error: "No hay una parte esperando continuar" } as PartAdvanceError };
  }

  const nextIndex = attempt.currentPartIndex + 1;
  if (nextIndex >= attempt.exam.partes.length) {
    return { error: { status: 400, error: "No hay una siguiente parte" } as PartAdvanceError };
  }

  // Modo "manual": la siguiente parte tiene que estar habilitada por el
  // profesor (para todos o para este alumno). Modo "codigo": el alumno tiene
  // que ingresar el código que dicta el profesor.
  if (attempt.examWindow && !isNextPartUnlocked(attempt.examWindow, attempt, nextIndex)) {
    if (attempt.examWindow.modoAvanceParte !== 'codigo') {
      return { error: { status: 403, error: "Esperá a que el profesor habilite la siguiente parte" } as PartAdvanceError };
    }
    const codigoIngresado = (codigo || '').trim().toUpperCase();
    if (!codigoIngresado) {
      return { error: { status: 403, error: "Ingresá el código que te indique el profesor" } as PartAdvanceError };
    }
    if (codigoIngresado !== attempt.examWindow.codigoParte) {
      return { error: { status: 403, error: "Código incorrecto" } as PartAdvanceError };
    }
  }

  const updated = await actualizarSiNoCambio(prisma, attempt, {
    currentPartIndex: nextIndex,
    partStatus: 'en_curso'
  });
  if (!updated) return { error: { status: 409, error: "El intento cambió mientras tanto, recargá la página" } as PartAdvanceError };

  return { attempt: updated };
}

/** La parte `partIndex` (0-based) se puede abrir sin código. */
function isNextPartUnlocked(
  window: { modoAvanceParte: string; partesHabilitadas: number },
  attempt: { partesHabilitadas: number },
  partIndex: number
): boolean {
  if (window.modoAvanceParte === 'manual') {
    return partIndex < window.partesHabilitadas || partIndex < attempt.partesHabilitadas;
  }
  if (window.modoAvanceParte === 'codigo') {
    return false;
  }
  return true;
}

/**
 * Alumnos de una ventana que terminaron una parte y esperan pasar a la
 * siguiente, con la nota de la parte que cerraron, para que el profesor
 * decida a quiénes habilitar.
 */
export async function getStudentsWaitingNextPart(prisma: PrismaClient, windowId: number) {
  const window = await prisma.examWindow.findUnique({ where: { id: windowId } });
  if (!window) return [];

  const intentos = await prisma.examAttempt.findMany({
    where: { examWindowId: windowId, estado: 'en_progreso', partStatus: 'esperando_continuar' },
    include: { user: { select: { id: true, nombre: true, email: true } } },
    orderBy: { user: { nombre: 'asc' } }
  });

  return intentos.map(intento => ({
    attemptId: intento.id,
    alumno: intento.user,
    parteTerminada: intento.currentPartIndex + 1,
    puntajeParte: intento.puntaje,
    habilitado: isNextPartUnlocked(window, intento, intento.currentPartIndex + 1)
  }));
}

/**
 * Habilita la siguiente parte a los alumnos elegidos, todos en la misma
 * operación para que arranquen a la vez. Solo afecta intentos en curso de
 * esa ventana; ids ajenos se ignoran.
 */
export async function enableNextPartForStudents(prisma: PrismaClient, windowId: number, attemptIds: number[]) {
  const intentos = await prisma.examAttempt.findMany({
    where: { id: { in: attemptIds }, examWindowId: windowId, estado: 'en_progreso' },
    select: { id: true, currentPartIndex: true, partesHabilitadas: true }
  });

  await prisma.$transaction(intentos.map(intento =>
    prisma.examAttempt.update({
      where: { id: intento.id },
      data: { partesHabilitadas: Math.max(intento.partesHabilitadas, intento.currentPartIndex + 2) }
    })
  ));

  return intentos.length;
}

/**
 * Autoguarda las respuestas de la parte en curso (ya traducidas a índices
 * originales por el cliente), para poder corregirlas si el profesor cierra el
 * examen antes de que el alumno entregue.
 */
export async function saveDraftAnswers(
  prisma: PrismaClient,
  attemptId: number,
  userId: number,
  respuestas: any
) {
  const attempt = await prisma.examAttempt.findUnique({ where: { id: attemptId }, include: { examWindow: true } });

  if (!attempt) {
    return { error: { status: 404, error: "Intento no encontrado" } as PartAdvanceError };
  }
  if (attempt.userId !== userId) {
    return { error: { status: 403, error: "No autorizado" } as PartAdvanceError };
  }
  const enrollmentError = await validateActiveAttemptEnrollment(prisma, userId, attempt.examWindowId);
  if (enrollmentError) return { error: enrollmentError };
  if (attempt.estado !== 'en_progreso' || attempt.partStatus !== 'en_curso') {
    return { error: { status: 400, error: "El intento ya fue finalizado" } as PartAdvanceError };
  }
  if (attempt.examWindow) {
    const minutosExtra = attempt.examWindow.sinTiempo ? 0 : await getMinutosExtra(prisma, attempt.examWindow.id, attempt.id);
    if (!isWindowOpenForAttempts(attempt.examWindow, minutosExtra)) {
      return { error: { status: 403, error: "El examen no está disponible en este momento" } as PartAdvanceError };
    }
  }
  if (!respuestas || typeof respuestas !== 'object' || Array.isArray(respuestas)) {
    return { error: { status: 400, error: "Formato de respuestas inválido" } as PartAdvanceError };
  }

  await prisma.examAttempt.update({
    where: { id: attemptId },
    data: { respuestasBorrador: respuestas }
  });

  return { ok: true };
}

/**
 * Estado liviano del intento para que el alumno consulte periódicamente:
 * si el profesor cerró el examen y si la siguiente parte ya está habilitada.
 */
export async function getAttemptStatus(
  prisma: PrismaClient,
  attemptId: number,
  userId: number
) {
  const buscarIntento = () => prisma.examAttempt.findUnique({
    where: { id: attemptId },
    include: {
      examWindow: true,
      exam: { select: { _count: { select: { partes: true } } } }
    }
  });
  let attempt = await buscarIntento();

  if (!attempt) {
    return { error: { status: 404, error: "Intento no encontrado" } as PartAdvanceError };
  }
  if (attempt.userId !== userId) {
    return { error: { status: 403, error: "No autorizado" } as PartAdvanceError };
  }
  const enrollmentError = await validateActiveAttemptEnrollment(prisma, userId, attempt.examWindowId);
  if (enrollmentError) return { error: enrollmentError };

  // Si la ventana venció y el intento quedó en curso, se entrega ahora: así el
  // alumno ve "finalizado" y no un examen cerrado sin entregar.
  if (attempt.estado === 'en_progreso' && await finalizarSiVencido(prisma, attemptId)) {
    attempt = (await buscarIntento())!;
  }

  const nextIndex = attempt.currentPartIndex + 1;
  const hayParteSiguiente = nextIndex < attempt.exam._count.partes;
  const minutosExtra = attempt.examWindow && !attempt.examWindow.sinTiempo
    ? await getMinutosExtra(prisma, attempt.examWindow.id, attempt.id)
    : 0;

  return {
    status: {
      estado: attempt.estado,
      partStatus: attempt.partStatus,
      currentPartIndex: attempt.currentPartIndex,
      examenCerrado: attempt.examWindow ? !isWindowOpenForAttempts(attempt.examWindow, minutosExtra) : false,
      siguienteParteHabilitada: hayParteSiguiente && (!attempt.examWindow || isNextPartUnlocked(attempt.examWindow, attempt, nextIndex)),
      modoAvanceParte: attempt.examWindow?.modoAvanceParte ?? 'libre',
      // Fin del examen para este alumno (horario + sus minutos extra), para que
      // el front muestre el tiempo restante. null en ventanas sin tiempo.
      // serverNow permite al front corregir la diferencia con su reloj.
      finAt: attempt.examWindow && !attempt.examWindow.sinTiempo && attempt.examWindow.fechaInicio && attempt.examWindow.duracion
        ? finConExtension(attempt.examWindow, minutosExtra).toISOString()
        : null,
      serverNow: new Date().toISOString()
    }
  };
}

/**
 * Finaliza un intento en curso cuando el profesor cierra el examen. Corrige la
 * parte en curso con lo autoguardado (multiple choice) o el último archivo
 * guardado (programación); las partes que el alumno no llegó a abrir cuentan 0.
 */
async function forceFinishAttempt(prisma: PrismaClient, attemptId: number) {
  const attempt = await prisma.examAttempt.findUnique({
    where: { id: attemptId },
    include: { exam: { include: { partes: { orderBy: { orden: 'asc' } } } } }
  });

  if (!attempt || attempt.estado !== 'en_progreso') {
    return;
  }

  const partes = attempt.exam.partes;
  const parte = partes[attempt.currentPartIndex];
  const updateData: any = {};

  // Partes ya cerradas (mismo registro que advancePart). Si estaba esperando
  // continuar, la parte actual ya está cerrada y su puntaje registrado.
  const puntajesPartes = leerPuntajesPartes(attempt);

  if (parte && attempt.partStatus === 'en_curso') {
    if (parte.tipo === 'multiple_choice') {
      const borrador = (attempt.respuestasBorrador && typeof attempt.respuestasBorrador === 'object')
        ? attempt.respuestasBorrador as Record<string, any>
        : {};
      const mcData = await prepareMultipleChoiceFinishData(prisma, attemptId, parte.id, borrador);
      puntajesPartes[attempt.currentPartIndex] = typeof mcData.puntaje === 'number' ? mcData.puntaje : null;
    } else if (parte.tipo === 'programming') {
      const result = await prepareProgrammingFinishData(prisma, {
        examId: attempt.examId,
        userId: attempt.userId,
        partId: parte.id,
        attemptId
      });
      if (result.updateData) {
        Object.assign(updateData, {
          codigoProgramacion: result.updateData.codigoProgramacion,
          ...(result.updateData.testResults ? { testResults: result.updateData.testResults } : {})
        });
        puntajesPartes[attempt.currentPartIndex] = typeof result.updateData.puntaje === 'number' ? result.updateData.puntaje : null;
      } else {
        // Sin archivo principal guardado: la parte cuenta 0.
        puntajesPartes[attempt.currentPartIndex] = 0;
      }
    }
  }

  // Las partes que nunca abrió cuentan 0 (calcularPuntajeFinal las completa).
  const finalScore = calcularPuntajeFinal(puntajesPartes, partes.length);

  // Condicionado a 'en_progreso': si otro proceso (otra instancia, el barrido
  // automático o el cierre manual) ya lo finalizó, esta escritura no hace nada.
  await prisma.examAttempt.updateMany({
    where: { id: attemptId, estado: 'en_progreso' },
    data: {
      ...updateData,
      estado: 'finalizado',
      partStatus: 'finalizada',
      finishedAt: new Date(),
      respuestasBorrador: Prisma.DbNull,
      puntajesPartes,
      ...(finalScore !== undefined ? { puntaje: finalScore } : {})
    }
  });
}

/**
 * Finaliza y corrige los intentos que siguen en curso en una ventana ya
 * finalizada (cierre manual del profesor o vencimiento del horario). Es
 * idempotente: un intento ya finalizado no se vuelve a tocar.
 */
export async function finalizarIntentosEnCurso(prisma: PrismaClient, windowId: number) {
  const intentosEnCurso = await prisma.examAttempt.findMany({
    where: {
      examWindowId: windowId,
      estado: 'en_progreso',
      // los dados de baja no se finalizan
      user: { inscripciones: { some: { examWindowId: windowId, cancelledAt: null } } }
    },
    select: { id: true }
  });

  let finalizados = 0;
  for (const intento of intentosEnCurso) {
    try {
      await forceFinishAttempt(prisma, intento.id);
      finalizados++;
    } catch (error) {
      console.error(`Error finalizando intento ${intento.id} al cerrar la ventana:`, error);
    }
  }

  return { finalizados, total: intentosEnCurso.length };
}

/**
 * Un intento está vencido si su ventana fue finalizada o, en ventanas con
 * tiempo, si ya pasó el fin del horario más los minutos extra de ese alumno.
 * Una ventana desactivada o que todavía no empezó no vence el intento.
 */
function intentoVencido(
  window: { estado: string; sinTiempo: boolean; fechaInicio: Date | null; duracion: number | null },
  minutosExtra: number
): boolean {
  if (window.estado === 'finalizada') return true;
  if (window.sinTiempo || !window.fechaInicio || !window.duracion) return false;
  return Date.now() > finConExtension(window, minutosExtra).getTime();
}

// Intentos que se están corrigiendo desde un request en este proceso: /status
// se consulta cada pocos segundos y no tiene que volver a correr los tests.
const intentosEnCorreccion = new Set<number>();

/**
 * Respaldo del cierre automático: si el intento sigue en curso pero su ventana
 * ya venció, lo finaliza en el momento. Devuelve true si lo finalizó.
 */
export async function finalizarSiVencido(prisma: PrismaClient, attemptId: number): Promise<boolean> {
  const attempt = await prisma.examAttempt.findUnique({
    where: { id: attemptId },
    include: { examWindow: true }
  });
  if (!attempt || attempt.estado !== 'en_progreso' || !attempt.examWindow) return false;

  // Ventana cerrada: los intentos los corrige el proceso en segundo plano (#97).
  // Corregir también acá repetía los tests de cada alumno en cada consulta.
  if (attempt.examWindow.estado === 'finalizada') {
    void finalizarIntentosDeVentanaVencida(prisma, attempt.examWindow.id);
    return false;
  }

  const minutosExtra = attempt.examWindow.sinTiempo
    ? 0
    : await getMinutosExtra(prisma, attempt.examWindow.id, attempt.id);
  if (!intentoVencido(attempt.examWindow, minutosExtra)) return false;
  if (intentosEnCorreccion.has(attemptId)) return false;

  intentosEnCorreccion.add(attemptId);
  try {
    await forceFinishAttempt(prisma, attemptId);
  } finally {
    intentosEnCorreccion.delete(attemptId);
  }
  return true;
}

/**
 * Obtiene los archivos guardados por el estudiante para un examen de programación,
 * usados al mostrar los resultados de un intento finalizado.
 */
export async function getExamFilesForResults(
  prisma: PrismaClient,
  examId: number,
  userId: number,
  attemptId: number
) {
  return prisma.examFile.findMany({
    where: {
      examId,
      userId,
      attemptId
    },
    select: {
      id: true,
      filename: true,
      content: true,
      partId: true,
      createdAt: true,
      updatedAt: true
    },
    orderBy: {
      updatedAt: 'desc'
    }
  });
}

/**
 * Obtiene los archivos (versión manual y de submission) guardados por el estudiante para
 * un examen de programación, usados en la vista de profesor de un intento.
 */
export async function getExamFilesForProfessorView(
  prisma: PrismaClient,
  examId: number,
  userId: number,
  attemptId: number
) {
  const manualFiles = await prisma.examFile.findMany({
    where: {
      examId,
      userId,
      attemptId,
      version: 'manual'
    },
    select: {
      id: true,
      filename: true,
      content: true,
      version: true,
      partId: true,
      createdAt: true,
      updatedAt: true
    },
    orderBy: {
      filename: 'asc'
    }
  });

  const submissionFiles = await prisma.examFile.findMany({
    where: {
      examId,
      userId,
      attemptId,
      version: 'submission'
    },
    select: {
      id: true,
      filename: true,
      content: true,
      version: true,
      partId: true,
      createdAt: true,
      updatedAt: true
    },
    orderBy: {
      filename: 'asc'
    }
  });

  return { manualFiles, submissionFiles };
}
