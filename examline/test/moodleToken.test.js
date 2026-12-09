import crypto from "node:crypto";
import {
  decryptMoodleToken,
  encryptMoodleToken,
  isEncryptedMoodleToken,
  needsMoodleTokenReencrypt,
} from "../src/utils/moodleToken.ts";

describe("Moodle token encryption", () => {
  it("encrypts tokens at rest and decrypts them for Moodle requests", () => {
    const encrypted = encryptMoodleToken("secret-moodle-token");

    expect(encrypted).not.toContain("secret-moodle-token");
    expect(isEncryptedMoodleToken(encrypted)).toBe(true);
    expect(decryptMoodleToken(encrypted)).toBe("secret-moodle-token");
  });

  it("supports legacy plaintext during migration and encrypts user values literally", () => {
    const encrypted = encryptMoodleToken("legacy-token");

    expect(encryptMoodleToken(encrypted)).not.toBe(encrypted);
    expect(decryptMoodleToken("legacy-token")).toBe("legacy-token");
  });

  it("rejects ciphertext modified without the authentication tag", () => {
    const encrypted = encryptMoodleToken("secret-moodle-token");
    const [iv, tag, ciphertext] = encrypted.slice("moodle:v2:".length).split(".");
    const tamperedTag = `${tag[0] === "A" ? "B" : "A"}${tag.slice(1)}`;
    const modified = `moodle:v2:${iv}.${tamperedTag}.${ciphertext}`;

    expect(() => decryptMoodleToken(modified)).toThrow();
  });

  it("lee los tokens viejos cifrados con JWT_SECRET y exige la clave propia para cifrar", () => {
    const clave = process.env.MOODLE_TOKEN_ENCRYPTION_KEY;
    delete process.env.MOODLE_TOKEN_ENCRYPTION_KEY;
    try {
      // Así se guardaban antes cuando faltaba la clave propia
      const iv = crypto.randomBytes(12);
      const cipher = crypto.createCipheriv("aes-256-gcm", crypto.createHash("sha256").update(process.env.JWT_SECRET).digest(), iv);
      const cifrado = Buffer.concat([cipher.update("token-viejo", "utf8"), cipher.final()]);
      const viejo = `moodle:v1:${iv.toString("base64url")}.${cipher.getAuthTag().toString("base64url")}.${cifrado.toString("base64url")}`;

      expect(decryptMoodleToken(viejo)).toBe("token-viejo");
      expect(needsMoodleTokenReencrypt(viejo)).toBe(true);
      expect(() => encryptMoodleToken("token-nuevo")).toThrow(/MOODLE_TOKEN_ENCRYPTION_KEY/);
    } finally {
      process.env.MOODLE_TOKEN_ENCRYPTION_KEY = clave;
    }
  });
});
