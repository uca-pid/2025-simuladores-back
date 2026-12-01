import { type PrismaClient } from "@prisma/client";
import { Router } from "express";
import crypto from "crypto";
import { generateToken, refreshToken } from "../utils/jwt.ts";
import { authenticateToken, requireRole } from "../middleware/auth.ts";
import { loginRateLimit, signupRateLimit, forgotPasswordRateLimit } from "../middleware/rateLimit.ts";
import { sendPasswordResetEmail } from "../utils/email.ts";
import { hashearPassword, validarFortalezaPassword, verificarPassword } from "../utils/password.ts";

const EMAIL_VALIDO = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const UserRoute = (prisma: PrismaClient) => {
  const router = Router();

  // Obtener un usuario por id (protected)
  router.get('/:id', authenticateToken, async (req, res) => {
    try {
      const targetUserId = parseInt(req.params.id);
      const requestingUserId = req.user!.userId;
      const requestingUserRole = req.user!.rol;

      // Validación de permisos: solo el propietario, profesores o system pueden ver detalles
      if (requestingUserRole === 'student' && requestingUserId !== targetUserId) {
        return res.status(403).json({ error: 'No tienes permisos para ver este usuario' });
      }

      const user = await prisma.user.findUnique({
        where: { id: targetUserId },
        select: { id: true, nombre: true, email: true, rol: true },
      });

      if (!user) {
        return res.status(404).json({ error: 'Usuario no encontrado.' });
      }

      res.json(user);
    } catch (error) {
      res.status(500).json({ error: 'Error al obtener el usuario.' });
    }
  });

// Registrar usuario
  router.post("/signup", signupRateLimit, async (req, res) => {
    // El rol NO se toma del body: el registro público siempre crea alumnos.
    // Los profesores se dan de alta con `npm run promote-professor -- <email>`
    // (scripts/promoteProfessor.ts). Antes se aceptaba rol: "professor" del
    // body, y cualquiera podía crearse una cuenta de profesor (ticket #47).
    const { nombre, email, password } = req.body;

    try {
      if (typeof nombre !== "string" || !nombre.trim() || typeof email !== "string" || !EMAIL_VALIDO.test(email)) {
        return res.status(400).json({ error: "Nombre y email válidos son requeridos." });
      }
      const errorPassword = validarFortalezaPassword(password);
      if (errorPassword) {
        return res.status(400).json({ error: errorPassword });
      }

      const existingUser = await prisma.user.findUnique({ where: { email } });
      if (existingUser) {
        return res.status(400).json({ error: "El email ya está registrado." });
      }

      // La contraseña llega tal cual (por HTTPS) y se hashea sólo acá (ver utils/password.ts)
      const doubleHashedPassword = await hashearPassword(password);

      const user = await prisma.user.create({
        data: {
          nombre,
          email,
          password: doubleHashedPassword,
          rol: "student",
        },
        select: { id: true, nombre: true, email: true, rol: true },
      });

      res.status(201).json(user);

    } catch (error) {
      console.error("Error al crear el usuario:", error);
      res.status(500).json({ error: "Error al crear el usuario." });
    }
  });


  // Login
router.post('/login', loginRateLimit, async (req, res) => {
  const { email, password } = req.body;

  try {
    const user = await prisma.user.findUnique({ where: { email } });

    // Hash dummy para evitar timing attacks si el usuario no existe
    const dummyHash =
      '$2a$10$CwTycUXWue0Thq9StjUM0uJ8hDigw1k3DybZ0SqnXl16/ZDpD9KpW'; // bcrypt de "dummy"

    const passwordToCompare = user ? user.password : dummyHash;

    // Acepta el formato nuevo y el viejo (SHA-256 del front) y migra al nuevo
    const verificacion = await verificarPassword(password, user ? user.email : String(email ?? ''), passwordToCompare);

    // ❌ NO diferenciar si el email existe o no
    if (!user || !verificacion.ok) {
      return res.status(401).json({
        error: 'Credenciales inválidas',
      });
    }

    if (verificacion.necesitaRehash) {
      await prisma.user.update({ where: { id: user.id }, data: { password: await hashearPassword(password) } });
    }

    const tokenPayload = {
      userId: user.id,
      email: user.email,
      nombre: user.nombre,
      rol: user.rol,
    };

    const token = generateToken(tokenPayload);

    return res.json({
      message: 'Login exitoso',
      token,
      user: {
        userId: user.id,
        nombre: user.nombre,
        email: user.email,
        rol: user.rol,
      },
    });
  } catch (error) {
    console.error('Error al verificar el usuario:', error);
    return res.status(500).json({
      error: 'Hubo un problema al verificar las credenciales',
    });
  }
});

  // Solicitar recuperación de contraseña
  router.post('/forgot-password', forgotPasswordRateLimit, async (req, res) => {
    const { email } = req.body;

    try {
      const user = await prisma.user.findUnique({ where: { email } });

      // ❌ NO revelar si el email existe o no
      if (user) {
        const resetToken = crypto.randomBytes(32).toString('hex');
        const resetTokenExpiry = new Date(Date.now() + 60 * 60 * 1000); // 1 hora

        await prisma.user.update({
          where: { id: user.id },
          data: { resetToken, resetTokenExpiry },
        });

        await sendPasswordResetEmail(user.email, user.nombre, resetToken);
      }

      res.json({ message: 'Si el email está registrado, vas a recibir un link para restablecer tu contraseña.' });
    } catch (error) {
      console.error('Error al solicitar recuperación de contraseña:', error);
      res.status(500).json({ error: 'Hubo un problema al procesar la solicitud.' });
    }
  });

  // Restablecer contraseña con token
  router.post('/reset-password/:token', async (req, res) => {
    const { token } = req.params;
    const { password, email } = req.body;

    try {
      const errorPassword = validarFortalezaPassword(password);
      if (errorPassword) {
        return res.status(400).json({ error: errorPassword });
      }
      if (!email || typeof email !== 'string') {
        return res.status(400).json({ error: 'Ingresá tu email para confirmar el cambio.' });
      }

      const user = await prisma.user.findUnique({ where: { resetToken: token } });

      if (!user || !user.resetTokenExpiry || user.resetTokenExpiry < new Date()) {
        return res.status(400).json({ error: 'El link de recuperación es inválido o expiró.' });
      }

      // El front hashea la contraseña nueva usando el email tipeado como sal (igual
      // que en el login). Si no es el email de la cuenta, el hash guardado nunca
      // coincidiría al iniciar sesión y la cuenta quedaría bloqueada: se rechaza
      // sin consumir el link, para que pueda corregirlo y volver a intentar.
      if (email.trim().toLowerCase() !== user.email.trim().toLowerCase()) {
        return res.status(400).json({ error: 'El email no corresponde a este link de recuperación.' });
      }

      const doubleHashedPassword = await hashearPassword(password);

      await prisma.user.update({
        where: { id: user.id },
        data: {
          password: doubleHashedPassword,
          resetToken: null,
          resetTokenExpiry: null,
        },
      });

      res.json({ message: 'Contraseña actualizada correctamente.' });
    } catch (error) {
      console.error('Error al restablecer contraseña:', error);
      res.status(500).json({ error: 'Hubo un problema al restablecer la contraseña.' });
    }
  });

  // Token refresh endpoint
  router.post('/refresh-token', authenticateToken, async (req, res) => {
    try {
      if (!req.user) {
        return res.status(401).json({ error: 'Usuario no autenticado' });
      }

      // Releer el usuario desde la base en vez de reusar el payload decodificado
      // del JWT viejo (que trae exp/iat/iss y, si un usuario fue borrado o
      // cambió de rol, datos desactualizados).
      const user = await prisma.user.findUnique({
        where: { id: req.user.userId },
        select: { id: true, nombre: true, email: true, rol: true },
      });

      if (!user) {
        return res.status(401).json({ error: 'Usuario no encontrado' });
      }

      const tokenPayload = {
        userId: user.id,
        email: user.email,
        nombre: user.nombre,
        rol: user.rol,
      };

      const newToken = refreshToken(tokenPayload);

      res.json({
        message: 'Token renovado exitosamente',
        token: newToken,
        user: tokenPayload,
      });
    } catch (error) {
      console.error('Error al renovar token:', error);
      res.status(500).json({ error: 'Error al renovar el token' });
    }
  });

  // Get current user info (protected route)
  router.get('/me', authenticateToken, async (req, res) => {
    try {
      if (!req.user) {
        return res.status(401).json({ error: 'Usuario no autenticado' });
      }

      const user = await prisma.user.findUnique({
        where: { id: req.user.userId },
        select: { id: true, nombre: true, email: true, rol: true },
      });

      if (!user) {
        return res.status(404).json({ error: 'Usuario no encontrado' });
      }

      res.json(user);
    } catch (error) {
      console.error('Error al obtener información del usuario:', error);
      res.status(500).json({ error: 'Error al obtener información del usuario' });
    }
  });

  router.put('/:id', authenticateToken, async (req, res) => {
  const { nombre, password, currentPassword } = req.body;
  const targetUserId = parseInt(req.params.id);

  try {
    // Todos solo pueden actualizar su propio perfil
    if (req.user!.userId !== targetUserId) {
      return res.status(403).json({ error: 'No tienes permisos para actualizar este usuario' });
    }

    const user = await prisma.user.findUnique({ where: { id: targetUserId } });
    if (!user) return res.status(404).json({ error: 'Usuario no encontrado' });

    const dataToUpdate: any = {};
    if (nombre) dataToUpdate.nombre = nombre;

    // Cambiar contraseña
    if (password && password.trim() !== "") {
      if (!currentPassword) {
        return res.status(400).json({ error: 'Debe ingresar la contraseña actual para cambiarla' });
      }

      // La contraseña actual puede estar todavía en el formato viejo (ver utils/password.ts)
      const verificacion = await verificarPassword(currentPassword, user.email, user.password);
      if (!verificacion.ok) {
        return res.status(400).json({ error: 'Contraseña actual incorrecta' });
      }

      const errorPassword = validarFortalezaPassword(password);
      if (errorPassword) {
        return res.status(400).json({ error: errorPassword });
      }

      dataToUpdate.password = await hashearPassword(password);
    }

    const updatedUser = await prisma.user.update({
      where: { id: targetUserId },
      data: dataToUpdate,
      select: { id: true, nombre: true, email: true, rol: true },
    });

    res.json(updatedUser);
  } catch (error) {
    console.error('Error al actualizar usuario:', error);
    res.status(500).json({ error: 'Error actualizando usuario' });
  }
});



  // Eliminar usuario
  /*router.delete('/:id', async (req, res) => {
    try {
      const id = parseInt(req.params.id);

      const user = await prisma.user.findUnique({ where: { id } });
      if (!user) {
        return res.status(404).json({ error: 'Usuario no encontrado.' });
      }

      await prisma.user.delete({ where: { id } });

      res.json({ message: 'Usuario eliminado correctamente.' });
    } catch (error) {
      console.error('Error al eliminar usuario:', error);
      res.status(500).json({ error: 'Error al eliminar el usuario.' });
    }
  });*/
// Eliminar usuario y todos sus datos relacionados (cada uno puede borrarse a sí mismo)
router.delete('/:id', authenticateToken, async (req, res) => {
  try {
    const userId = parseInt(req.params.id);

    // Solo el propietario puede eliminar su propia cuenta
    if (req.user!.userId !== userId) {
      return res.status(403).json({ error: 'Solo puedes eliminar tu propia cuenta' });
    }

    // Verificar si el usuario existe
    const user = await prisma.user.findUnique({
      where: { id: userId },
      include: { exams: true }, // Incluye los exámenes que el usuario creó como profesor
    });

    if (!user) {
      return res.status(404).json({ error: "Usuario no encontrado." });
    }

    // Obtener todos los IDs de exámenes que el usuario creó
    const examIds = user.exams.map(exam => exam.id);

    // Eliminar en cascada todos los datos relacionados con sus exámenes
    if (examIds.length > 0) {
      // 1. Eliminar archivos de examen de TODOS los usuarios relacionados con estos exámenes
      await prisma.examFile.deleteMany({
        where: { examId: { in: examIds } }
      });

      // 2. Eliminar intentos de examen de TODOS los usuarios
      await prisma.examAttempt.deleteMany({
        where: { examId: { in: examIds } }
      });

      // 3. Eliminar historial de exámenes
      await prisma.examHistory.deleteMany({
        where: { examId: { in: examIds } }
      });

      // 4. Obtener IDs de ventanas de estos exámenes
      const examWindows = await prisma.examWindow.findMany({
        where: { examId: { in: examIds } },
        select: { id: true }
      });
      const windowIds = examWindows.map(w => w.id);

      if (windowIds.length > 0) {
        // 5. Eliminar inscripciones a estas ventanas
        await prisma.inscription.deleteMany({
          where: { examWindowId: { in: windowIds } }
        });

        // 6. Eliminar las ventanas
        await prisma.examWindow.deleteMany({
          where: { id: { in: windowIds } }
        });
      }

      // 7. Eliminar preguntas de los exámenes (Pregunta se relaciona por partId, no examId)
      await prisma.pregunta.deleteMany({
        where: { parte: { examId: { in: examIds } } }
      });

      // 7.5. Eliminar las partes del examen (ExamPart no tiene onDelete: Cascade
      // desde Exam, así que hay que borrarlas explícitamente antes del examen)
      await prisma.examPart.deleteMany({
        where: { examId: { in: examIds } }
      });

      // 8. Eliminar los exámenes
      await prisma.exam.deleteMany({
        where: { id: { in: examIds } }
      });
    }

    // Eliminar datos del usuario como estudiante
    // 9. Eliminar archivos del usuario en otros exámenes
    await prisma.examFile.deleteMany({
      where: { userId: userId }
    });

    // 10. Eliminar intentos del usuario en otros exámenes
    await prisma.examAttempt.deleteMany({
      where: { userId: userId }
    });

    // 11. Eliminar historial del usuario
    await prisma.examHistory.deleteMany({
      where: { userId: userId }
    });

    // 12. Eliminar inscripciones del usuario
    await prisma.inscription.deleteMany({
      where: { userId: userId }
    });

    // 12.5. Eliminar preguntas del banco de preguntas del usuario (si es profesor)
    await prisma.questionBank.deleteMany({
      where: { profesorId: userId }
    });

    // 13. Finalmente, eliminar al usuario
    await prisma.user.delete({ where: { id: userId } });

    res.json({
      message: `Usuario ${user.nombre} y todos sus datos relacionados han sido eliminados completamente.`,
    });
  } catch (error) {
    console.error("Error en el proceso de eliminación:", error);
    res.status(500).json({ error: "Error en el proceso de eliminación del usuario." });
  }
});


  return router;
};



export default UserRoute;
