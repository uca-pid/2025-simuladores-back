import { type PrismaClient } from "@prisma/client";
import { Router, type Request, type Response, type NextFunction } from "express";
import multer from "multer";
import { v2 as cloudinary } from "cloudinary";
import { authenticateToken, requireRole } from "../middleware/auth.ts";
import { validateSEBRequest } from "../services/sebRequest.service.ts";
import {
  validateAttemptStart,
  findOrCreateAttempt,
  getExamFilesForResults,
  getExamFilesForProfessorView,
  advancePart,
  continueToNextPart,
  saveDraftAnswers,
  getAttemptStatus,
  validateActiveAttemptEnrollment,
  finalizarSiVencido,
  esRespuestaCorrecta,
} from "../services/examAttempt.service.ts";
import { ocultarSecretosSEB } from "../services/exam.service.ts";
import { isWindowOpenForAttempts } from "../services/examWindow.service.ts";
import { getMinutosExtra } from "../services/examTimeExtension.service.ts";
import { preguntasDelIntento } from "../utils/preguntasDelIntento.ts";
import { CARPETA_ARCHIVOS_RESPUESTA, linkArchivoRespuesta, refrescarLinkArchivoRespuesta } from "../utils/archivosRespuesta.ts";

const ALLOWED_ANSWER_FILE_TYPES: Record<string, string> = {
  "application/pdf": ".pdf",
  "image/jpeg": ".jpg",
  "image/png": ".png",
  "image/webp": ".webp",
};

const MAX_ARCHIVOS_POR_INTENTO = 20;

const answerFileUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 }, // 10MB
  fileFilter: (_req, file, cb) => {
    if (ALLOWED_ANSWER_FILE_TYPES[file.mimetype]) {
      cb(null, true);
    } else {
      cb(new Error("Solo se permiten archivos PDF, JPEG, PNG o WEBP"));
    }
  }
});

const uploadAnswerFileToCloudinary = (buffer: Buffer, publicId: string): Promise<string> => {
  return new Promise((resolve, reject) => {
    const stream = cloudinary.uploader.upload_stream(
      {
        resource_type: "raw",
        // Privado de verdad: con access_mode el archivo quedaba público y el link firmado daba 404 (#90)
        type: "authenticated",
        folder: CARPETA_ARCHIVOS_RESPUESTA,
        public_id: publicId,
      },
      (err, result) => {
        if (err) return reject(err);
        if (!result?.public_id) {
          return reject(new Error("Cloudinary no devolvió el identificador del archivo"));
        }
        resolve(result.public_id);
      }
    );
    stream.end(buffer);
  });
};

function matchesAnswerFileSignature(buffer: Buffer, mimeType: string): boolean {
  switch (mimeType) {
    case "application/pdf":
      return buffer.subarray(0, 5).toString("ascii") === "%PDF-";
    case "image/jpeg":
      return buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
    case "image/png":
      return buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    case "image/webp":
      return buffer.length >= 12 &&
        buffer.subarray(0, 4).toString("ascii") === "RIFF" &&
        buffer.subarray(8, 12).toString("ascii") === "WEBP";
    default:
      return false;
  }
}

// Campos del intento que se le devuelven al alumno (sin notas)
const STUDENT_ATTEMPT_FIELDS = [
  "id",
  "userId",
  "examId",
  "examWindowId",
  "startedAt",
  "lastActivityAt",
  "finishedAt",
  "ordenPreguntas",
  "codigoProgramacion",
  "estado",
  "currentPartIndex",
  "partStatus",
  "partesHabilitadas",
  "respuestasBorrador",
] as const;

