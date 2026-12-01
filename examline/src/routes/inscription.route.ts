import { type PrismaClient } from "@prisma/client";
import { Router } from "express";
import { authenticateToken, requireRole } from "../middleware/auth.ts";

const studentInscriptionResponse = (inscription: {
  id: number;
  userId: number;
  examWindowId: number;
  inscribedAt: Date;
  cancelledAt: Date | null;
  examWindow: {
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
  };
}) => ({
  id: inscription.id,
  userId: inscription.userId,
  examWindowId: inscription.examWindowId,
  inscribedAt: inscription.inscribedAt,
  cancelledAt: inscription.cancelledAt,
  examWindow: {
    id: inscription.examWindow.id,
    examId: inscription.examWindow.examId,
    nombre: inscription.examWindow.nombre,
    fechaInicio: inscription.examWindow.fechaInicio,
    duracion: inscription.examWindow.duracion,
    modalidad: inscription.examWindow.modalidad,
    cupoMaximo: inscription.examWindow.cupoMaximo,
    notas: inscription.examWindow.notas,
    estado: inscription.examWindow.estado,
    activa: inscription.examWindow.activa,
    sinTiempo: inscription.examWindow.sinTiempo,
    usaSEB: inscription.examWindow.usaSEB,
    notasPublicadas: inscription.examWindow.notasPublicadas,
  },
});

