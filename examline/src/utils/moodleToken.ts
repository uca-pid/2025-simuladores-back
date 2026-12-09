import crypto from "node:crypto";

// v1: cifrados con MOODLE_TOKEN_ENCRYPTION_KEY o, si faltaba, con JWT_SECRET.
// v2: siempre con MOODLE_TOKEN_ENCRYPTION_KEY, así rotar el JWT no los rompe (#98).
const PREFIX_V1 = "moodle:v1:";
const PREFIX = "moodle:v2:";

const claveDesde = (secret: string) => crypto.createHash("sha256").update(secret, "utf8").digest();

function getEncryptionKey(): Buffer {
  const secret = process.env.MOODLE_TOKEN_ENCRYPTION_KEY;
  if (!secret) {
    throw new Error("MOODLE_TOKEN_ENCRYPTION_KEY debe estar configurado para usar la sincronización con Moodle");
  }
  return claveDesde(secret);
}

function getLegacyKey(): Buffer {
  const secret = process.env.MOODLE_TOKEN_ENCRYPTION_KEY || process.env.JWT_SECRET;
  if (!secret) {
    throw new Error("MOODLE_TOKEN_ENCRYPTION_KEY debe estar configurado para usar la sincronización con Moodle");
  }
  return claveDesde(secret);
}

export function isEncryptedMoodleToken(value: string | null | undefined): value is string {
  return typeof value === "string" && (value.startsWith(PREFIX) || value.startsWith(PREFIX_V1));
}

/** True si el token guardado no está en el formato actual y conviene volver a cifrarlo. */
export function needsMoodleTokenReencrypt(value: string | null | undefined): boolean {
  return typeof value === "string" && value !== "" && !value.startsWith(PREFIX);
}

export function encryptMoodleToken(value: string): string {
  if (typeof value !== "string" || !value) {
    throw new Error("El token de Moodle no puede estar vacío");
  }

  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", getEncryptionKey(), iv);
  const ciphertext = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return `${PREFIX}${iv.toString("base64url")}.${authTag.toString("base64url")}.${ciphertext.toString("base64url")}`;
}

export function decryptMoodleToken(value: string | null | undefined): string | null {
  if (!value) return null;
  if (!isEncryptedMoodleToken(value)) return value;

  const esV1 = value.startsWith(PREFIX_V1);
  const parts = value.slice(esV1 ? PREFIX_V1.length : PREFIX.length).split(".");
  if (parts.length !== 3) {
    throw new Error("El token de Moodle cifrado tiene un formato inválido");
  }

  const [encodedIv, encodedTag, encodedCiphertext] = parts;
  const iv = Buffer.from(encodedIv, "base64url");
  const authTag = Buffer.from(encodedTag, "base64url");
  const ciphertext = Buffer.from(encodedCiphertext, "base64url");
  if (iv.length !== 12 || authTag.length !== 16 || ciphertext.length === 0) {
    throw new Error("El token de Moodle cifrado tiene un formato inválido");
  }

  const decipher = crypto.createDecipheriv("aes-256-gcm", esV1 ? getLegacyKey() : getEncryptionKey(), iv);
  decipher.setAuthTag(authTag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
}
