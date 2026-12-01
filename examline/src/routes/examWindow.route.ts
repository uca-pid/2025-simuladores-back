import { type PrismaClient } from "@prisma/client";
import { Router } from "express";
import crypto from "crypto";
import { authenticateToken, requireRole } from "../middleware/auth.ts";
import {
  parseLocalDate,
  parseFiltroFecha,
  updateWindowStatuses,
  startMillisecondSystem,
  generateUniqueExamWindowCode,
  generateCodigoParte,
} from "../services/examWindow.service.ts";
import {
  closeExamWindow,
  getStudentsWaitingNextPart,
  enableNextPartForStudents,
} from "../services/examAttempt.service.ts";
import { getTiempoDeVentana, otorgarExtension } from "../services/examTimeExtension.service.ts";

const MODOS_AVANCE_PARTE = ['libre', 'manual', 'codigo'];

// Campos de configuración de Safe Exam Browser que el profesor edita en la ventana
const sebBooleanFields = [
  "sebUnsafeMode",
  "sebShowTaskBar",
  "sebAllowAddressBar",
  "sebEnableBrowserWindowToolbar",
  "sebAllowQuit",
  "sebAllowReload",
  "sebAllowBrowsingBackForward",
  "sebEnableEsc",
  "sebEnableAltTab",
  "sebEnableAltEsc",
  "sebEnableAltF4",
  "sebEnableStartMenu",
  "sebEnableRightMouse",
  "sebEnablePrintScreen",
  "sebEnableFunctionKeys",
  "sebEnableCtrlEsc",
  "sebEnableTaskManager",
  "sebCreateNewDesktop",
  "sebLockOnMessageSocketClose",
  "sebAllowSwitchToApplications",
  "sebAllowDeveloperConsole",
  "sebAllowZoom",
  "sebAllowTeams",
  "sebBrowserWindowAllowMinimize",
  "sebAllowDownloads",
  "sebAllowUploads",
] as const;

const sebNumberFields = ["sebKioskMode", "sebBrowserViewMode", "sebClipboardPolicy"] as const;
const sebStringFields = ["sebQuitUrl", "sebQuitPassword", "sebSettingsPassword"] as const;
const DEFAULT_SEB_QUIT_URL = process.env.SEB_QUIT_URL || process.env.FRONTEND_URL || "http://localhost:3000/";
const MIN_SEB_PASSWORD_LENGTH = 16;

const studentExamWindowSelect = (userId: number) => ({
  id: true,
  examId: true,
  nombre: true,
  fechaInicio: true,
  duracion: true,
  modalidad: true,
  cupoMaximo: true,
  notas: true,
  estado: true,
  activa: true,
  sinTiempo: true,
  usaSEB: true,
  notasPublicadas: true,
  exam: {
    select: {
      id: true,
      titulo: true,
      eliminado: true,
      profesor: { select: { nombre: true } }
    }
  },
  inscripciones: {
    where: { userId, cancelledAt: null },
    select: { id: true }
  },
  _count: {
    select: {
      inscripciones: { where: { cancelledAt: null } }
    }
  }
});

function serializeStudentExamWindow(window: {
  id: number;
  examId: number;
  nombre: string;
  fechaInicio: Date | null;
  duracion: number | null;
  modalidad: string;
  cupoMaximo: number;
  notas: string | null;
  estado: string;
  activa: boolean;
  sinTiempo: boolean;
  usaSEB: boolean;
  notasPublicadas: boolean;
  exam: { id: number; titulo: string; eliminado: boolean; profesor: { nombre: string } };
  inscripciones: Array<{ id: number }>;
  _count: { inscripciones: number };
}) {
  const { exam, inscripciones, _count, ...safeWindow } = window;

  return {
    id: safeWindow.id,
    examId: safeWindow.examId,
    nombre: safeWindow.nombre,
    fechaInicio: safeWindow.fechaInicio,
    duracion: safeWindow.duracion,
    modalidad: safeWindow.modalidad,
    cupoMaximo: safeWindow.cupoMaximo,
    notas: safeWindow.notas,
    estado: safeWindow.estado,
    activa: safeWindow.activa,
    sinTiempo: safeWindow.sinTiempo,
    usaSEB: safeWindow.usaSEB,
    notasPublicadas: safeWindow.notasPublicadas,
    exam: { id: exam.id, titulo: exam.titulo, profesor: exam.profesor },
    cupoDisponible: window.cupoMaximo - _count.inscripciones,
    yaInscrito: inscripciones.length > 0
  };
}

