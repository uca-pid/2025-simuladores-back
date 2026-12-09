import rateLimit, { ipKeyGenerator } from "express-rate-limit";

const mensajeLogin = { error: "Demasiados intentos de inicio de sesión. Intentá de nuevo en unos minutos." };

// Limita intentos de login por IP y email para mitigar fuerza bruta. Se cuenta
// por email para que un aula o laboratorio detrás de la misma IP no comparta
// los 10 intentos, y además hay un tope más alto por IP para que no se puedan
// probar muchos emails desde el mismo lugar.
const loginPorIp = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutos
  limit: 100,
  standardHeaders: true,
  legacyHeaders: false,
  message: mensajeLogin,
});

const loginPorEmail = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutos
  limit: 10,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => {
    const email = typeof req.body?.email === "string" ? req.body.email.trim().toLowerCase() : "";
    return `${ipKeyGenerator(req.ip ?? "")}:${email}`;
  },
  message: mensajeLogin,
});

export const loginRateLimit = [loginPorIp, loginPorEmail];

// Limita registros por IP para evitar creación masiva de cuentas.
export const signupRateLimit = rateLimit({
  windowMs: 60 * 60 * 1000, // 1 hora
  limit: 10,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "Demasiados intentos de registro. Intentá de nuevo más tarde." },
});

// Limita pedidos de recuperación de contraseña por IP.
export const forgotPasswordRateLimit = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutos
  limit: 5,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "Demasiadas solicitudes. Intentá de nuevo en unos minutos." },
});
