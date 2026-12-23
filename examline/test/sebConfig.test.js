import crypto from "crypto";
import { createRequire } from "module";
import {
  buildSEBXml,
  configKeyFromSEBXml,
  getExamWindowSEBSettings,
  isValidSEBRequest,
  isValidSEBRequestHash,
  SEB_ALERTAS,
  sebRequestAlertas,
  sebRequestHash,
  sebSettingsDesde,
} from "../src/services/sebConfig.service.ts";

const parsePlist = createRequire(`${process.cwd()}/package.json`)("plist").parse;

const plist = (originatorVersion, settingValue) => `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
  <key>originatorVersion</key><string>${originatorVersion}</string>
  <key>sendBrowserExamKey</key><true/>
  <key>startURL</key><string>https://examline.test/start?code=abc&amp;mode=exam</string>
  <key>unsafeMode</key><false/>
  <key>additionalResources</key><array/>
  <key>browserViewMode</key><integer>${settingValue}</integer>
</dict></plist>`;

describe("SEB Config Key", () => {
  it("calculates a stable key from the plist settings", () => {
    const xml = plist("first-version", 1);
    const settingsJSON = '{"additionalResources":[],"browserViewMode":1,"sendBrowserExamKey":true,"startURL":"https://examline.test/start?code=abc&mode=exam","unsafeMode":false}';
    const expected = crypto.createHash("sha256").update(settingsJSON).digest("hex");

    expect(configKeyFromSEBXml(xml)).toBe(expected);
    expect(configKeyFromSEBXml(plist("another-version", 1))).toBe(expected);
  });

  it("uses SEB's invariant ordering for keys that differ only by case", () => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
  <key>URLFilterEnable</key><true/>
  <key>urlFilterEnable</key><false/>
</dict></plist>`;
    const expectedJSON = '{"urlFilterEnable":false,"URLFilterEnable":true}';
    const expected = crypto.createHash("sha256").update(expectedJSON).digest("hex");

    expect(configKeyFromSEBXml(xml)).toBe(expected);
  });

  it("validates the Config Key hash against the complete request URL", () => {
    const configKey = "a".repeat(64);
    const requestUrl = "https://examline.test/api/exam-attempts/start?windowId=9";
    const requestHash = sebRequestHash(requestUrl, configKey);

    expect(isValidSEBRequestHash(requestUrl, configKey, requestHash)).toBe(true);
    expect(isValidSEBRequestHash(`${requestUrl}&other=1`, configKey, requestHash)).toBe(false);
    expect(isValidSEBRequestHash(requestUrl, "", requestHash)).toBe(false);
  });

  describe("isValidSEBRequest", () => {
    const configKey = "b".repeat(64);
    const pageUrl = "http://localhost:3000/seb/12/abc?sebExchange=1";
    const fakeReq = (headers) => ({
      protocol: "http",
      originalUrl: "/exam-attempts/start",
      get: (name) => (name.toLowerCase() === "host" ? "localhost:4000" : headers[name]),
    });

    it("accepts the hash that SEB adds to the request headers", () => {
      const hash = sebRequestHash("http://localhost:4000/exam-attempts/start", configKey);

      expect(isValidSEBRequest(fakeReq({ "X-SafeExamBrowser-ConfigKeyHash": hash }), configKey)).toBe(true);
    });

    it("accepts the hash from the SEB JS API calculated with the page URL", () => {
      const hash = sebRequestHash(pageUrl, configKey);
      const req = fakeReq({ "X-SEB-Config-Key-Hash": hash, "X-SEB-Page-Url": pageUrl });

      expect(isValidSEBRequest(req, configKey)).toBe(true);
    });

    it("rejects a JS API hash for another page or from a page outside the front", () => {
      const hash = sebRequestHash(pageUrl, configKey);
      const otherPage = fakeReq({ "X-SEB-Config-Key-Hash": hash, "X-SEB-Page-Url": `${pageUrl}&x=1` });
      const foreignUrl = "https://evil.example.org/seb";
      const foreignPage = fakeReq({
        "X-SEB-Config-Key-Hash": sebRequestHash(foreignUrl, configKey),
        "X-SEB-Page-Url": foreignUrl,
      });

      expect(isValidSEBRequest(otherPage, configKey)).toBe(false);
      expect(isValidSEBRequest(foreignPage, configKey)).toBe(false);
      expect(isValidSEBRequest(fakeReq({ "X-SEB-Page-Url": "no es una url" }), configKey)).toBe(false);
      expect(isValidSEBRequest(fakeReq({}), configKey)).toBe(false);
    });
  });

  describe("sebRequestAlertas (#83)", () => {
    const sebWindows = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36 SEB/3.10.0 (x64)";
    const sebMac = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.3 Safari/605.1.15 SEB/3.7.2";
    const chrome = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36";
    const fakeReq = (headers) => ({ get: (name) => headers[name] });

    it("does not flag SEB for Windows sending both headers", () => {
      const req = fakeReq({ "User-Agent": sebWindows, "X-SafeExamBrowser-RequestHash": "c".repeat(64) });

      expect(sebRequestAlertas(req, "header")).toEqual([]);
    });

    it("does not flag SEB for macOS, which only has the JS API", () => {
      expect(sebRequestAlertas(fakeReq({ "User-Agent": sebMac }), "apiJs")).toEqual([]);
    });

    it("flags a browser that does not identify itself as SEB", () => {
      expect(sebRequestAlertas(fakeReq({ "User-Agent": chrome }), "apiJs")).toContain(SEB_ALERTAS.sinUserAgentSEB);
      expect(sebRequestAlertas(fakeReq({}), "apiJs")).toContain(SEB_ALERTAS.sinUserAgentSEB);
    });

    it("flags the JS API path from Windows, where SEB sends the header", () => {
      expect(sebRequestAlertas(fakeReq({ "User-Agent": sebWindows }), "apiJs")).toEqual([SEB_ALERTAS.apiJsDesdeWindows]);
    });

    it("flags the Config Key header without the Browser Exam Key header", () => {
      expect(sebRequestAlertas(fakeReq({ "User-Agent": sebWindows }), "header")).toEqual([SEB_ALERTAS.sinBrowserExamKey]);
    });
  });

  it("uses an app-owned quit URL and generates non-default passwords", () => {
    const settings = sebSettingsDesde({});

    expect(settings.quitUrl).toBe(
      process.env.SEB_QUIT_URL || process.env.FRONTEND_URL || "http://localhost:3000/"
    );
    expect(settings.quitPassword).not.toBe("12345");
    expect(settings.settingsPassword).not.toBe("12345");
    expect(settings.quitPassword).not.toBe(settings.settingsPassword);
    expect(settings.quitPassword.length).toBeGreaterThanOrEqual(32);
  });

  it("deja la quitURL con la barra final que agrega el navegador (#74)", () => {
    expect(sebSettingsDesde({ sebQuitUrl: "https://examline.test" }).quitUrl).toBe("https://examline.test/");
  });

  it("calculates a key for the com plete generated SEB configuration", () => {
    const xml = buildSEBXml(
      {
        examId: 1,
        windowId: 2,
        token: "one-time-code",
        frontUrl: "https://examline.test/exam?windowId=2",
        backendUrl: "https://api.examline.test",
      },
      sebSettingsDesde({})
    );

    expect(configKeyFromSEBXml(xml)).toMatch(/^[a-f0-9]{64}$/);
  });

  it("does not repeat keys that only differ by case, since SEB for macOS orders them differently (#84)", () => {
    const xml = buildSEBXml(
      {
        examId: 1,
        windowId: 2,
        token: "one-time-code",
        frontUrl: "https://examline.test/exam?windowId=2",
        backendUrl: "https://api.examline.test",
      },
      sebSettingsDesde({})
    );
    const keys = Object.keys(parsePlist(xml)).map((key) => key.toLowerCase());

    expect(new Set(keys).size).toBe(keys.length);
  });

  it("escapes untrusted URLs so they cannot inject plist keys", () => {
    const injection = '</string><key>kioskMode</key><integer>0</integer>&"\'<string>';
    const xml = buildSEBXml(
      {
        examId: 1,
        windowId: 2,
        token: "one-time-code",
        frontUrl: injection,
        backendUrl: "https://api.examline.test",
      },
      sebSettingsDesde({ quitUrl: injection })
    );

    expect(xml).toContain("&lt;/string&gt;&lt;key&gt;kioskMode&lt;/key&gt;");
    expect(xml.match(/<key>kioskMode<\/key>/g)).toHaveLength(1);
    expect(xml).toContain("&amp;&quot;&apos;&lt;string&gt;");
    expect(configKeyFromSEBXml(xml)).toMatch(/^[a-f0-9]{64}$/);
  });
});

describe("getExamWindowSEBSettings", () => {
  const prismaCon = (hayArchivos, sebAllowUploads = false) => ({
    examWindow: {
      findUnique: jest.fn().mockResolvedValue({
        id: 2,
        examId: 1,
        sebQuitUrl: null,
        sebQuitPassword: "clave-de-salida-larga",
        sebSettingsPassword: null,
        exam: { id: 1, sebAllowUploads },
      }),
    },
    pregunta: { findFirst: jest.fn().mockResolvedValue(hayArchivos ? { id: 3 } : null) },
  });

  it("permite subir archivos si el examen tiene una pregunta de archivo adjunto, aunque la ventana no lo marque", async () => {
    const prisma = prismaCon(true);
    const settings = await getExamWindowSEBSettings(prisma, 2);

    expect(prisma.pregunta.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: { tipo: "file_upload", parte: { examId: 1 } },
    }));
    expect(settings.allowUploads).toBe(true);
    expect(buildSEBXml({ examId: 1, windowId: 2, token: "t", frontUrl: "https://examline.test", backendUrl: "https://api.examline.test" }, settings)).toMatch(/<key>allowUploads<\/key>\s*<true \/>/);
  });

  it("sin preguntas de archivo respeta lo que eligió el profesor", async () => {
    expect((await getExamWindowSEBSettings(prismaCon(false), 2)).allowUploads).toBe(false);
    expect((await getExamWindowSEBSettings(prismaCon(false, true), 2)).allowUploads).toBe(true);
  });
});