/** Toma del body solo los campos de SEB presentes, con su tipo correcto. */
function getSEBSettings(body: Record<string, any>) {
  const settings: Record<string, boolean | number | string> = {};

  for (const field of sebBooleanFields) {
    if (body[field] !== undefined) settings[field] = Boolean(body[field]);
  }

  for (const field of sebNumberFields) {
    if (body[field] !== undefined && !isNaN(Number(body[field]))) settings[field] = Number(body[field]);
  }

  for (const field of sebStringFields) {
    if (typeof body[field] === 'string' && body[field].trim()) settings[field] = body[field].trim();
  }

  if (settings.sebKioskMode === undefined && body.kioskMode !== undefined) {
    settings.sebKioskMode = Number(body.kioskMode);
  }

  return settings;
}

function getSharedSEBSettings(settings: Record<string, boolean | number | string>) {
  const shared: Record<string, boolean | number | string> = {};
  for (const [field, value] of Object.entries(settings)) {
    if (!sebStringFields.includes(field as typeof sebStringFields[number])) {
      shared[field] = value;
    }
  }
  return shared;
}

function generateSEBPassword() {
  return crypto.randomBytes(24).toString("base64url");
}

const ExamWindowRoute = (prisma: PrismaClient) => {
  const router = Router();

  router.post('/', authenticateToken, requireRole(['professor']), async (req, res) => {
  const { examId, nombre, fechaInicio, duracion, modalidad, cupoMaximo, notas, sinTiempo, usaSEB, kioskMode, modoAvanceParte } = req.body;

  try {
        const examIdNumber = parseInt(examId);
        const duracionNumber = duracion ? parseInt(duracion) : null;
        const cupoMaximoNumber = parseInt(cupoMaximo);
        const isSinTiempo = Boolean(sinTiempo);

        if (isNaN(examIdNumber)) {
          return res
            .status(400)
            .json({ error: "examId debe ser un número válido" });
        }

        const exam = await prisma.exam.findFirst({
          where: { id: examIdNumber, profesorId: req.user!.userId },
        });

        if (!exam) {
          return res.status(404).json({
            error: "Examen no encontrado o no tienes permisos para modificarlo",
          });
        }

        // Validaciones para ventanas con tiempo
        if (!isSinTiempo) {
          if (!fechaInicio || !duracionNumber || !modalidad || !cupoMaximoNumber) {
            return res
              .status(400)
              .json({ error: "Faltan campos requeridos para ventana con tiempo" });
          }

          if (duracionNumber < 1) {
            return res
              .status(400)
              .json({ error: "La duración debe ser mayor a 0 minutos" });
          }
        } else {
          // Validaciones para ventanas sin tiempo
          if (!modalidad || !cupoMaximoNumber) {
            return res
              .status(400)
              .json({ error: "Faltan campos requeridos para ventana sin tiempo" });
          }
        }

        if (!["remoto", "presencial"].includes(modalidad)) {
          return res
            .status(400)
            .json({ error: 'Modalidad debe ser "remoto" o "presencial"' });
        }

        if (modoAvanceParte !== undefined && !MODOS_AVANCE_PARTE.includes(modoAvanceParte)) {
          return res
            .status(400)
            .json({ error: 'Modo de avance entre partes inválido' });
        }

        if (cupoMaximoNumber < 1) {
          return res
            .status(400)
            .json({ error: "El cupo máximo debe ser mayor a 0" });
        }

        const sebSettings = getSEBSettings(req.body);
        for (const field of ["sebQuitPassword", "sebSettingsPassword"] as const) {
          if (typeof sebSettings[field] === "string" && sebSettings[field].length < MIN_SEB_PASSWORD_LENGTH) {
            return res.status(400).json({ error: "Las contraseñas de SEB deben tener al menos 16 caracteres" });
          }
        }
        if (Boolean(usaSEB)) {
          if (!sebSettings.sebQuitUrl) sebSettings.sebQuitUrl = DEFAULT_SEB_QUIT_URL;
          if (!sebSettings.sebQuitPassword) sebSettings.sebQuitPassword = generateSEBPassword();
          if (!sebSettings.sebSettingsPassword) sebSettings.sebSettingsPassword = generateSEBPassword();
        }

        // Preparar datos para la creación
        const codigo = await generateUniqueExamWindowCode(prisma);

        const windowData: any = {
          examId: examIdNumber,
          codigo,
          nombre: nombre || `Ventana ${Date.now()}`,
          modalidad,
          cupoMaximo: cupoMaximoNumber,
          notas: notas || null,
          sinTiempo: isSinTiempo,
          usaSEB: Boolean(usaSEB),
          kioskMode: kioskMode,
          modoAvanceParte: modoAvanceParte || 'libre',
          ...sebSettings,
          codigoParte: modoAvanceParte === 'codigo' ? generateCodigoParte() : null,
          estado: isSinTiempo ? 'programada' : 'programada'
        };

        // Las restricciones se comparten por examen; la URL y las contraseñas
        // se mantienen en cada ventana.
        const examSEBData: any = {
          usaSEB: Boolean(usaSEB),
          kioskMode: kioskMode !== undefined ? Number(kioskMode) : 0,
          ...getSharedSEBSettings(sebSettings),
        };
        await prisma.exam.update({
          where: { id: examIdNumber },
          data: examSEBData,
        });

        // Solo agregar fecha y duración si no es sin tiempo
        if (!isSinTiempo) {
          const fechaInicioDate = parseLocalDate(fechaInicio);
          windowData.fechaInicio = fechaInicioDate;
          windowData.duracion = duracionNumber;
        }

        const examWindow = await prisma.examWindow.create({
          data: windowData,
          include: {
            exam: { select: { id: true, titulo: true } },
            inscripciones: true,
          },
        });

        res.status(201).json(examWindow);
      } catch (error: any) {
        console.error("Error creando ventana de examen:", error);
        res.status(500).json({ error: "Error interno del servidor" });
      }
    }
  );


  // Obtener ventanas de examen del profesor
  router.get('/profesor', authenticateToken, requireRole(['professor']), async (req, res) => {
    try {
      // Actualizar estados automáticamente
      await updateWindowStatuses(prisma, req.user!.userId, false, true);

      // Luego obtener las ventanas actualizadas
      const examWindows = await prisma.examWindow.findMany({
        where: {
          exam: {
            profesorId: req.user!.userId
          }
        },
        include: {
          exam: {
            select: { id: true, titulo: true, _count: { select: { partes: true } } }
          },
          inscripciones: {
            include: {
              user: {
                select: { id: true, nombre: true, email: true }
              }
            }
          },
          intentos: {
            where: {
              finishedAt: { not: null },
              calificacionManual: null
            },
            select: { id: true },
            orderBy: { finishedAt: 'asc' }
          }
        },
        orderBy: {
          fechaInicio: 'asc'
        }
      });

      const examWindowsConCorreccionPendiente = examWindows.map(({ intentos, ...window }) => ({
        ...window,
        pendientesCorreccionCount: intentos.length,
        primerIntentoPendienteId: intentos[0]?.id ?? null
      }));

      res.json(examWindowsConCorreccionPendiente);
    } catch (error: any) {
      console.error('Error obteniendo ventanas de examen:', error);
      res.status(500).json({ error: 'Error interno del servidor' });
    }
  });

// Buscar una ventana por código de acceso (para que el alumno se inscriba sin ver el listado completo)
router.get('/por-codigo/:codigo', authenticateToken, requireRole(['student']), async (req, res) => {
  const codigo = req.params.codigo.trim().toUpperCase();

  try {
    await updateWindowStatuses(prisma, undefined, false, true);

    const examWindow = await prisma.examWindow.findUnique({
      where: { codigo },
      select: studentExamWindowSelect(req.user!.userId)
    });

    if (!examWindow || examWindow.exam.eliminado) {
      return res.status(404).json({ error: 'Código inválido' });
    }

    res.json(serializeStudentExamWindow(examWindow));
  } catch (error: any) {
    console.error('Error buscando ventana por código:', error);
    res.status(500).json({ error: 'Error interno del servidor' });
  }
});

// Obtener ventanas disponibles para estudiantes
router.get('/disponibles', authenticateToken, requireRole(['student']), async (req, res) => {
  const { materia, profesor, fecha, windowId } = req.query;

  try {
    // Primero actualizar estados automáticamente y notificar via WebSocket
    await updateWindowStatuses(prisma, undefined, false, true);

    const whereClause: any = {
      activa: true,
      estado: {
        in: ['programada', 'cerrada_inscripciones'] // Incluir ventanas programadas Y sin cupo
      },
      OR: [
        // Ventanas con tiempo: solo futuras
        {
          sinTiempo: false,
          fechaInicio: {
            gt: new Date()
          }
        },
        // Ventanas sin tiempo: siempre disponibles si están activas
        {
          sinTiempo: true
        }
      ],
      // Las ventanas de exámenes soft-eliminados no deben ofrecerse para inscripción
      exam: { eliminado: false }
    };

    // Filtro por ID de ventana
    if (windowId) {
      whereClause.id = parseInt(windowId as string);
    }

    // Filtro por nombre de ventana
    if (materia) {
      whereClause.nombre = {
        contains: materia as string,
        mode: 'insensitive'
      };
    }

    // Filtro por profesor
    if (profesor) {
      whereClause.exam = {
        ...whereClause.exam,
        profesor: {
          nombre: {
            contains: profesor as string,
            mode: 'insensitive'
          }
        }
      };
    }

    // Filtro por fecha (solo aplica a ventanas con tiempo)
    if (fecha) {
      const fechaInicio = parseFiltroFecha(fecha as string);

      const fechaFin = new Date(fechaInicio);
      fechaFin.setHours(23, 59, 59, 999);

      // Modificar el OR para incluir filtro de fecha solo en ventanas con tiempo
      whereClause.OR = [
        // Ventanas con tiempo: futuras Y que coincidan con fecha filtrada
        {
          sinTiempo: false,
          fechaInicio: {
            gte: fechaInicio,
            lte: fechaFin,
            gt: new Date()
          }
        },
        // Ventanas sin tiempo: siempre disponibles si están activas (sin filtro de fecha)
        {
          sinTiempo: true
        }
      ];
    }

    const examWindows = await prisma.examWindow.findMany({
      where: whereClause,
      select: studentExamWindowSelect(req.user!.userId),
      orderBy: {
        fechaInicio: 'asc'
      }
    });

    res.json(examWindows.map(serializeStudentExamWindow));
  } catch (error: any) {
    console.error('❌ Error obteniendo ventanas disponibles:', error);
    res.status(500).json({ error: 'Error interno del servidor' });
  }
});



  // Actualizar ventana de examen
  router.put('/:id', authenticateToken, requireRole(['professor']), async (req, res) => {
    const windowId = parseInt(req.params.id);
    const { nombre, fechaInicio, duracion, modalidad, cupoMaximo, notas, activa, estado, usaSEB, sinTiempo, modoAvanceParte, kioskMode } = req.body;

    try {
      // Verificar que la ventana existe y pertenece al profesor
      const existingWindow = await prisma.examWindow.findFirst({
        where: {
          id: windowId,
          exam: {
            profesorId: req.user!.userId
          }
        },
        include: { exam: true }
      });

      if (!existingWindow) {
        return res.status(404).json({ error: 'Ventana no encontrada o no tienes permisos' });
      }

      const updateData: any = {};

      if (nombre !== undefined) updateData.nombre = nombre;
      if (fechaInicio) updateData.fechaInicio = new Date(fechaInicio);
      if (duracion !== undefined) updateData.duracion = Number(duracion);
      if (modalidad) updateData.modalidad = modalidad;
      if (cupoMaximo !== undefined) updateData.cupoMaximo = Number(cupoMaximo);
      if (notas !== undefined) updateData.notas = notas;
      if (activa !== undefined) updateData.activa = activa;
      if (estado) updateData.estado = estado;
      if (usaSEB !== undefined) updateData.usaSEB = Boolean(usaSEB);
      if (sinTiempo !== undefined) updateData.sinTiempo = Boolean(sinTiempo);
      if (kioskMode !== undefined) updateData.kioskMode = Number(kioskMode);
      const submittedSEBSettings = getSEBSettings(req.body);
      for (const field of ["sebQuitPassword", "sebSettingsPassword"] as const) {
        if (typeof submittedSEBSettings[field] === "string" && submittedSEBSettings[field].length < MIN_SEB_PASSWORD_LENGTH) {
          return res.status(400).json({ error: "Las contraseñas de SEB deben tener al menos 16 caracteres" });
        }
      }
      Object.assign(updateData, submittedSEBSettings);

      const usaSEBEnabled = usaSEB !== undefined ? Boolean(usaSEB) : existingWindow.usaSEB;
      if (usaSEBEnabled) {
        if (!existingWindow.sebQuitUrl && !submittedSEBSettings.sebQuitUrl) {
          updateData.sebQuitUrl = DEFAULT_SEB_QUIT_URL;
        }
        if (!existingWindow.sebQuitPassword && !submittedSEBSettings.sebQuitPassword) {
          updateData.sebQuitPassword = generateSEBPassword();
        }
        if (!existingWindow.sebSettingsPassword && !submittedSEBSettings.sebSettingsPassword) {
          updateData.sebSettingsPassword = generateSEBPassword();
        }
      }
      if (modoAvanceParte !== undefined) {
        if (!MODOS_AVANCE_PARTE.includes(modoAvanceParte)) {
          return res.status(400).json({ error: 'Modo de avance entre partes inválido' });
        }

        const examSEBData: any = {};
        if (usaSEB !== undefined) examSEBData.usaSEB = Boolean(usaSEB);
        if (kioskMode !== undefined) examSEBData.kioskMode = Number(kioskMode);
        Object.assign(examSEBData, getSharedSEBSettings(submittedSEBSettings));

        if (Object.keys(examSEBData).length > 0) {
          await prisma.exam.update({
            where: { id: existingWindow.examId },
            data: examSEBData,
          });

          // Mantener las ventanas sincronizadas con el examen para compatibilidad
          // con respuestas y clientes que todavía lean estos campos desde window.
          await prisma.examWindow.updateMany({
            where: { examId: existingWindow.examId },
            data: examSEBData,
          });
        }
        updateData.modoAvanceParte = modoAvanceParte;
        if (modoAvanceParte === 'codigo' && !existingWindow.codigoParte) {
          updateData.codigoParte = generateCodigoParte();
        }
      }

      const updatedWindow = await prisma.examWindow.update({
        where: { id: windowId },
        data: updateData,
        include: {
          exam: {
            select: { id: true, titulo: true }
          },
          inscripciones: {
            include: {
              user: {
                select: { id: true, nombre: true, email: true }
              }
            }
          }
        }
      });

      res.json(updatedWindow);
    } catch (error: any) {
      console.error('Error actualizando ventana:', error);
      res.status(500).json({ error: 'Error interno del servidor' });
    }
  });

  // Toggle rápido de activación/desactivación
  router.patch('/:id/toggle', authenticateToken, requireRole(['professor']), async (req, res) => {
    const windowId = parseInt(req.params.id);

    try {
      // Verificar que la ventana existe y pertenece al profesor
      const existingWindow = await prisma.examWindow.findFirst({
        where: {
          id: windowId,
          exam: {
            profesorId: req.user!.userId
          }
        }
      });

      if (!existingWindow) {
        return res.status(404).json({ error: 'Ventana no encontrada o no tienes permisos' });
      }

      const updatedWindow = await prisma.examWindow.update({
        where: { id: windowId },
        data: {
          activa: !existingWindow.activa
        }
      });

      res.json({ success: true, activa: updatedWindow.activa });
    } catch (error: any) {
      console.error('Error en toggle:', error);
      res.status(500).json({ error: 'Error interno del servidor' });
    }
  });

  // Endpoint toggle-presentismo eliminado (funcionalidad removida)

  // Endpoint toggle-presentismo eliminado (funcionalidad removida)

  // Eliminar ventana de examen
  router.delete('/:id', authenticateToken, requireRole(['professor']), async (req, res) => {
    const windowId = parseInt(req.params.id);

    try {
      // Verificar que la ventana existe y pertenece al profesor
      const existingWindow = await prisma.examWindow.findFirst({
        where: {
          id: windowId,
          exam: {
            profesorId: req.user!.userId
          }
        },
        include: {
          inscripciones: true
        }
      });

      if (!existingWindow) {
        return res.status(404).json({ error: 'Ventana no encontrada o no tienes permisos' });
      }

      // No permitir eliminar si ya hay inscripciones
      if (existingWindow.inscripciones.length > 0) {
        return res.status(400).json({ error: 'No se puede eliminar una ventana con inscripciones' });
      }

      await prisma.examWindow.delete({
        where: { id: windowId }
      });

      res.json({ success: true, message: 'Ventana eliminada correctamente' });
    } catch (error: any) {
      console.error('Error eliminando ventana:', error);
      res.status(500).json({ error: 'Error interno del servidor' });
    }
  });

  // Alternar estado de inscripciones (Programada <-> Cerrada a inscripciones)
  router.patch('/:id/toggle-inscripciones', authenticateToken, requireRole(['professor']), async (req, res) => {
    const windowId = parseInt(req.params.id);

    try {
      // Verificar que la ventana existe y pertenece al profesor
      const existingWindow = await prisma.examWindow.findFirst({
        where: {
          id: windowId,
          exam: {
            profesorId: req.user!.userId
          }
        }
      });

      if (!existingWindow) {
        return res.status(404).json({ error: 'Ventana no encontrada o no tienes permisos' });
      }

      // Solo permitir toggle entre 'programada' y 'cerrada_inscripciones'
      if (!['programada', 'cerrada_inscripciones'].includes(existingWindow.estado)) {
        return res.status(400).json({
          error: 'Solo se puede alternar inscripciones en ventanas programadas o cerradas a inscripciones'
        });
      }

      const newEstado = existingWindow.estado === 'programada' ? 'cerrada_inscripciones' : 'programada';

      const updatedWindow = await prisma.examWindow.update({
        where: { id: windowId },
        data: { estado: newEstado },
        include: {
          exam: { select: { id: true, titulo: true } },
          inscripciones: {
            include: {
              user: { select: { id: true, nombre: true, email: true } }
            }
          }
        }
      });

      res.json({
        success: true,
        estado: updatedWindow.estado,
        message: `Inscripciones ${newEstado === 'programada' ? 'abiertas' : 'cerradas'}`,
        window: updatedWindow
      });
    } catch (error: any) {
      console.error('Error alternando inscripciones:', error);
      res.status(500).json({ error: 'Error interno del servidor' });
    }
  });

  // Actualizar estados automáticamente basado en fechas y horarios
  router.patch('/update-statuses', authenticateToken, requireRole(['professor']), async (req, res) => {
    try {
      const updatedWindows = await updateWindowStatuses(prisma, req.user!.userId, true, true);

      res.json({
        success: true,
        message: `Se actualizaron ${updatedWindows.length} ventanas`,
        updatedCount: updatedWindows.length,
        updatedWindows: updatedWindows
      });
    } catch (error: any) {
      console.error('Error actualizando estados:', error);
      res.status(500).json({ error: 'Error interno del servidor' });
    }
  });

  // Activar/desactivar ventana de examen
  router.patch('/:id/toggle-active', authenticateToken, requireRole(['professor']), async (req, res) => {
    try {
      const windowId = parseInt(req.params.id);
      const profesorId = req.user!.userId;

      // Verificar que la ventana pertenezca al profesor
      const existingWindow = await prisma.examWindow.findFirst({
        where: {
          id: windowId,
          exam: { profesorId: profesorId }
        },
        include: {
          exam: { select: { titulo: true } }
        }
      });

      if (!existingWindow) {
        return res.status(404).json({ error: 'Ventana de examen no encontrada' });
      }

      // No permitir desactivar ventanas en curso o finalizadas
      if (existingWindow.estado === 'en_curso') {
        return res.status(400).json({
          error: 'No se puede desactivar una ventana que está en curso'
        });
      }

      if (existingWindow.estado === 'finalizada') {
        return res.status(400).json({
          error: 'No se puede modificar una ventana finalizada'
        });
      }

      // Cambiar el estado activo
      const updatedWindow = await prisma.examWindow.update({
        where: { id: windowId },
        data: { activa: !existingWindow.activa },
        include: {
          exam: { select: { titulo: true } },
          inscripciones: {
            where: { cancelledAt: null },
            select: { id: true }
          }
        }
      });

      // Socket.IO broadcast eliminado - cambios se reflejan al refrescar la página

      const action = updatedWindow.activa ? 'activada' : 'desactivada';

      res.json({
        success: true,
        message: `Ventana ${action} correctamente`,
        window: {
          id: updatedWindow.id,
          activa: updatedWindow.activa,
          estado: updatedWindow.estado,
          examTitulo: updatedWindow.exam.titulo
        }
      });

    } catch (error: any) {
      console.error('Error cambiando estado activo de ventana:', error);
      res.status(500).json({ error: 'Error interno del servidor' });
    }
  });

  // POST /exam-windows/:id/cerrar - Cierra el examen para todos: nadie puede seguir
  // rindiendo y los intentos en curso se finalizan con lo que tengan guardado.
  router.post('/:id/cerrar', authenticateToken, requireRole(['professor']), async (req, res) => {
    const windowId = parseInt(req.params.id);

    if (isNaN(windowId)) {
      return res.status(400).json({ error: "ID de ventana inválido" });
    }

    try {
      const existingWindow = await prisma.examWindow.findFirst({
        where: { id: windowId, exam: { profesorId: req.user!.userId } }
      });

      if (!existingWindow) {
        return res.status(404).json({ error: 'Ventana no encontrada o no tienes permisos' });
      }

      if (existingWindow.estado === 'finalizada') {
        return res.status(400).json({ error: 'El examen ya está cerrado' });
      }

      const { finalizados, total } = await closeExamWindow(prisma, windowId);

      res.json({
        success: true,
        message: total > 0
          ? `Examen cerrado. Se finalizaron ${finalizados} de ${total} intentos en curso.`
          : 'Examen cerrado.',
        finalizados,
        total
      });
    } catch (error) {
      console.error('Error cerrando ventana:', error);
      res.status(500).json({ error: 'Error interno del servidor' });
    }
  });

  // POST /exam-windows/:id/habilitar-parte - Habilita la siguiente parte para todos
  router.post('/:id/habilitar-parte', authenticateToken, requireRole(['professor']), async (req, res) => {
    const windowId = parseInt(req.params.id);

    if (isNaN(windowId)) {
      return res.status(400).json({ error: "ID de ventana inválido" });
    }

    try {
      const existingWindow = await prisma.examWindow.findFirst({
        where: { id: windowId, exam: { profesorId: req.user!.userId } },
        include: { exam: { select: { _count: { select: { partes: true } } } } }
      });

      if (!existingWindow) {
        return res.status(404).json({ error: 'Ventana no encontrada o no tienes permisos' });
      }

      if (existingWindow.modoAvanceParte !== 'manual') {
        return res.status(400).json({ error: 'La ventana no está en modo de habilitación del profesor' });
      }

      if (existingWindow.partesHabilitadas >= existingWindow.exam._count.partes) {
        return res.status(400).json({ error: 'Todas las partes ya están habilitadas' });
      }

      const updatedWindow = await prisma.examWindow.update({
        where: { id: windowId },
        data: { partesHabilitadas: existingWindow.partesHabilitadas + 1 }
      });

      res.json({
        success: true,
        message: `Parte ${updatedWindow.partesHabilitadas} habilitada para todos`,
        partesHabilitadas: updatedWindow.partesHabilitadas
      });
    } catch (error) {
      console.error('Error habilitando parte:', error);
      res.status(500).json({ error: 'Error interno del servidor' });
    }
  });

  // GET /exam-windows/:id/esperando-parte - Alumnos que terminaron una parte y esperan la siguiente
  router.get('/:id/esperando-parte', authenticateToken, requireRole(['professor']), async (req, res) => {
    const windowId = parseInt(req.params.id);

    if (isNaN(windowId)) {
      return res.status(400).json({ error: "ID de ventana inválido" });
    }

    try {
      const existingWindow = await prisma.examWindow.findFirst({
        where: { id: windowId, exam: { profesorId: req.user!.userId } }
      });

      if (!existingWindow) {
        return res.status(404).json({ error: 'Ventana no encontrada o no tienes permisos' });
      }

      res.json(await getStudentsWaitingNextPart(prisma, windowId));
    } catch (error) {
      console.error('Error obteniendo alumnos esperando parte:', error);
      res.status(500).json({ error: 'Error interno del servidor' });
    }
  });

  // POST /exam-windows/:id/habilitar-alumnos - Habilita la siguiente parte a los alumnos elegidos
  router.post('/:id/habilitar-alumnos', authenticateToken, requireRole(['professor']), async (req, res) => {
    const windowId = parseInt(req.params.id);
    const { attemptIds } = req.body;

    if (isNaN(windowId)) {
      return res.status(400).json({ error: "ID de ventana inválido" });
    }

    if (!Array.isArray(attemptIds) || attemptIds.length === 0 || !attemptIds.every(id => Number.isInteger(id))) {
      return res.status(400).json({ error: "Elegí al menos un alumno" });
    }

    try {
      const existingWindow = await prisma.examWindow.findFirst({
        where: { id: windowId, exam: { profesorId: req.user!.userId } }
      });

      if (!existingWindow) {
        return res.status(404).json({ error: 'Ventana no encontrada o no tienes permisos' });
      }

      if (existingWindow.modoAvanceParte !== 'manual') {
        return res.status(400).json({ error: 'La ventana no está en modo de habilitación del profesor' });
      }

      const habilitados = await enableNextPartForStudents(prisma, windowId, attemptIds);

      res.json({ success: true, habilitados });
    } catch (error) {
      console.error('Error habilitando alumnos:', error);
      res.status(500).json({ error: 'Error interno del servidor' });
    }
  });

  // GET /exam-windows/:id/tiempo - Fin del examen, alumnos rindiendo con su propio fin
  // e historial de extensiones de tiempo (solo ventanas con horario)
  router.get('/:id/tiempo', authenticateToken, requireRole(['professor']), async (req, res) => {
    const windowId = parseInt(req.params.id);

    if (isNaN(windowId)) {
      return res.status(400).json({ error: "ID de ventana inválido" });
    }

    try {
      const existingWindow = await prisma.examWindow.findFirst({
        where: { id: windowId, exam: { profesorId: req.user!.userId } }
      });

      if (!existingWindow) {
        return res.status(404).json({ error: 'Ventana no encontrada o no tienes permisos' });
      }

      const tiempo = await getTiempoDeVentana(prisma, windowId);
      if (!tiempo) {
        return res.status(400).json({ error: 'La ventana no tiene horario' });
      }

      res.json(tiempo);
    } catch (error) {
      console.error('Error obteniendo tiempo de la ventana:', error);
      res.status(500).json({ error: 'Error interno del servidor' });
    }
  });

  // POST /exam-windows/:id/extender-tiempo - Da minutos extra a todos los alumnos
  // de la ventana, o a uno solo si se manda attemptId
  router.post('/:id/extender-tiempo', authenticateToken, requireRole(['professor']), async (req, res) => {
    const windowId = parseInt(req.params.id);
    const { minutos, motivo, attemptId } = req.body;

    if (isNaN(windowId)) {
      return res.status(400).json({ error: "ID de ventana inválido" });
    }

    try {
      const result = await otorgarExtension(prisma, {
        examWindowId: windowId,
        profesorId: req.user!.userId,
        minutos: Number(minutos),
        motivo: typeof motivo === 'string' ? motivo : undefined,
        attemptId: attemptId != null ? Number(attemptId) : null
      });

      if (result.error) {
        return res.status(result.error.status).json({ error: result.error.error });
      }

      res.status(201).json({ success: true, extension: result.extension });
    } catch (error) {
      console.error('Error extendiendo tiempo:', error);
      res.status(500).json({ error: 'Error interno del servidor' });
    }
  });

  // POST /exam-windows/:id/regenerar-codigo-parte - Nuevo código para pasar de parte
  router.post('/:id/regenerar-codigo-parte', authenticateToken, requireRole(['professor']), async (req, res) => {
    const windowId = parseInt(req.params.id);

    if (isNaN(windowId)) {
      return res.status(400).json({ error: "ID de ventana inválido" });
    }

    try {
      const existingWindow = await prisma.examWindow.findFirst({
        where: { id: windowId, exam: { profesorId: req.user!.userId } }
      });

      if (!existingWindow) {
        return res.status(404).json({ error: 'Ventana no encontrada o no tienes permisos' });
      }

      if (existingWindow.modoAvanceParte !== 'codigo') {
        return res.status(400).json({ error: 'La ventana no está en modo de habilitación por código' });
      }

      const updatedWindow = await prisma.examWindow.update({
        where: { id: windowId },
        data: { codigoParte: generateCodigoParte() }
      });

      res.json({ success: true, codigoParte: updatedWindow.codigoParte });
    } catch (error) {
      console.error('Error regenerando código de parte:', error);
      res.status(500).json({ error: 'Error interno del servidor' });
    }
  });

  // PUT /exam-windows/:windowId/publicar-notas - Publicar u ocultar notas de una ventana
  router.put("/:windowId/publicar-notas", authenticateToken, requireRole(['professor']), async (req, res) => {
    const windowId = parseInt(req.params.windowId);
    const professorId = req.user!.userId;
    const { notasPublicadas } = req.body;

    if (isNaN(windowId)) {
      return res.status(400).json({ error: "ID de ventana inválido" });
    }

    if (typeof notasPublicadas !== 'boolean') {
      return res.status(400).json({ error: "El campo notasPublicadas debe ser booleano" });
    }

    try {
      // Verificar que la ventana existe y pertenece al profesor
      const examWindow = await prisma.examWindow.findUnique({
        where: { id: windowId },
        include: {
          exam: {
            select: { profesorId: true }
          }
        }
      });

      if (!examWindow) {
        return res.status(404).json({ error: "Ventana no encontrada" });
      }

      if (examWindow.exam.profesorId !== professorId) {
        return res.status(403).json({ error: "No autorizado para modificar esta ventana" });
      }

      // Actualizar estado de publicación de notas
      const updatedWindow = await prisma.examWindow.update({
        where: { id: windowId },
        data: {
          notasPublicadas
        }
      });

      res.json({
        message: notasPublicadas ? 'Notas publicadas correctamente' : 'Notas ocultadas correctamente',
        notasPublicadas: updatedWindow.notasPublicadas
      });
    } catch (error) {
      console.error('Error actualizando publicación de notas:', error);
      res.status(500).json({ error: 'Error interno del servidor' });
    }
  });

  // 🚀 Inicializar sistema ULTRA-PRECISO de MILISEGUNDOS
  startMillisecondSystem(prisma);

  return router;
};

export default ExamWindowRoute;
