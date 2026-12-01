import bcrypt from "bcryptjs";
import { createHash } from "crypto";

/**
 * Contraseñas: hash sólo en el back (hallazgo bajo del review, ver
 * resoluciones-tickets.md).
 *
 * Antes el front mandaba SHA256(password + email) y el back guardaba
 * bcrypt(ese hash). Ese SHA-256 pasaba a ser la contraseña real: quien lo
 * interceptara entraba igual, no agregaba nada sobre HTTPS, y ataba la cuenta
 * al email (cambiar el email sin rehashear la dejaba inaccesible). Ahora el
 * front manda la contraseña tal cual (por HTTPS) y se guarda bcrypt(password).
 *
 * Migración sin cambio de esquema: las cuentas viejas siguen teniendo
 * bcrypt(SHA256(password + email)). Al iniciar sesión se prueba primero el
 * formato nuevo y, si no coincide, el viejo (calculando el SHA-256 acá, en el
 * back). Si coincide el viejo, se re-hashea al formato nuevo.
 */

const COSTO_BCRYPT = 10;
// bcrypt sólo usa los primeros 72 bytes: una contraseña más larga se truncaría en silencio
const MAX_BYTES_PASSWORD = 72;
const ESPECIALES = /[!@#$%^&*(),.?":{}|<>]/;

/** Hash de contraseñas viejas: el mismo que calculaba el front (utils/password.js). */
function hashLegacyDelCliente(password: string, email: string): string {
  return createHash("sha256").update(password + email.toLowerCase()).digest("hex");
}

export function hashearPassword(password: string): Promise<string> {
  return bcrypt.hash(password, COSTO_BCRYPT);
}

/**
 * Verifica una contraseña contra el hash guardado, aceptando también el
 * formato viejo. `necesitaRehash` indica que la cuenta todavía tenía el
 * formato viejo y hay que guardar hashearPassword(password).
 */
export async function verificarPassword(
  password: string,
  email: string,
  hashGuardado: string
): Promise<{ ok: boolean; necesitaRehash: boolean }> {
  if (typeof password !== "string" || password.length === 0) {
    return { ok: false, necesitaRehash: false };
  }
  if (await bcrypt.compare(password, hashGuardado)) {
    return { ok: true, necesitaRehash: false };
  }
  if (await bcrypt.compare(hashLegacyDelCliente(password, email), hashGuardado)) {
    return { ok: true, necesitaRehash: true };
  }
  return { ok: false, necesitaRehash: false };
}

/**
 * Mismas reglas que valida el front (utils/password.js > validatePasswordStrength),
 * ahora también en el back: antes no se podía, porque llegaba un hash.
 * Devuelve un mensaje de error, o null si la contraseña es válida.
 */
export function validarFortalezaPassword(password: unknown): string | null {
  if (typeof password !== "string" || password.length === 0) return "Debe ingresar una contraseña.";
  if (password.length < 8) return "La contraseña debe tener al menos 8 caracteres";
  if (Buffer.byteLength(password, "utf8") > MAX_BYTES_PASSWORD) {
    return `La contraseña no puede superar los ${MAX_BYTES_PASSWORD} bytes`;
  }
  if (!/[A-Z]/.test(password)) return "La contraseña debe contener al menos una letra mayúscula";
  if (!/[a-z]/.test(password)) return "La contraseña debe contener al menos una letra minúscula";
  if (!/\d/.test(password)) return "La contraseña debe contener al menos un número";
  if (!ESPECIALES.test(password)) return "La contraseña debe contener al menos un carácter especial";
  return null;
}