const InscriptionRoute = (prisma: PrismaClient) => {
  const router = Router();

  // Inscribirse a una ventana de examen (solo estudiantes)
  router.post('/', authenticateToken, requireRole(['student']), async (req, res) => {
    const { examWindowId } = req.body;
    const userId = req.user!.userId;

    try {
      // Verificar que la ventana existe y está disponible
      const examWindow = await prisma.examWindow.findUnique({
        where: { id: examWindowId },
        select: {
          id: true,
          examId: true,
          activa: true,
          estado: true,
          sinTiempo: true,
          fechaInicio: true,
          cupoMaximo: true,
          inscripciones: {
            where: { cancelledAt: null },
            select: { id: true }
          }
        }
      });

      if (!examWindow) {
        return res.status(404).json({ error: 'Ventana de examen no encontrada' });
      }

      // ⛔ NUEVA VALIDACIÓN
      const alreadyInscribedSameExam = await prisma.inscription.findFirst({
        where: {
          userId,
          cancelledAt: null,
          examWindow: {
            examId: examWindow.examId,
              NOT: { id: examWindowId }
          }
        }
      });

    if (alreadyInscribedSameExam) {
      return res.status(400).json({
        error: 'Ya estás inscrito en otra ventana de este examen'
      });
    }     

      

      // Validaciones
      if (!examWindow.activa) {
        return res.status(400).json({ error: 'Esta ventana no está disponible para inscripciones' });
      }

      if (examWindow.estado !== 'programada') {
        return res.status(400).json({ error: 'No se puede inscribir a esta ventana en su estado actual' });
      }

      // Solo verificar fecha de inicio para ventanas con tiempo
      if (!examWindow.sinTiempo && examWindow.fechaInicio && new Date() >= new Date(examWindow.fechaInicio)) {
        return res.status(400).json({ error: 'No se puede inscribir a una ventana que ya comenzó' });
      }

      // Verificar cupo
      if (examWindow.inscripciones.length >= examWindow.cupoMaximo) {
        return res.status(400).json({ error: 'No hay cupo disponible en esta ventana' });
      }

      // Verificar si ya está inscrito
      const existingInscription = await prisma.inscription.findUnique({
        where: {
          userId_examWindowId: {
            userId,
            examWindowId
          }
        }
      });

      if (existingInscription && !existingInscription.cancelledAt) {
        return res.status(400).json({ error: 'Ya estás inscrito en esta ventana' });
      }

      // Si había una inscripción cancelada, la reactivamos
      if (existingInscription && existingInscription.cancelledAt) {
        const reactivatedInscription = await prisma.inscription.update({
          where: { id: existingInscription.id },
          data: { 
            cancelledAt: null,
            inscribedAt: new Date()
          },
          select: {
            id: true,
            userId: true,
            examWindowId: true,
            inscribedAt: true,
            cancelledAt: true,
            examWindow: {
              select: {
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
                inscripciones: {
                  where: { cancelledAt: null },
                  select: { id: true }
                }
              }
            }
          }
        });
        // Si al reactivar se llenó el cupo, cerrar inscripciones
        const ocupados = reactivatedInscription.examWindow.inscripciones.length;
        const max = (reactivatedInscription.examWindow as any).cupoMaximo;
        if (ocupados >= max && (reactivatedInscription.examWindow as any).estado === 'programada') {
          const closed = await prisma.examWindow.update({
            where: { id: reactivatedInscription.examWindowId },
            data: { estado: 'cerrada_inscripciones' },
            include: { exam: { select: { profesorId: true, titulo: true } } }
          });

          // Notificación Socket.IO eliminada - cambio se reflejará al refrescar
        }

        return res.status(201).json(studentInscriptionResponse(reactivatedInscription));
      }

      // Crear nueva inscripción
      const inscription = await prisma.inscription.create({
        data: {
          userId,
          examWindowId
        },
        select: {
          id: true,
          userId: true,
          examWindowId: true,
          inscribedAt: true,
          cancelledAt: true,
          examWindow: {
            select: {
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
              inscripciones: {
                where: { cancelledAt: null },
                select: { id: true }
              }
            }
          }
        }
      });

      // Verificar cupo actualizado y cerrar automáticamente si se llena
      const ocupados = inscription.examWindow.inscripciones.length;
      const max = (inscription.examWindow as any).cupoMaximo;

      if (ocupados >= max && (inscription.examWindow as any).estado === 'programada') {
        const closed = await prisma.examWindow.update({
          where: { id: examWindowId },
          data: { estado: 'cerrada_inscripciones' },
          include: { exam: { select: { profesorId: true, titulo: true } } }
        });

        // Notificación Socket.IO eliminada - cambio se reflejará al refrescar
      }

      res.status(201).json(studentInscriptionResponse(inscription));
    } catch (error: any) {
      console.error('Error en inscripción:', error);
      res.status(500).json({ error: 'Error interno del servidor' });
    }
  });

  // Obtener inscripciones del usuario
  router.get('/mis-inscripciones', authenticateToken, requireRole(['student']), async (req, res) => {
    try {
      const inscriptions = await prisma.inscription.findMany({
        where: {
          userId: req.user!.userId,
          cancelledAt: null
        },
        select: {
          id: true,
          inscribedAt: true,
          cancelledAt: true,
          examWindowId: true,
          examWindow: {
            select: {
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
                  profesor: {
                    select: { nombre: true }
                  }
                }
              }
            }
          }
        },
        orderBy: {
          examWindow: {
            fechaInicio: 'asc'
          }
        }
      });

      res.json(inscriptions);
    } catch (error: any) {
      console.error('Error obteniendo inscripciones:', error);
      res.status(500).json({ error: 'Error interno del servidor' });
    }
  });

  // Cancelar inscripción (el propio alumno, o el profesor dueño del examen dando de baja a un inscripto)
  router.delete('/:id', authenticateToken, requireRole(['student', 'professor']), async (req, res) => {
    const inscriptionId = parseInt(req.params.id);
    const userId = req.user!.userId;
    const isProfessor = req.user!.rol === 'professor';

    try {
      // Verificar que la inscripción existe: el alumno solo puede cancelar la suya,
      // el profesor puede dar de baja cualquier inscripción de una ventana de su examen
      const inscription = await prisma.inscription.findFirst({
        where: {
          id: inscriptionId,
          cancelledAt: null,
          ...(isProfessor
            ? { examWindow: { exam: { profesorId: userId } } }
            : { userId })
        },
        include: {
          examWindow: {
            omit: { codigoParte: true, sebQuitPassword: true, sebSettingsPassword: true },
            include: {
              exam: { select: { titulo: true } }
            }
          }
        }
      });

      if (!inscription) {
        return res.status(404).json({ error: 'Inscripción no encontrada' });
      }

      // Verificar que la ventana no haya comenzado (solo para ventanas con tiempo, y solo aplica al propio alumno)
      if (!isProfessor && !inscription.examWindow.sinTiempo && inscription.examWindow.fechaInicio &&
          new Date() >= new Date(inscription.examWindow.fechaInicio)) {
        return res.status(400).json({ error: 'No se puede cancelar la inscripción una vez que la ventana comenzó' });
      }

      // Marcar como cancelada
      const cancelledInscription = await prisma.inscription.update({
        where: { id: inscriptionId },
        data: { cancelledAt: new Date() }
      });

      // 🔄 Reabrir inscripciones si había estado "cerrada_inscripciones" y ahora hay cupo
      try {
        const windowNow = await prisma.examWindow.findUnique({
          where: { id: inscription.examWindow.id },
          include: {
            exam: { select: { profesorId: true, titulo: true } },
            inscripciones: { where: { cancelledAt: null } }
          }
        });

        if (windowNow) {
          const ocupados = windowNow.inscripciones.length;
          const max = windowNow.cupoMaximo;
          const now = new Date();

          // Solo reabrir si:
          // - Estado actual es 'cerrada_inscripciones'
          // - Hay cupo disponible
          // - Para ventanas sin tiempo: siempre se puede reabrir
          // - Para ventanas con tiempo: aún no comenzó la ventana
          const canReopen = windowNow.sinTiempo || 
                          (windowNow.fechaInicio && now < new Date(windowNow.fechaInicio));

          if (windowNow.estado === 'cerrada_inscripciones' && ocupados < max && canReopen) {
            const reopened = await prisma.examWindow.update({
              where: { id: windowNow.id },
              data: { estado: 'programada' }
            });

            // Notificación Socket.IO eliminada - cambio se reflejará al refrescar
          }
        }
      } catch (e) {
        // Error evaluando reapertura automática
        console.error('Error evaluando reapertura:', e);
      }

      res.json({ success: true, message: 'Inscripción cancelada correctamente' });
    } catch (error: any) {
      console.error('Error cancelando inscripción:', error);
      res.status(500).json({ error: 'Error interno del servidor' });
    }
  });

  // Obtener inscripciones de una ventana (para profesores)
  router.get('/ventana/:windowId', authenticateToken, requireRole(['professor']), async (req, res) => {
    const windowId = parseInt(req.params.windowId);

    try {
      // Verificar que la ventana pertenece al profesor
      const examWindow = await prisma.examWindow.findFirst({
        where: {
          id: windowId,
          exam: {
            profesorId: req.user!.userId
          }
        }
      });

      if (!examWindow) {
        return res.status(404).json({ error: 'Ventana no encontrada o no tienes permisos' });
      }

      const inscriptions = await prisma.inscription.findMany({
        where: {
          examWindowId: windowId,
          cancelledAt: null
        },
        include: {
          user: {
            select: { id: true, nombre: true, email: true }
          }
        },
        orderBy: {
          inscribedAt: 'asc'
        }
      });

      res.json(inscriptions);
    } catch (error: any) {
      console.error('Error obteniendo inscripciones de ventana:', error);
      res.status(500).json({ error: 'Error interno del servidor' });
    }
  });

  return router;
};

export default InscriptionRoute;