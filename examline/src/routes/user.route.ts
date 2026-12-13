import { type PrismaClient } from "@prisma/client";
import { Router } from "express";
import crypto from "crypto";
import { generateToken, refreshToken, SESION_MAXIMA_HORAS } from "../utils/jwt.ts";
import { authenticateToken, requireRole } from "../middleware/auth.ts";
import { loginRateLimit, signupRateLimit, forgotPasswordRateLimit } from "../middleware/rateLimit.ts";
import { sendPasswordResetEmail } from "../utils/email.ts";
import { hashearPassword, validarFortalezaPassword, verificarPassword } from "../utils/password.ts";

const EMAIL_VALIDO = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const UserRoute = (prisma: PrismaClient) => {
  const router = Router();

  // Get current user info before the parameterized /:id route.
  router.get('/me', authenticateToken, async (req, res) => {
    try {
      const user = await prisma.user.findUnique({
        where: { id: req.user!.userId },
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

  // Obtener un usuario por id (protected)
  router.get('/:id', authenticateToken, async (req, res) => {
    try {
      const targetUserId = parseInt(req.params.id);
      const requestingUserId = req.user!.userId;
      const requestingUserRole = req.user!.rol;

      if (!Number.isInteger(targetUserId) || targetUserId < 1) {
        return res.status(400).json({ error: 'ID de usuario inválido' });
      }

      const accessFilter = requestingUserRole === 'system'
        ? { id: targetUserId }
        : {
            id: targetUserId,
            OR: [
              { id: requestingUserId },
              ...(requestingUserRole === 'professor' ? [{
                inscripciones: {
                  some: {
                    cancelledAt: null,
                    examWindow: { exam: { profesorId: requestingUserId } },
                  },
                },
              }] : []),
            ],
          };
      const user = await prisma.user.findFirst({
        where: accessFilter,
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
      if (typeof nombre !== "string" || !nombre.trim() || typeof email !== "string" || !EMAIL_VALIDO.test(email.trim())) {
        return res.status(400).json({ error: "Nombre y email válidos son requeridos." });
      }
      const normalizedEmail = email.trim().toLowerCase();
      const errorPassword = validarFortalezaPassword(password);
      if (errorPassword) {
        return res.status(400).json({ error: errorPassword });
      }

      // La contraseña llega tal cual (por HTTPS) y se hashea sólo acá (ver utils/password.ts).
      // Se hashea antes de buscar la cuenta para que la respuesta tarde lo mismo
      // exista o no, y no se pueda saber qué emails están registrados.
      const passwordHash = await hashearPassword(password);

      const existingUser = await prisma.user.findFirst({
        where: { email: { equals: normalizedEmail, mode: "insensitive" } },
        select: { id: true },
      });
      if (existingUser) {
        return res.status(202).json({
          message: "Si el correo estaba disponible, la cuenta se registró. Iniciá sesión para continuar.",
        });
      }

      await prisma.user.create({
        data: {
          nombre,
          email: normalizedEmail,
          password: passwordHash,
          rol: "student",
        },
      });

      res.status(202).json({
        message: "Si el correo estaba disponible, la cuenta se registró. Iniciá sesión para continuar.",
      });

    } catch (error) {
      if (typeof error === "object" && error !== null && "code" in error && error.code === "P2002") {
        return res.status(202).json({
          message: "Si el correo estaba disponible, la cuenta se registró. Iniciá sesión para continuar.",
        });
      }
      console.error("Error al crear el usuario:", error);
      res.status(500).json({ error: "Error al crear el usuario." });
    }
  });


  // Login
router.post('/login', loginRateLimit, async (req, res) => {
  const { email, password } = req.body;

  try {
    if (typeof password !== "string" || password.length === 0) {
      return res.status(400).json({ error: "Email y contraseña son requeridos" });
    }
    const normalizedEmail = typeof email === "string" ? email.trim().toLowerCase() : "";
    const user = normalizedEmail
      ? await prisma.user.findFirst({
          where: { email: { equals: normalizedEmail, mode: "insensitive" } },
        })
      : null;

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

    const token = generateToken({
      ...tokenPayload,
      tokenVersion: user.tokenVersion,
      sesionDesde: Math.floor(Date.now() / 1000),
    });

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
      const normalizedEmail = typeof email === "string" ? email.trim().toLowerCase() : "";
      const user = normalizedEmail
        ? await prisma.user.findFirst({
            where: { email: { equals: normalizedEmail, mode: "insensitive" } },
          })
        : null;

      // ❌ NO revelar si el email existe o no
      if (user) {
        const resetToken = crypto.randomBytes(32).toString('hex');
        const resetTokenHash = crypto.createHash("sha256").update(resetToken).digest("hex");
        const resetTokenExpiry = new Date(Date.now() + 60 * 60 * 1000); // 1 hora

        await prisma.user.update({
          where: { id: user.id },
          data: { resetToken: resetTokenHash, resetTokenExpiry },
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
      if (typeof token !== 'string' || !/^[a-f0-9]{64}$/i.test(token)) {
        return res.status(400).json({ error: 'El link de recuperación es inválido o expiró.' });
      }
      if (!email || typeof email !== 'string') {
        return res.status(400).json({ error: 'Ingresá tu email para confirmar el cambio.' });
      }

      const resetTokenHash = crypto.createHash("sha256").update(token).digest("hex");
      const user = await prisma.user.findUnique({ where: { resetToken: resetTokenHash } });

      if (!user || !user.resetTokenExpiry || user.resetTokenExpiry < new Date()) {
        return res.status(400).json({ error: 'El link de recuperación es inválido o expiró.' });
      }

      // Se pide el email de la cuenta para confirmar el cambio: si no es el de
      // la cuenta, se rechaza sin consumir el link.
      if (email.trim().toLowerCase() !== user.email.trim().toLowerCase()) {
        return res.status(400).json({ error: 'El email no corresponde a este link de recuperación.' });
      }

      const passwordHash = await hashearPassword(password);

      await prisma.user.update({
        where: { id: user.id },
        data: {
          password: passwordHash,
          resetToken: null,
          resetTokenExpiry: null,
          // Cierra las sesiones abiertas: un token robado deja de servir (#94)
          tokenVersion: { increment: 1 },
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
        select: { id: true, nombre: true, email: true, rol: true, tokenVersion: true },
      });

      if (!user) {
        return res.status(401).json({ error: 'Usuario no encontrado' });
      }

      // Límite absoluto: pasadas SESION_MAXIMA_HORAS desde el login no se renueva (#94).
      // Los tokens viejos no traen sesionDesde y cuentan desde que se emitieron.
      const sesionDesde = req.user.sesionDesde ?? (req.user as { iat?: number }).iat ?? 0;
      if (Date.now() / 1000 - sesionDesde > SESION_MAXIMA_HORAS * 60 * 60) {
        return res.status(401).json({ error: 'La sesión venció, volvé a iniciar sesión', code: 'SESSION_EXPIRED' });
      }

      const tokenPayload = {
        userId: user.id,
        email: user.email,
        nombre: user.nombre,
        rol: user.rol,
      };

      // Si la sesión venía de un intercambio SEB, el token nuevo conserva ese
      // vínculo: sin él, al primer refresh el alumno que rinde con SEB recibía
      // 403 en draft/advance/files (se había perdido al mergear #57 con #49).
      const newToken = refreshToken({
        ...tokenPayload,
        sebExchangeCodeId: req.user.sebExchangeCodeId,
        tokenVersion: user.tokenVersion,
        sesionDesde,
      });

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

  router.put('/:id', authenticateToken, async (req, res) => {
  const { nombre, password, currentPassword } = req.body;
  const targetUserId = parseInt(req.params.id);

  try {
    // Todos solo pueden actualizar su propio perfil
    if (req.user!.userId !== targetUserId) {
      return res.status(403).json({ error: 'No tienes permisos para actualizar este usuario' });
    }

    // Sólo texto: un objeto como {"set": "x"} llegaría a Prisma como operador
    if (nombre !== undefined && (typeof nombre !== 'string' || !nombre.trim())) {
      return res.status(400).json({ error: 'El nombre debe ser un texto no vacío' });
    }

    const user = await prisma.user.findUnique({ where: { id: targetUserId } });
    if (!user) return res.status(404).json({ error: 'Usuario no encontrado' });

    const dataToUpdate: any = {};
    if (nombre) dataToUpdate.nombre = nombre.trim();

    // Cambiar contraseña
    if (password !== undefined && password !== "") {
      const errorPassword = validarFortalezaPassword(password);
      if (errorPassword) {
        return res.status(400).json({ error: errorPassword });
      }
      if (typeof currentPassword !== "string" || currentPassword.length === 0) {
        return res.status(400).json({ error: 'Debe ingresar la contraseña actual para cambiarla' });
      }

      // La contraseña actual puede estar todavía en el formato viejo (ver utils/password.ts)
      const verificacion = await verificarPassword(currentPassword, user.email, user.password);
      if (!verificacion.ok) {
        return res.status(400).json({ error: 'Contraseña actual incorrecta' });
      }

      dataToUpdate.password = await hashearPassword(password);
      // Como en el reset (#94): cambiar la contraseña cierra las demás sesiones
      dataToUpdate.tokenVersion = { increment: 1 };
    }

    const { tokenVersion, ...updatedUser } = await prisma.user.update({
      where: { id: targetUserId },
      data: dataToUpdate,
      select: { id: true, nombre: true, email: true, rol: true, tokenVersion: true },
    });

    if (!dataToUpdate.password) {
      return res.json(updatedUser);
    }

    // Token nuevo para quien cambió la contraseña, así no se desloguea.
    // Conserva el inicio de la sesión: no extiende el límite de 12 h.
    const token = generateToken({
      userId: updatedUser.id,
      email: updatedUser.email,
      nombre: updatedUser.nombre,
      rol: updatedUser.rol,
      tokenVersion,
      sesionDesde: req.user!.sesionDesde ?? (req.user as { iat?: number }).iat ?? Math.floor(Date.now() / 1000),
    });
    res.json({ ...updatedUser, token });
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

    const outcome = await prisma.$transaction(async (tx) => {
      const user = await tx.user.findUnique({
        where: { id: userId },
        include: { exams: { select: { id: true } } },
      });

      if (!user) return { status: 404 as const };

      const examIds = user.exams.map(exam => exam.id);
      if (user.rol === "professor" && examIds.length > 0) {
        const submittedAttempts = await tx.examAttempt.count({
          where: { examId: { in: examIds } },
        });
        if (submittedAttempts > 0) return { status: 409 as const, error: "No se puede eliminar un profesor con intentos de examen registrados." };
      }

      // Los intentos del alumno son el registro del examen para el profesor
      // (respuestas, notas, alertas de SEB): no se borran con la cuenta
      const intentosPropios = await tx.examAttempt.count({ where: { userId } });
      if (intentosPropios > 0) {
        return { status: 409 as const, error: "No se puede eliminar una cuenta con exámenes rendidos: los intentos y las notas tienen que quedar registrados." };
      }

      if (examIds.length > 0) {
        await tx.examFile.deleteMany({ where: { examId: { in: examIds } } });
        await tx.examAttempt.deleteMany({ where: { examId: { in: examIds } } });
        await tx.examHistory.deleteMany({ where: { examId: { in: examIds } } });

        const examWindows = await tx.examWindow.findMany({
          where: { examId: { in: examIds } },
          select: { id: true },
        });
        const windowIds = examWindows.map(window => window.id);

        if (windowIds.length > 0) {
          await tx.inscription.deleteMany({ where: { examWindowId: { in: windowIds } } });
          await tx.examWindow.deleteMany({ where: { id: { in: windowIds } } });
        }

        await tx.pregunta.deleteMany({
          where: { parte: { examId: { in: examIds } } },
        });
        await tx.examPart.deleteMany({ where: { examId: { in: examIds } } });
        await tx.exam.deleteMany({ where: { id: { in: examIds } } });
      }

      await tx.examFile.deleteMany({ where: { userId } });
      await tx.examAttempt.deleteMany({ where: { userId } });
      await tx.examHistory.deleteMany({ where: { userId } });
      await tx.inscription.deleteMany({ where: { userId } });
      await tx.questionBank.deleteMany({ where: { profesorId: userId } });
      await tx.user.delete({ where: { id: userId } });

      return { status: 200 as const, nombre: user.nombre };
    });

    if (outcome.status === 404) {
      return res.status(404).json({ error: "Usuario no encontrado." });
    }
    if (outcome.status === 409) {
      return res.status(409).json({ error: outcome.error });
    }

    res.json({
      message: `Usuario ${outcome.nombre} y todos sus datos relacionados han sido eliminados completamente.`,
    });
  } catch (error) {
    console.error("Error en el proceso de eliminación:", error);
    res.status(500).json({ error: "Error en el proceso de eliminación del usuario." });
  }
});


  return router;
};



export default UserRoute;
