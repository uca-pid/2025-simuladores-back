import { type PrismaClient } from '@prisma/client';
import { Router, type Request, type Response, type NextFunction } from 'express';
import { authenticateToken, requireRole } from '../middleware/auth';
import { validateSEBExamRequest } from '../services/sebRequest.service.ts';
import {
  validateExamOwnership,
  getStudentFiles,
  validateStudentInscription,
  getFiles,
  getFile,
  saveFile,
  deleteFile,
  saveSubmissionFiles,
  validarArchivoDelAlumno,
  verificarCupoDeArchivos,
  MAX_ARCHIVOS_POR_EXAMEN,
  validateExamOwnerForReferenceSolution,
  getReferenceSolutionFiles,
  saveReferenceSolutionFiles,
  deleteReferenceSolutionFile,
  resolverParteEnCurso,
  type ContextoArchivos
} from '../services/examFiles.service';
import { parteDeProgramacionEnCurso } from '../services/attemptAccess.service.ts';

const ExamFilesRoute = (prisma: PrismaClient) => {
  const router = Router();
  const requireSEBForExam = async (req: Request, res: Response, next: NextFunction) => {
    if (req.user?.rol !== 'student') return next();

    const examId = Number(req.params.examId);
    if (!Number.isInteger(examId) || examId < 1) return next();

    try {
      const error = await validateSEBExamRequest(prisma, req, examId);
      if (error) return res.status(403).json({ error });
      next();
    } catch (error) {
      console.error('Error validando Safe Exam Browser para los archivos:', error);
      res.status(500).json({ error: 'Error validando Safe Exam Browser' });
    }
  };

  /**
   * Contexto de los archivos del usuario: para el alumno, su intento en curso y
   * la parte en la que está (lo resuelve el servidor). null si el alumno no
   * tiene un intento en curso de ese examen.
   */
  const contextoDelUsuario = async (req: any, examId: number): Promise<ContextoArchivos | null> => {
    const userId = req.user!.userId;
    if (req.user!.rol !== 'student') {
      return { examId, userId, attemptId: null, partId: null };
    }
    const enCurso = await resolverParteEnCurso(prisma, userId, examId);
    return enCurso ? { examId, userId, ...enCurso } : null;
  };

  const SIN_INTENTO_EN_CURSO = { error: 'No tenés un intento en curso de este examen' };

  // 🔒 Ruta para profesores: Ver archivos de un estudiante específico
  router.get('/:examId/student/:studentId/files', authenticateToken, requireRole(['professor']), async (req, res) => {
    try {
      const { examId, studentId } = req.params;
      const profesorId = req.user!.userId;
      const version = req.query.version || 'submission'; // Por defecto, ver versión de envío

      // ✅ Verificar que el examen pertenece al profesor
      const ownership = await validateExamOwnership(prisma, parseInt(examId), profesorId);
      if (ownership.error) {
        const { status, error: message, code } = ownership.error as any;
        return res.status(status).json(code ? { error: message, code } : { error: message });
      }

      // Obtener archivos del estudiante
      const attemptId = req.query.attemptId ? parseInt(req.query.attemptId as string) : undefined;
      const files = await getStudentFiles(prisma, parseInt(examId), parseInt(studentId), version as string, attemptId);

      res.json(files);
    } catch (error) {
      console.error('Error fetching student files:', error);
      res.status(500).json({ error: 'Error obteniendo archivos del estudiante' });
    }
  });

// Obtener todos los archivos de un examen para un estudiante
router.get('/:examId/files', authenticateToken, requireSEBForExam, async (req, res) => {
  try {
    const { examId } = req.params;
    const userId = req.user!.userId;
    const userRole = req.user!.rol;
    const version = req.query.version || 'manual'; // Obtener versión del query param

    // 🔒 Validación de seguridad: verificar que el estudiante esté inscrito en una ventana activa de este examen
    const validationError = await validateStudentInscription(prisma, userId, userRole, parseInt(examId));
    if (validationError) {
      return res.status(validationError.status).json({ error: validationError.error });
    }

    const ctx = await contextoDelUsuario(req, parseInt(examId));
    // Sin intento en curso no hay archivos de trabajo que mostrar
    const files = ctx ? await getFiles(prisma, ctx, version as string) : [];

    res.json(files);
  } catch (error) {
    console.error('Error fetching files:', error);
    res.status(500).json({ error: 'Error obteniendo archivos' });
  }
});

// Obtener un archivo específico
router.get('/:examId/files/:filename', authenticateToken, requireSEBForExam, async (req, res) => {
  try {
    const { examId, filename } = req.params;
    const userId = req.user!.userId;
    const userRole = req.user!.rol;
    const version = req.query.version || 'manual'; // Obtener versión del query param

    // 🔒 Validación de seguridad: verificar que el estudiante esté inscrito
    const validationError = await validateStudentInscription(prisma, userId, userRole, parseInt(examId));
    if (validationError) {
      return res.status(validationError.status).json({ error: validationError.error });
    }

    const ctx = await contextoDelUsuario(req, parseInt(examId));
    const file = ctx ? await getFile(prisma, ctx, filename, version as string) : null;

    if (!file) {
      return res.status(404).json({ error: 'Archivo no encontrado' });
    }

    res.json(file);
  } catch (error) {
    console.error('Error fetching file:', error);
    res.status(500).json({ error: 'Error obteniendo archivo' });
  }
});

// Los alumnos sólo pueden escribir sus archivos mientras rinden la parte de
// programación actual: intento en_progreso, ventana abierta y parte en_curso
// (ticket #65). Antes alcanzaba con una inscripción en una ventana "activa",
// así que se podía editar el código antes del examen y después de entregar.
// Estos endpoints escriben sólo la versión "manual" (lo que se corrige); la de
// envío ("submission") tiene su propio endpoint, con el mismo control.
const verificarEscrituraDelAlumno = async (prisma: PrismaClient, userId: number, userRole: string, examId: number) => {
  if (userRole !== 'student') return null;
  const acceso = await parteDeProgramacionEnCurso(prisma, userId, examId);
  return acceso.error ?? null;
};

// Crear o actualizar un archivo
router.post('/:examId/files', authenticateToken, requireSEBForExam, async (req, res) => {
  try {
    const examId = parseInt(req.params.examId);
    const { filename, content, version = 'manual' } = req.body;
    const userId = req.user!.userId;
    const userRole = req.user!.rol;

    if (isNaN(examId)) {
      return res.status(400).json({ error: 'ID de examen inválido' });
    }
    if (version !== 'manual') {
      return res.status(400).json({ error: 'Sólo se puede guardar la versión manual' });
    }
    const errorArchivo = validarArchivoDelAlumno(filename, content);
    if (errorArchivo) {
      return res.status(400).json({ error: errorArchivo });
    }

    const errorAcceso = await verificarEscrituraDelAlumno(prisma, userId, userRole, examId);
    if (errorAcceso) {
      return res.status(errorAcceso.status).json({ error: errorAcceso.error, code: errorAcceso.code });
    }

    // Se guarda en el intento y la parte en curso del alumno
    const ctx = await contextoDelUsuario(req, examId);
    if (!ctx) {
      return res.status(403).json(SIN_INTENTO_EN_CURSO);
    }

    const errorCupo = await verificarCupoDeArchivos(prisma, ctx, filename);
    if (errorCupo) {
      return res.status(400).json({ error: errorCupo });
    }

    const file = await saveFile(prisma, ctx, filename, content, 'manual');

    res.json(file);
  } catch (error) {
    console.error('Error saving file:', error);
    res.status(500).json({ error: 'Error guardando archivo' });
  }
});

// Eliminar un archivo
router.delete('/:examId/files/:filename', authenticateToken, requireSEBForExam, async (req, res) => {
  try {
    const examId = parseInt(req.params.examId);
    const { filename } = req.params;
    const userId = req.user!.userId;
    const userRole = req.user!.rol;
    const version = req.query.version || 'manual';

    if (isNaN(examId)) {
      return res.status(400).json({ error: 'ID de examen inválido' });
    }
    if (version !== 'manual') {
      return res.status(400).json({ error: 'Sólo se puede eliminar la versión manual' });
    }

    const errorAcceso = await verificarEscrituraDelAlumno(prisma, userId, userRole, examId);
    if (errorAcceso) {
      return res.status(errorAcceso.status).json({ error: errorAcceso.error, code: errorAcceso.code });
    }

    const ctx = await contextoDelUsuario(req, examId);
    if (!ctx) {
      return res.status(403).json(SIN_INTENTO_EN_CURSO);
    }

    const file = await deleteFile(prisma, ctx, filename, 'manual');

    if (!file) {
      return res.status(404).json({ error: 'Archivo no encontrado' });
    }

    res.json({ message: 'Archivo eliminado correctamente' });
  } catch (error) {
    console.error('Error deleting file:', error);
    res.status(500).json({ error: 'Error eliminando archivo' });
  }
});

// Guardar el snapshot del editor como versión de envío (submission), incluidos
// los cambios sin guardar: respaldo para el profesor, no se usa para corregir
router.post('/:examId/files/submission', authenticateToken, requireSEBForExam, async (req, res) => {
  try {
    const { examId } = req.params;
    const { files } = req.body; // Array de { filename, content }
    const userId = req.user!.userId;
    const userRole = req.user!.rol;

    if (!files || !Array.isArray(files)) {
      return res.status(400).json({ error: 'Se requiere un array de archivos' });
    }
    if (files.length > MAX_ARCHIVOS_POR_EXAMEN) {
      return res.status(400).json({ error: `No se pueden enviar más de ${MAX_ARCHIVOS_POR_EXAMEN} archivos` });
    }
    for (const archivo of files) {
      const errorArchivo = validarArchivoDelAlumno(archivo?.filename, archivo?.content);
      if (errorArchivo) {
        return res.status(400).json({ error: errorArchivo });
      }
    }

    // 🔒 Sólo mientras se rinde la parte (ticket #65): el front manda este
    // snapshot justo antes de cerrar la parte; después de entregar ya no se
    // puede reescribir
    const errorAcceso = await verificarEscrituraDelAlumno(prisma, userId, userRole, parseInt(examId));
    if (errorAcceso) {
      return res.status(errorAcceso.status).json({ error: errorAcceso.error, code: errorAcceso.code });
    }

    // Crear/actualizar todos los archivos con versión "submission"
    const ctx = await contextoDelUsuario(req, parseInt(examId));
    if (!ctx) {
      return res.status(403).json(SIN_INTENTO_EN_CURSO);
    }

    const savedFiles = await saveSubmissionFiles(prisma, ctx, files);

    res.json({
      message: 'Archivos guardados como versión de envío',
      files: savedFiles
    });
  } catch (error) {
    console.error('Error saving submission files:', error);
    res.status(500).json({ error: 'Error guardando archivos de envío' });
  }
});

// Endpoints para solución de referencia (solo profesores)

// Obtener archivos de solución de referencia de un examen
router.get('/:examId/reference-solution', authenticateToken, async (req, res) => {
  try {
    const { examId } = req.params;
    const userId = req.user!.userId;

    // Verificar que el examen existe y el usuario es el profesor
    const ownership = await validateExamOwnerForReferenceSolution(prisma, parseInt(examId), userId, 'ver');
    if (ownership.error) {
      return res.status(ownership.error.status).json({ error: ownership.error.error });
    }

    const files = await getReferenceSolutionFiles(prisma, parseInt(examId), ownership.exam!.profesorId);

    res.json(files);
  } catch (error) {
    console.error('Error fetching reference solution files:', error);
    res.status(500).json({ error: 'Error obteniendo archivos de referencia' });
  }
});

// Guardar/actualizar archivos de solución de referencia
router.post('/:examId/reference-solution', authenticateToken, async (req, res) => {
  try {
    const { examId } = req.params;
    const { files } = req.body; // Array de { filename, content }
    const userId = req.user!.userId;

    // Verificar que el examen existe y el usuario es el profesor
    const ownership = await validateExamOwnerForReferenceSolution(prisma, parseInt(examId), userId, 'modificar');
    if (ownership.error) {
      return res.status(ownership.error.status).json({ error: ownership.error.error });
    }

    const exam = ownership.exam!;

    if (!exam.partes.some(p => p.tipo === 'programming')) {
      return res.status(400).json({ error: 'Solo los exámenes de programación pueden tener solución de referencia' });
    }

    if (!files || !Array.isArray(files)) {
      return res.status(400).json({ error: 'Se requiere un array de archivos' });
    }

    // Crear/actualizar todos los archivos con versión "reference_solution"
    const savedFiles = await saveReferenceSolutionFiles(prisma, parseInt(examId), exam.profesorId, files);

    res.json({
      message: 'Archivos de solución de referencia guardados correctamente',
      files: savedFiles
    });
  } catch (error) {
    console.error('Error saving reference solution files:', error);
    res.status(500).json({ error: 'Error guardando archivos de referencia' });
  }
});

// Eliminar un archivo de solución de referencia
router.delete('/:examId/reference-solution/:filename', authenticateToken, async (req, res) => {
  try {
    const { examId, filename } = req.params;
    const userId = req.user!.userId;

    // Verificar que el examen existe y el usuario es el profesor
    const ownership = await validateExamOwnerForReferenceSolution(prisma, parseInt(examId), userId, 'eliminar');
    if (ownership.error) {
      return res.status(ownership.error.status).json({ error: ownership.error.error });
    }

    const file = await deleteReferenceSolutionFile(prisma, parseInt(examId), ownership.exam!.profesorId, filename);

    if (!file) {
      return res.status(404).json({ error: 'Archivo no encontrado' });
    }

    res.json({ message: 'Archivo de referencia eliminado correctamente' });
  } catch (error) {
    console.error('Error deleting reference solution file:', error);
    res.status(500).json({ error: 'Error eliminando archivo de referencia' });
  }
});

  return router;
};

export default ExamFilesRoute;