const ExamAttemptRoute = (prisma: PrismaClient) => {
  const router = Router();
  const redactStudentResultFields = (attempt: Record<string, unknown>) => {
    const studentAttempt: Record<string, unknown> = {};
    for (const field of STUDENT_ATTEMPT_FIELDS) {
      if (field in attempt) studentAttempt[field] = attempt[field];
    }
    return studentAttempt;
  };

  // Suma al intento las señales nuevas de que podría no venir de SEB real (#83)
  const registrarAlertasSEB = async (attemptId: number, actuales: string[], nuevas: string[]) => {
    const faltantes = [...new Set(nuevas)].filter(alerta => !actuales.includes(alerta));
    if (faltantes.length === 0) return;
    await prisma.examAttempt.update({
      where: { id: attemptId },
      data: { sebAlertas: { push: faltantes } }
    });
  };

  const requireSEBForAttempt = async (req: Request, res: Response, next: NextFunction) => {
    const attemptId = Number(req.params.attemptId);
    if (!Number.isInteger(attemptId) || attemptId < 1) return next();

    try {
      const attempt = await prisma.examAttempt.findUnique({
        where: { id: attemptId },
        select: {
          userId: true,
          examId: true,
          examWindowId: true,
          sebAlertas: true,
          exam: { select: { usaSEB: true } },
          examWindow: { select: { usaSEB: true } },
        }
      });

      const userId = req.user?.userId;
      if (!attempt || !userId || attempt.userId !== userId) return next();
      const enrollmentError = await validateActiveAttemptEnrollment(prisma, userId, attempt.examWindowId);
      if (enrollmentError) return res.status(enrollmentError.status).json({ error: enrollmentError.error });

      const alertasSEB: string[] = [];
      const error = (attempt.examWindow ? attempt.examWindow.usaSEB : attempt.exam.usaSEB)
        ? await validateSEBRequest(prisma, req, attempt.examId, attempt.examWindowId, alertasSEB)
        : null;
      if (error) return res.status(403).json({ error });

      await registrarAlertasSEB(attemptId, attempt.sebAlertas, alertasSEB);
      next();
    } catch (error) {
      console.error("Error validando la sesión de Safe Exam Browser:", error);
      res.status(500).json({ error: "Error validando Safe Exam Browser" });
    }
  };

  // POST /exam-attempts/upload-answer-file (protected - students only)
  // Sube el archivo que un alumno adjunta como respuesta a una pregunta tipo "file_upload"
  router.post(
    "/upload-answer-file",
    authenticateToken,
    requireRole(['student']),
    (req, res) => {
      answerFileUpload.single("archivo")(req, res, async (err: any) => {
        if (err) {
          const message = err instanceof multer.MulterError && err.code === 'LIMIT_FILE_SIZE'
            ? "El archivo supera el tamaño máximo permitido (10MB)"
            : err.message || "Error al subir el archivo";
          return res.status(400).json({ error: message });
        }

        if (!req.file) {
          return res.status(400).json({ error: "Debe adjuntar un archivo" });
        }
        if (!matchesAnswerFileSignature(req.file.buffer, req.file.mimetype)) {
          return res.status(400).json({ error: "El contenido del archivo no coincide con su tipo declarado" });
        }

        try {
          const attemptId = Number(req.body?.attemptId);
          if (!Number.isInteger(attemptId) || attemptId < 1) {
            return res.status(400).json({ error: "ID de intento inválido" });
          }

          const attempt = await prisma.examAttempt.findUnique({
            where: { id: attemptId },
            select: {
              id: true,
              userId: true,
              examId: true,
              examWindowId: true,
              estado: true,
              partStatus: true,
              currentPartIndex: true,
              ordenPreguntas: true,
              exam: {
                select: {
                  usaSEB: true,
                  partes: { select: { preguntas: { select: { id: true, tipo: true } } }, orderBy: { orden: 'asc' } }
                }
              },
              examWindow: true,
            }
          });
          if (!attempt) return res.status(404).json({ error: "Intento no encontrado" });
          if (attempt.userId !== req.user!.userId) {
            return res.status(403).json({ error: "No autorizado" });
          }
          const enrollmentError = await validateActiveAttemptEnrollment(prisma, req.user!.userId, attempt.examWindowId);
          if (enrollmentError) return res.status(enrollmentError.status).json({ error: enrollmentError.error });
          if (attempt.estado !== "en_progreso" || attempt.partStatus !== "en_curso") {
            return res.status(409).json({ error: "El intento ya fue finalizado" });
          }
          if (!attempt.examWindow) {
            return res.status(403).json({ error: "Este intento no pertenece a ninguna ventana de examen" });
          }
          const minutosExtra = attempt.examWindow.sinTiempo ? 0 : await getMinutosExtra(prisma, attempt.examWindow.id, attempt.id);
          if (!isWindowOpenForAttempts(attempt.examWindow, minutosExtra)) {
            return res.status(403).json({ error: "El examen no está disponible en este momento" });
          }
          const parte = attempt.exam.partes[attempt.currentPartIndex];
          if (!parte || !preguntasDelIntento(parte.preguntas, attempt.ordenPreguntas).some(p => p.tipo === "file_upload")) {
            return res.status(400).json({ error: "Esta parte del examen no tiene preguntas para subir archivos" });
          }

          const sebError = attempt.examWindow.usaSEB
            ? await validateSEBRequest(prisma, req, attempt.examId, attempt.examWindowId)
            : null;
          if (sebError) return res.status(403).json({ error: sebError });

          const cupo = await prisma.examAttempt.updateMany({
            where: { id: attempt.id, archivosSubidos: { lt: MAX_ARCHIVOS_POR_INTENTO } },
            data: { archivosSubidos: { increment: 1 } }
          });
          if (cupo.count !== 1) {
            return res.status(400).json({ error: `Llegaste al máximo de ${MAX_ARCHIVOS_POR_INTENTO} archivos para este examen` });
          }

          const ext = ALLOWED_ANSWER_FILE_TYPES[req.file.mimetype];
          const publicId = `${req.user!.userId}-${Date.now()}-${Math.round(Math.random() * 1e9)}${ext}`;
          const storedPublicId = await uploadAnswerFileToCloudinary(req.file.buffer, publicId);
          const url = linkArchivoRespuesta(storedPublicId);

          res.status(201).json({ url });
        } catch (uploadErr) {
          console.error('Error subiendo archivo de respuesta a Cloudinary:', uploadErr);
          res.status(500).json({ error: "Error al subir el archivo al storage" });
        }
      });
    }
  );

  // POST /exam-attempts/start - Iniciar un intento de examen (students only)
  router.post("/start", authenticateToken, requireRole(['student']), async (req, res) => {
    const parsedExamId = Number(req.body.examId);
    const parsedExamWindowId = Number(req.body.examWindowId);
    const userId = req.user!.userId;

    // Un intento siempre se rinde dentro de una ventana: sin ella no hay forma de
    // validar inscripción, horario ni estado, y el alumno podría abrir cualquier examen.
    if (!Number.isInteger(parsedExamId) || parsedExamId <= 0) {
      return res.status(400).json({ error: "ID de examen inválido" });
    }
    if (!Number.isInteger(parsedExamWindowId) || parsedExamWindowId <= 0) {
      return res.status(400).json({ error: "Se requiere la ventana de examen para iniciar el intento" });
    }

    try {
      // Verificar que el estudiante esté inscrito y habilitado en una ventana de ese examen
      const validationError = await validateAttemptStart(prisma, userId, parsedExamWindowId, parsedExamId);
      if (validationError) {
        return res.status(validationError.status).json({ error: validationError.error });
      }

      const examWindow = await prisma.examWindow.findUnique({
        where: { id: parsedExamWindowId }
      });
      if (!examWindow) {
        return res.status(404).json({ error: "Ventana de examen no encontrada" });
      }

      const alertasSEB: string[] = [];
      const sebError = examWindow.usaSEB
        ? await validateSEBRequest(prisma, req, parsedExamId, parsedExamWindowId, alertasSEB)
        : null;
      if (sebError) {
        if (process.env.NODE_ENV !== "production") {
          console.warn(`[SEB attempt start] rejected: ${sebError}; exchange=${Boolean(req.user?.sebExchangeCodeId)}; configKeyHash=${Boolean(req.get("X-SafeExamBrowser-ConfigKeyHash"))}; configKeyApiJS=${Boolean(req.get("X-SEB-Config-Key-Hash"))}`)
        }
        return res.status(403).json({ error: sebError });
      }

      const attempt = await findOrCreateAttempt(prisma, userId, parsedExamId, parsedExamWindowId);

      if (!attempt) {
        return res.status(404).json({ error: "Examen no encontrado" });
      }

      await registrarAlertasSEB(attempt.id, attempt.sebAlertas ?? [], alertasSEB);
      res.json(redactStudentResultFields(attempt));
    } catch (error) {
      console.error('Error starting exam attempt:', error);
      res.status(500).json({ error: "Error iniciando intento de examen" });
    }
  });

  // POST /exam-attempts/:attemptId/advance-part - Cierra la parte en curso y avanza
  // (o finaliza el intento si era la última parte). El body lleva las respuestas
  // (multiple choice) de la parte en curso; para programación se usa el archivo
  // guardado vía /exam-files.
  router.post("/:attemptId/advance-part", authenticateToken, requireRole(['student']), requireSEBForAttempt, async (req, res) => {
    const attemptId = parseInt(req.params.attemptId);
    const userId = req.user!.userId;

    if (isNaN(attemptId)) {
      return res.status(400).json({ error: "ID de intento inválido" });
    }

    try {
      const result = await advancePart(prisma, attemptId, userId, req.body || {});

      if (result.error) {
        return res.status(result.error.status).json({ error: result.error.error });
      }

      res.json(redactStudentResultFields(result.attempt));
    } catch (error) {
      console.error('Error advancing exam part:', error);
      res.status(500).json({ error: "Error avanzando de parte" });
    }
  });

  // POST /exam-attempts/:attemptId/continue-part - Confirma el paso a la
  // siguiente parte tras el estado "esperando_continuar" dejado por advance-part.
  router.post("/:attemptId/continue-part", authenticateToken, requireRole(['student']), requireSEBForAttempt, async (req, res) => {
    const attemptId = parseInt(req.params.attemptId);
    const userId = req.user!.userId;

    if (isNaN(attemptId)) {
      return res.status(400).json({ error: "ID de intento inválido" });
    }

    try {
      const result = await continueToNextPart(prisma, attemptId, userId, req.body?.codigo);

      if (result.error) {
        return res.status(result.error.status).json({ error: result.error.error });
      }

      res.json(redactStudentResultFields(result.attempt));
    } catch (error) {
      console.error('Error continuing to next exam part:', error);
      res.status(500).json({ error: "Error continuando a la siguiente parte" });
    }
  });

  // PUT /exam-attempts/:attemptId/draft - Autoguarda las respuestas de la parte en curso
  router.put("/:attemptId/draft", authenticateToken, requireRole(['student']), requireSEBForAttempt, async (req, res) => {
    const attemptId = parseInt(req.params.attemptId);
    const userId = req.user!.userId;

    if (isNaN(attemptId)) {
      return res.status(400).json({ error: "ID de intento inválido" });
    }

    try {
      const result = await saveDraftAnswers(prisma, attemptId, userId, req.body?.respuestas);

      if (result.error) {
        return res.status(result.error.status).json({ error: result.error.error });
      }

      res.json({ ok: true });
    } catch (error) {
      console.error('Error saving draft answers:', error);
      res.status(500).json({ error: "Error guardando respuestas" });
    }
  });

  // GET /exam-attempts/:attemptId/status - Estado del intento para consultas periódicas
  // del alumno (cierre del examen por el profesor, habilitación de la siguiente parte)
  router.get("/:attemptId/status", authenticateToken, requireRole(['student']), requireSEBForAttempt, async (req, res) => {
    const attemptId = parseInt(req.params.attemptId);
    const userId = req.user!.userId;

    if (isNaN(attemptId)) {
      return res.status(400).json({ error: "ID de intento inválido" });
    }

    try {
      const result = await getAttemptStatus(prisma, attemptId, userId);

      if (result.error) {
        return res.status(result.error.status).json({ error: result.error.error });
      }

      res.json(result.status);
    } catch (error) {
      console.error('Error getting attempt status:', error);
      res.status(500).json({ error: "Error obteniendo estado del intento" });
    }
  });

  // POST /exam-attempts/:attemptId/heartbeat - Marca actividad del alumno que
  // mantiene el examen abierto para distinguir intentos en curso de alumnos online.
  router.post("/:attemptId/heartbeat", authenticateToken, requireRole(['student']), requireSEBForAttempt, async (req, res) => {
    const attemptId = Number(req.params.attemptId);
    const userId = req.user!.userId;

    if (!Number.isInteger(attemptId) || attemptId < 1) {
      return res.status(400).json({ error: "ID de intento inválido" });
    }

    try {
      const attempt = await prisma.examAttempt.findUnique({
        where: { id: attemptId },
        select: { id: true, userId: true, estado: true }
      });

      if (!attempt) {
        return res.status(404).json({ error: "Intento no encontrado" });
      }
      if (attempt.userId !== userId) {
        return res.status(403).json({ error: "No autorizado" });
      }
      if (attempt.estado !== "en_progreso") {
        return res.status(409).json({ error: "El intento ya fue finalizado" });
      }

      await prisma.examAttempt.update({
        where: { id: attemptId },
        data: { lastActivityAt: new Date() }
      });

      res.json({ ok: true });
    } catch (error) {
      console.error('Error registrando actividad del intento:', error);
      res.status(500).json({ error: "Error registrando actividad del intento" });
    }
  });

  // GET /exam-attempts/check/:examId - Verificar si existe intento para un examen
  router.get("/check/:examId", authenticateToken, requireRole(['student']), async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    const examId = Number(req.params.examId);
    const userId = req.user!.userId;
    const { windowId } = req.query;

    if (!Number.isInteger(examId) || examId < 1) {
      return res.status(400).json({ error: "ID de examen inválido" });
    }
    if (
      windowId !== undefined &&
      windowId !== "" &&
      (typeof windowId !== "string" || !/^[1-9]\d*$/.test(windowId))
    ) {
      return res.status(400).json({ error: "ID de ventana inválido" });
    }

    try {
      const examWindowId = windowId ? Number(windowId) : null;

      const enrollmentError = await validateActiveAttemptEnrollment(prisma, userId, examWindowId);
      if (enrollmentError) return res.status(enrollmentError.status).json({ error: enrollmentError.error });

      // Solo devuelve metadatos del intento propio; el contenido y las acciones del
      // examen siguen protegidos por la validación SEB de sus endpoints.
      const whereClause: any = {
        userId,
        examId
      };

      // Solo agregar examWindowId si no es null
      if (examWindowId !== null) {
        whereClause.examWindowId = examWindowId;
      } else {
        whereClause.examWindowId = null;
      }

      const found = await prisma.examAttempt.findFirst({
        where: whereClause,
        select: {
          id: true,
          estado: true,
          calificacionManual: true,
          examWindow: { select: { notasPublicadas: true } }
        }
      });

      // La nota del profesor sólo viaja cuando la ventana tiene las notas publicadas
      // (la tarjeta del alumno la muestra; el resto del intento no se expone).
      const attempt = found && {
        id: found.id,
        estado: found.estado,
        ...(found.estado === "finalizado" &&
        found.examWindow?.notasPublicadas === true &&
        found.calificacionManual !== null
          ? { calificacionManual: found.calificacionManual }
          : {})
      };

      if (process.env.NODE_ENV !== "production") {
        console.info(`[exam-attempt check] hasAttempt=${Boolean(attempt)} state=${attempt?.estado ?? "none"}`);
      }
      res.json({ hasAttempt: !!attempt, attempt });
    } catch (error) {
      console.error('Error checking exam attempt:', error);
      res.status(500).json({ error: "Error verificando intento" });
    }
  });

  // GET /exam-attempts/my-attempts - Obtener todos los intentos del estudiante autenticado
  router.get("/my-attempts", authenticateToken, requireRole(['student']), async (req, res) => {
    const userId = req.user!.userId;

    try {
      const attempts = await prisma.examAttempt.findMany({
        where: {
          userId,
          estado: "finalizado" // Solo intentos finalizados para estadísticas
        },
        select: {
          id: true,
          estado: true,
          startedAt: true,
          exam: {
            select: {
              id: true,
              titulo: true,
              tipo: true
            }
          },
          examWindow: {
            select: {
              id: true,
              fechaInicio: true
            }
          }
        },
        orderBy: {
          finishedAt: 'desc'
        }
      });

      res.json(attempts);
    } catch (error) {
      console.error('Error fetching student attempts:', error);
      res.status(500).json({ error: "Error obteniendo intentos del estudiante" });
    }
  });

  // GET /exam-attempts/:attemptId/results - Resultados visibles después de publicar las notas
  // Sin requireSEBForAttempt: los resultados se consultan después del examen,
  // cuando el alumno ya salió de Safe Exam Browser. Antes, en exámenes con SEB
  // no podía ver sus notas publicadas desde un navegador común. Siguen las
  // demás protecciones: dueño del intento, inscripción vigente, intento
  // finalizado y notas publicadas por el profesor (#55).
  router.get("/:attemptId/results", authenticateToken, requireRole(['student']), async (req, res) => {
    const attemptId = parseInt(req.params.attemptId);
    const userId = req.user!.userId;

    if (isNaN(attemptId)) {
      return res.status(400).json({ error: "ID de intento inválido" });
    }

    try {
      const buscarIntento = () => prisma.examAttempt.findUnique({
        where: { id: attemptId },
        include: {
          exam: {
            include: { partes: { include: { preguntas: true }, orderBy: { orden: 'asc' } } }
          },
          examWindow: { select: { id: true, nombre: true, fechaInicio: true, notasPublicadas: true } },
          respuestas: true // Incluir respuestas del nuevo modelo
        }
      });
      let attempt = await buscarIntento();

      if (!attempt) {
        return res.status(404).json({ error: "Intento no encontrado" });
      }

      // Solo el propietario del intento puede verlo
      if (attempt.userId !== userId) {
        return res.status(403).json({ error: "No autorizado para ver este intento" });
      }

      // Alumno dado de baja de la ventana (#62): lo chequeaba requireSEBForAttempt
      const enrollmentError = await validateActiveAttemptEnrollment(prisma, userId, attempt.examWindowId);
      if (enrollmentError) {
        return res.status(enrollmentError.status).json({ error: enrollmentError.error });
      }

      // Respaldo del cierre automático: si la ventana venció con el intento en
      // curso, se entrega ahora en vez de dejarlo sin corregir.
      if (attempt.estado === "en_progreso" && await finalizarSiVencido(prisma, attemptId)) {
        attempt = (await buscarIntento())!;
      }

      // Solo intentos finalizados pueden mostrar resultados
      if (attempt.estado !== "finalizado") {
        return res.status(403).json({ error: "El intento debe estar finalizado para ver resultados" });
      }

      if (!attempt.examWindow || attempt.examWindow.notasPublicadas !== true) {
        return res.status(403).json({ error: "Los resultados todavía no fueron publicados" });
      }

      // Convertir respuestas a formato legacy { preguntaId: valor }
      const respuestasLegacy: any = {};
      const preguntasDeArchivo = new Set(
        attempt.exam.partes.flatMap(p => p.preguntas).filter(p => p.tipo === "file_upload").map(p => p.id)
      );
      attempt.respuestas.forEach((resp) => {
        respuestasLegacy[resp.preguntaId] = preguntasDeArchivo.has(resp.preguntaId)
          ? refrescarLinkArchivoRespuesta(resp.valor, attempt.userId)
          : resp.valor;
      });

      // Si alguna parte es de programación, incluir archivos guardados
      let examFiles: any[] = [];
      if (attempt.exam.partes.some(p => p.tipo === 'programming')) {
        examFiles = await getExamFilesForResults(prisma, attempt.examId, userId, attempt.id);
      }

      // Agregar archivos al resultado. Las alertas de SEB son sólo para el profesor (#83)
      const { sebAlertas: _sebAlertas, ...attemptDelAlumno } = attempt;
      const result = {
        ...attemptDelAlumno,
        testResults: Array.isArray(attempt.testResults)
          ? attempt.testResults.map((testResult) => {
              if (!testResult || typeof testResult !== "object" || Array.isArray(testResult)) {
                return testResult;
              }
              const { expected: _expected, ...studentTestResult } = testResult;
              return studentTestResult;
            })
          : attempt.testResults,
        exam: {
          ...ocultarSecretosSEB(attempt.exam),
          partes: attempt.exam.partes.map((parte) => ({
            ...Object.fromEntries(
              Object.entries(parte).filter(([key]) => !["solucionReferencia", "testCases"].includes(key))
            ),
            // Solo las preguntas que le tocaron (pool sorteado), y para cada una
            // si la contestó bien, sin revelar cuál era la respuesta correcta (#55)
            preguntas: preguntasDelIntento(parte.preguntas, attempt.ordenPreguntas).map((pregunta) => {
              const preguntaSinClaves: Record<string, unknown> = Object.fromEntries(
                Object.entries(pregunta).filter(([key]) => !["correcta", "correctas"].includes(key))
              );
              // En matching el orden de la base muestra las parejas y en
              // fill_in_blank las correctas van primero (#86): esas opciones no
              // se mandan, igual que las de short_answer y numeric
              if (["short_answer", "numeric", "matching", "fill_in_blank"].includes(pregunta.tipo)) {
                delete preguntaSinClaves.opciones;
              }
              const respuesta = respuestasLegacy[pregunta.id];
              preguntaSinClaves.resultadoAlumno = ["essay", "file_upload"].includes(pregunta.tipo)
                ? "manual"
                : respuesta === undefined || respuesta === null || respuesta === ""
                  ? "sin_responder"
                  : esRespuestaCorrecta(pregunta, respuesta) ? "correcta" : "incorrecta";
              return preguntaSinClaves;
            })
          }))
        },
        respuestas: respuestasLegacy, // Usar formato legacy para compatibilidad con frontend
        examFiles: examFiles
      };

      res.json(result);
    } catch (error) {
      console.error('Error fetching attempt results:', error);
      res.status(500).json({ error: "Error obteniendo resultados del intento" });
    }
  });

  // GET /exam-attempts/window/:windowId - Obtener todos los intentos de una ventana (solo profesores)
  router.get("/window/:windowId", authenticateToken, requireRole(['professor']), async (req, res) => {
    const windowId = parseInt(req.params.windowId);
    const professorId = req.user!.userId;

    if (isNaN(windowId)) {
      return res.status(400).json({ error: "ID de ventana inválido" });
    }

    try {
      // Verificar que el profesor es dueño de esta ventana
      const examWindow = await prisma.examWindow.findUnique({
        where: { id: windowId },
        include: {
          exam: {
            select: {
              id: true,
              titulo: true,
              tipo: true,
              profesorId: true
            }
          }
        }
      });

      if (!examWindow) {
        return res.status(404).json({ error: "Ventana no encontrada" });
      }

      if (examWindow.exam.profesorId !== professorId) {
        return res.status(403).json({ error: "No autorizado para ver estos intentos" });
      }

      // Obtener todos los intentos finalizados de esta ventana
      const attempts = await prisma.examAttempt.findMany({
        where: {
          examWindowId: windowId,
          estado: "finalizado",
          user: { inscripciones: { some: { examWindowId: windowId, cancelledAt: null } } }
        },
        include: {
          user: {
            select: {
              id: true,
              nombre: true,
              email: true
            }
          },
          exam: {
            select: {
              id: true,
              titulo: true,
              tipo: true,
              partes: { select: { lenguajeProgramacion: true }, orderBy: { orden: 'asc' } }
            }
          }
        },
        orderBy: [
          { finishedAt: 'desc' }
        ]
      });

      res.json(attempts);
    } catch (error) {
      console.error('Error fetching window attempts:', error);
      res.status(500).json({ error: "Error obteniendo intentos de la ventana" });
    }
  });

  // GET /exam-attempts/:attemptId/professor-view - Ver detalle de un intento (solo profesores)
  router.get("/:attemptId/professor-view", authenticateToken, requireRole(['professor']), async (req, res) => {
    const attemptId = parseInt(req.params.attemptId);
    const professorId = req.user!.userId;

    if (isNaN(attemptId)) {
      return res.status(400).json({ error: "ID de intento inválido" });
    }

    try {
      const attempt = await prisma.examAttempt.findUnique({
        where: { id: attemptId },
        include: {
          exam: {
            include: {
              partes: { include: { preguntas: true }, orderBy: { orden: 'asc' } }
            }
          },
          examWindow: true,
          user: {
            select: {
              id: true,
              nombre: true,
              email: true
            }
          },
          respuestas: { include: { pregunta: true } }
        }
      });

      if (!attempt) {
        return res.status(404).json({ error: "Intento no encontrado" });
      }

      // Verificar que el profesor es dueño del examen
      if (attempt.exam.profesorId !== professorId) {
        return res.status(403).json({ error: "No autorizado para ver este intento" });
      }

      const extensionesTiempo = attempt.examWindowId
        ? await prisma.examTimeExtension.findMany({
          where: {
            examWindowId: attempt.examWindowId,
            OR: [{ attemptId: null }, { attemptId: attempt.id }]
          },
          select: {
            id: true,
            attemptId: true,
            minutos: true,
            motivo: true,
            createdAt: true
          },
          orderBy: { createdAt: 'asc' }
        })
        : [];

      // Si alguna parte es de programación, incluir archivos guardados (ambas versiones)
      let manualFiles: any[] = [];
      let submissionFiles: any[] = [];

      if (attempt.exam.partes.some(p => p.tipo === 'programming')) {
        const files = await getExamFilesForProfessorView(prisma, attempt.examId, attempt.userId, attempt.id);
        manualFiles = files.manualFiles;
        submissionFiles = files.submissionFiles;
      }

      // Agregar archivos al resultado
      const result = {
        ...attempt,
        // Links nuevos, con vencimiento, a los archivos adjuntados (#90, #91)
        respuestas: attempt.respuestas.map(r => r.pregunta?.tipo === "file_upload"
          ? { ...r, valor: refrescarLinkArchivoRespuesta(r.valor, attempt.userId) as any }
          : r),
        manualFiles,
        submissionFiles,
        extensionesTiempo
      };

      res.json(result);
    } catch (error) {
      console.error('Error fetching attempt for professor:', error);
      res.status(500).json({ error: "Error obteniendo intento" });
    }
  });

  // PUT /exam-attempts/:attemptId/manual-grade - Asignar calificación manual (solo profesores)
  router.put("/:attemptId/manual-grade", authenticateToken, requireRole(['professor']), async (req, res) => {
    const attemptId = parseInt(req.params.attemptId);
    const professorId = req.user!.userId;
    const { calificacionManual, comentariosCorreccion } = req.body;

    if (isNaN(attemptId)) {
      return res.status(400).json({ error: "ID de intento inválido" });
    }

    if (calificacionManual === undefined || calificacionManual === null) {
      return res.status(400).json({ error: "Calificación manual requerida" });
    }
    const grade = typeof calificacionManual === "number"
      ? calificacionManual
      : typeof calificacionManual === "string" && /^(?:\d+(?:\.\d+)?|\.\d+)$/.test(calificacionManual.trim())
        ? Number(calificacionManual)
        : NaN;
    if (!Number.isFinite(grade) || grade < 0 || grade > 100) {
      return res.status(400).json({ error: "La calificación debe ser un número entre 0 y 100" });
    }

    try {
      // Verificar que el intento existe y el profesor es dueño del examen
      const attempt = await prisma.examAttempt.findUnique({
        where: { id: attemptId },
        include: {
          exam: {
            select: {
              profesorId: true
            }
          }
        }
      });

      if (!attempt) {
        return res.status(404).json({ error: "Intento no encontrado" });
      }

      if (attempt.exam.profesorId !== professorId) {
        return res.status(403).json({ error: "No autorizado para calificar este intento" });
      }
      if (attempt.estado !== "finalizado" && !attempt.finishedAt) {
        return res.status(409).json({ error: "Solo se pueden calificar intentos finalizados" });
      }

      // Actualizar calificación manual
      const updatedAttempt = await prisma.examAttempt.update({
        where: { id: attemptId },
        data: {
          calificacionManual: grade,
          comentariosCorreccion: comentariosCorreccion || null,
          corregidoPor: professorId,
          corregidoAt: new Date()
        }
      });

      res.json(updatedAttempt);
    } catch (error) {
      console.error('Error updating manual grade:', error);
      res.status(500).json({ error: "Error actualizando calificación manual" });
    }
  });

  return router;
};

export default ExamAttemptRoute;
