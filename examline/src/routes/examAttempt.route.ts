import { type PrismaClient } from "@prisma/client";
import { Router, type Request, type Response, type NextFunction } from "express";
import multer from "multer";
import { v2 as cloudinary } from "cloudinary";
import { authenticateToken, requireRole } from "../middleware/auth.ts";
import { validateSEBRequest } from "../services/sebRequest.service.ts";
import {
  validateAttemptStart,
  findOrCreateAttempt,
  prepareProgrammingFinishData,
  prepareMultipleChoiceFinishData,
  getExamFilesForResults,
  getExamFilesForProfessorView,
  advancePart,
  continueToNextPart,
  saveDraftAnswers,
  getAttemptStatus,
  validateActiveAttemptEnrollment,
} from "../services/examAttempt.service.ts";

const ALLOWED_ANSWER_FILE_TYPES: Record<string, string> = {
  "application/pdf": ".pdf",
  "image/jpeg": ".jpg",
  "image/png": ".png",
  "image/webp": ".webp",
};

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
        access_mode: "authenticated",
        folder: "student-answer-files",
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

const ExamAttemptRoute = (prisma: PrismaClient) => {
  const router = Router();
  const redactStudentResultFields = <T extends {
    puntaje?: unknown;
    testResults?: unknown;
    calificacionManual?: unknown;
    comentariosCorreccion?: unknown;
    corregidoPor?: unknown;
    corregidoAt?: unknown;
  }>(attempt: T) => {
    const {
      puntaje: _puntaje,
      testResults: _testResults,
      calificacionManual: _calificacionManual,
      comentariosCorreccion: _comentariosCorreccion,
      corregidoPor: _corregidoPor,
      corregidoAt: _corregidoAt,
      ...studentAttempt
    } = attempt;
    return studentAttempt;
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
          exam: { select: { usaSEB: true } },
          examWindow: { select: { usaSEB: true } },
        }
      });

      const userId = req.user?.userId;
      if (!attempt || !userId || attempt.userId !== userId) return next();
      const enrollmentError = await validateActiveAttemptEnrollment(prisma, userId, attempt.examWindowId);
      if (enrollmentError) return res.status(enrollmentError.status).json({ error: enrollmentError.error });

      const error = attempt.exam.usaSEB || attempt.examWindow?.usaSEB
        ? await validateSEBRequest(prisma, req, attempt.examId, attempt.examWindowId)
        : null;
      if (error) return res.status(403).json({ error });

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
              userId: true,
              examId: true,
              examWindowId: true,
              estado: true,
              exam: { select: { usaSEB: true } },
              examWindow: { select: { usaSEB: true } },
            }
          });
          if (!attempt) return res.status(404).json({ error: "Intento no encontrado" });
          if (attempt.userId !== req.user!.userId) {
            return res.status(403).json({ error: "No autorizado" });
          }
          const enrollmentError = await validateActiveAttemptEnrollment(prisma, req.user!.userId, attempt.examWindowId);
          if (enrollmentError) return res.status(enrollmentError.status).json({ error: enrollmentError.error });
          if (attempt.estado !== "en_progreso") {
            return res.status(409).json({ error: "El intento ya fue finalizado" });
          }

          const sebError = attempt.exam.usaSEB || attempt.examWindow?.usaSEB
            ? await validateSEBRequest(prisma, req, attempt.examId, attempt.examWindowId)
            : null;
          if (sebError) return res.status(403).json({ error: sebError });

          const ext = ALLOWED_ANSWER_FILE_TYPES[req.file.mimetype];
          const publicId = `${req.user!.userId}-${Date.now()}-${Math.round(Math.random() * 1e9)}${ext}`;
          const storedPublicId = await uploadAnswerFileToCloudinary(req.file.buffer, publicId);
          const url = cloudinary.url(storedPublicId, {
            resource_type: "raw",
            type: "authenticated",
            sign_url: true,
            secure: true,
          });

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
    const { examId, examWindowId } = req.body;
    const parsedExamId = Number(examId);
    const hasExamWindowId = examWindowId !== undefined && examWindowId !== null && examWindowId !== "";
    const parsedExamWindowId = hasExamWindowId ? Number(examWindowId) : null;
    const userId = req.user!.userId;

    if (!Number.isInteger(parsedExamId) || parsedExamId < 1) {
      return res.status(400).json({ error: "ID de examen inválido" });
    }
    if (hasExamWindowId && (typeof parsedExamWindowId !== "number" || !Number.isInteger(parsedExamWindowId) || parsedExamWindowId < 1)) {
      return res.status(400).json({ error: "ID de ventana inválido" });
    }

    try {
      // Verificar que el estudiante esté inscrito y habilitado
      if (parsedExamWindowId !== null) {
        const validationError = await validateAttemptStart(prisma, userId, parsedExamWindowId);
        if (validationError) {
          return res.status(validationError.status).json({ error: validationError.error });
        }

        const examWindow = await prisma.examWindow.findUnique({
          where: { id: parsedExamWindowId },
          include: { exam: { select: { usaSEB: true } } }
        });
        if (!examWindow) {
          return res.status(404).json({ error: "Ventana de examen no encontrada" });
        }
        if (examWindow.examId !== parsedExamId) {
          return res.status(403).json({ error: "La ventana no corresponde a este examen" });
        }

        const sebError = examWindow.usaSEB || examWindow.exam.usaSEB
          ? await validateSEBRequest(prisma, req, parsedExamId, parsedExamWindowId)
          : null;
        if (sebError) {
          if (process.env.NODE_ENV !== "production") {
            console.warn(`[SEB attempt start] rejected: ${sebError}; exchange=${Boolean(req.user?.sebExchangeCodeId)}; configKeyHash=${Boolean(req.get("X-SafeExamBrowser-ConfigKeyHash"))}`)
          }
          return res.status(403).json({ error: sebError });
        }
      } else {
        const exam = await prisma.exam.findUnique({
          where: { id: parsedExamId },
          select: { usaSEB: true }
        });
        if (exam?.usaSEB) {
          return res.status(403).json({ error: "Este examen debe iniciarse desde su ventana con Safe Exam Browser" });
        }
      }

      const attempt = await findOrCreateAttempt(prisma, userId, parsedExamId, parsedExamWindowId);

      if (!attempt) {
        return res.status(404).json({ error: "Examen no encontrado" });
      }

      res.json(redactStudentResultFields(attempt));
    } catch (error) {
      console.error('Error starting exam attempt:', error);
      res.status(500).json({ error: "Error iniciando intento de examen" });
    }
  });

  // PUT /exam-attempts/:attemptId/save-code - Guardar código de programación
  router.put("/:attemptId/save-code", authenticateToken, requireRole(['student']), requireSEBForAttempt, async (req, res) => {
    const attemptId = parseInt(req.params.attemptId);
    const userId = req.user!.userId;
    const { codigoProgramacion } = req.body;

    if (isNaN(attemptId)) {
      return res.status(400).json({ error: "ID de intento inválido" });
    }

    try {
      // Verificar que el intento pertenece al usuario
      const attempt = await prisma.examAttempt.findUnique({
        where: { id: attemptId },
        include: { exam: { include: { partes: true } } }
      });

      if (!attempt) {
        return res.status(404).json({ error: "Intento no encontrado" });
      }

      if (attempt.userId !== userId) {
        return res.status(403).json({ error: "No autorizado" });
      }

      if (attempt.estado !== "en_progreso") {
        return res.status(400).json({ error: "El intento ya fue finalizado" });
      }

      // Verificar que el examen tiene al menos una parte de programación
      if (!attempt.exam.partes.some(p => p.tipo === 'programming')) {
        return res.status(400).json({ error: "Esta ruta es solo para exámenes de programación" });
      }

      // Guardar código
      const updatedAttempt = await prisma.examAttempt.update({
        where: { id: attemptId },
        data: {
          codigoProgramacion: codigoProgramacion
        }
      });

      res.json({
        message: "Código guardado exitosamente",
        attempt: redactStudentResultFields(updatedAttempt)
      });
    } catch (error) {
      console.error('Error saving code:', error);
      res.status(500).json({ error: "Error guardando código" });
    }
  });

  // PUT /exam-attempts/:attemptId/finish - Finalizar intento
  router.put("/:attemptId/finish", authenticateToken, requireRole(['student']), requireSEBForAttempt, async (req, res) => {
    const attemptId = parseInt(req.params.attemptId);
    const userId = req.user!.userId;
    const { respuestas, codigoProgramacion } = req.body;

    if (isNaN(attemptId)) {
      return res.status(400).json({ error: "ID de intento inválido" });
    }

    try {
      // Verificar que el intento pertenece al usuario
      const attempt = await prisma.examAttempt.findUnique({
        where: { id: attemptId },
        include: { exam: { include: { partes: true } } }
      });

      if (!attempt) {
        return res.status(404).json({ error: "Intento no encontrado" });
      }

      if (attempt.userId !== userId) {
        return res.status(403).json({ error: "No autorizado" });
      }

      if (attempt.estado !== "en_progreso") {
        return res.status(400).json({ error: "El intento ya fue finalizado" });
      }

      // Ruta legacy (mantenida por compatibilidad con exámenes de una sola parte,
      // que fueron creados/migrados con una única ExamPart). Los exámenes de
      // varias partes deben usar /advance-part y /continue-part.
      const primeraParte = attempt.exam.partes.find(p => p.orden === 1) || attempt.exam.partes[0];
      if (!primeraParte) {
        return res.status(400).json({ error: "El examen no tiene partes configuradas" });
      }

      // Preparar datos de actualización
      const updateData: any = {
        finishedAt: new Date(),
        estado: "finalizado"
      };

      // Agregar datos específicos según el tipo de la parte
      if (primeraParte.tipo === 'programming') {
        const result = await prepareProgrammingFinishData(prisma, {
          examId: attempt.examId,
          userId,
          partId: primeraParte.id
        });

        if (result.error) {
          return res.status(result.error.status).json({ error: result.error.error });
        }

        Object.assign(updateData, result.updateData);
      } else if (primeraParte.tipo === 'multiple_choice') {
        const mcData = await prepareMultipleChoiceFinishData(prisma, attemptId, primeraParte.id, respuestas);
        Object.assign(updateData, mcData);
      }

      // Finalizar intento
      const updatedAttempt = await prisma.examAttempt.update({
        where: { id: attemptId },
        data: updateData
      });

      res.json(redactStudentResultFields(updatedAttempt));
    } catch (error) {
      console.error('Error finishing exam attempt:', error);
      res.status(500).json({ error: "Error finalizando intento de examen" });
    }
  });

  // POST /exam-attempts/:attemptId/advance-part - Cierra la parte en curso y avanza
  // (o finaliza el intento si era la última parte). El body lleva las respuestas
  // (multiple choice) de la parte en curso; para programación se usa el archivo
  // guardado vía /exam-files (igual que el flujo legacy de finish).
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

      const attempt = await prisma.examAttempt.findFirst({
        where: whereClause,
        select: { id: true, estado: true }
      });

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
  router.get("/:attemptId/results", authenticateToken, requireRole(['student']), requireSEBForAttempt, async (req, res) => {
    const attemptId = parseInt(req.params.attemptId);
    const userId = req.user!.userId;

    if (isNaN(attemptId)) {
      return res.status(400).json({ error: "ID de intento inválido" });
    }

    try {
      const attempt = await prisma.examAttempt.findUnique({
        where: { id: attemptId },
        include: {
          exam: {
            include: { partes: { include: { preguntas: true }, orderBy: { orden: 'asc' } } }
          },
          examWindow: { select: { id: true, nombre: true, fechaInicio: true, notasPublicadas: true } },
          respuestas: true // Incluir respuestas del nuevo modelo
        }
      });

      if (!attempt) {
        return res.status(404).json({ error: "Intento no encontrado" });
      }

      // Solo el propietario del intento puede verlo
      if (attempt.userId !== userId) {
        return res.status(403).json({ error: "No autorizado para ver este intento" });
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
      attempt.respuestas.forEach((resp) => {
        respuestasLegacy[resp.preguntaId] = resp.valor;
      });

      // Si alguna parte es de programación, incluir archivos guardados
      let examFiles: any[] = [];
      if (attempt.exam.partes.some(p => p.tipo === 'programming')) {
        examFiles = await getExamFilesForResults(prisma, attempt.examId, userId);
      }

      // Agregar archivos al resultado
      const result = {
        ...attempt,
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
          ...attempt.exam,
          partes: attempt.exam.partes.map((parte) => ({
            ...Object.fromEntries(
              Object.entries(parte).filter(([key]) => !["solucionReferencia", "testCases"].includes(key))
            ),
            preguntas: parte.preguntas.map((pregunta) => {
              const preguntaSinClaves = Object.fromEntries(
                Object.entries(pregunta).filter(([key]) => !["correcta", "correctas"].includes(key))
              );
              if (["short_answer", "numeric"].includes(pregunta.tipo)) {
                delete preguntaSinClaves.opciones;
              }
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
          estado: "finalizado"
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
        const files = await getExamFilesForProfessorView(prisma, attempt.examId, attempt.userId);
        manualFiles = files.manualFiles;
        submissionFiles = files.submissionFiles;
      }

      // Agregar archivos al resultado
      const result = {
        ...attempt,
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
