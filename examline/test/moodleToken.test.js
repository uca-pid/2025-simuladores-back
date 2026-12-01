import {
  decryptMoodleToken,
  encryptMoodleToken,
  isEncryptedMoodleToken,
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
    const [iv, tag, ciphertext] = encrypted.slice("moodle:v1:".length).split(".");
    const tamperedTag = `${tag[0] === "A" ? "B" : "A"}${tag.slice(1)}`;
    const modified = `moodle:v1:${iv}.${tamperedTag}.${ciphertext}`;

    expect(() => decryptMoodleToken(modified)).toThrow();
  });
});
