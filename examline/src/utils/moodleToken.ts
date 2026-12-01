import crypto from "node:crypto";

const PREFIX = "moodle:v1:";

function getEncryptionKey(): Buffer {
  const secret = process.env.MOODLE_TOKEN_ENCRYPTION_KEY || process.env.JWT_SECRET;
  if (!secret) {
    throw new Error("MOODLE_TOKEN_ENCRYPTION_KEY o JWT_SECRET debe estar configurado");
  }
  return crypto.createHash("sha256").update(secret, "utf8").digest();
}

export function isEncryptedMoodleToken(value: string | null | undefined): value is string {
  return typeof value === "string" && value.startsWith(PREFIX);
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

  const parts = value.slice(PREFIX.length).split(".");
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

  const decipher = crypto.createDecipheriv("aes-256-gcm", getEncryptionKey(), iv);
  decipher.setAuthTag(authTag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
}
