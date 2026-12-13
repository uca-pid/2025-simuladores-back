import { EventEmitter } from "node:events";
import * as https from "node:https";
import MoodleService, { buildMoodleEndpoint, isPublicIpAddress } from "../src/services/moodle.service.ts";

jest.mock("node:https", () => ({
  ...jest.requireActual("node:https"),
  request: jest.fn(),
}));

describe("Moodle URL validation", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("builds the fixed endpoint under a Moodle base path", () => {
    const endpoint = buildMoodleEndpoint("https://moodle.example.org/virtual/moodle/");

    expect(endpoint.toString()).toBe(
      "https://moodle.example.org/virtual/moodle/webservice/rest/server.php"
    );
  });

  it.each([
    "https://moodle.example.org/?",
    "https://moodle.example.org/#",
    "https://moodle.example.org/admin?x=1",
    "http://moodle.example.org",
    "ftp://moodle.example.org",
    "https://user:password@moodle.example.org",
  ])("rejects unsafe or ambiguous base URLs: %s", (moodleUrl) => {
    expect(() => buildMoodleEndpoint(moodleUrl)).toThrow(
      "No se pudo completar la solicitud a Moodle"
    );
  });

  it.each([
    ["127.0.0.1", false],
    ["10.0.0.10", false],
    ["169.254.169.254", false],
    ["192.168.1.1", false],
    ["8.8.8.8", true],
    ["::1", false],
    ["::ffff:127.0.0.1", false],
    ["::ffff:169.254.169.254", false],
    ["fc00::1", false],
    ["fe80::1", false],
    ["2001:4860:4860::8888", true],
    ["2001:db8::1", false],
  ])("classifies destination address %s", (address, expected) => {
    expect(isPublicIpAddress(address)).toBe(expected);
  });

  it("normalizes alternate IPv4 notation before destination checks", async () => {
    expect(buildMoodleEndpoint("https://2130706433").hostname).toBe("127.0.0.1");

    const service = new MoodleService();
    const consoleError = jest.spyOn(console, "error").mockImplementation(() => {});
    await expect(
      service.verifyMoodleConnection({
        moodleUrl: "https://2130706433",
        wsToken: "test-token",
      })
    ).resolves.toMatchObject({
      success: false,
      error: expect.stringContaining("No se pudo completar la solicitud a Moodle"),
    });
    consoleError.mockRestore();
  });

  it("rejects link-local metadata destinations with a generic client error", async () => {
    const service = new MoodleService();
    const consoleError = jest.spyOn(console, "error").mockImplementation(() => {});

    await expect(
      service.verifyMoodleConnection({
        moodleUrl: "https://169.254.169.254",
        wsToken: "test-token",
      })
    ).resolves.toEqual({
      success: false,
      error: "Error conectando con Moodle: No se pudo completar la solicitud a Moodle",
    });

    consoleError.mockRestore();
  });

  it("does not follow a Moodle redirect to another destination", async () => {
    const service = new MoodleService();
    const consoleError = jest.spyOn(console, "error").mockImplementation(() => {});
    const request = new EventEmitter();
    request.end = jest.fn(() => {
      const response = new EventEmitter();
      response.statusCode = 302;
      response.headers = { location: "http://169.254.169.254/latest/meta-data/" };
      process.nextTick(() => response.emit("end"));
      responseCallback(response);
    });
    request.destroy = jest.fn(error => request.emit("error", error));
    let responseCallback;
    const requestSpy = jest.spyOn(https, "request").mockImplementation((_url, _options, callback) => {
      responseCallback = callback;
      return request;
    });

    await expect(
      service.verifyMoodleConnection({
        moodleUrl: "https://8.8.8.8",
        wsToken: "test-token",
      })
    ).resolves.toMatchObject({
      success: false,
      error: expect.stringContaining("No se pudo completar la solicitud a Moodle"),
    });

    expect(requestSpy).toHaveBeenCalledTimes(1);
    consoleError.mockRestore();
  });

  it("sends wstoken in the POST body and not in the URL (#66)", async () => {
    const service = new MoodleService();
    const request = new EventEmitter();
    let sentBody;
    let responseCallback;
    request.end = jest.fn((body) => {
      sentBody = body;
      const response = new EventEmitter();
      response.statusCode = 200;
      response.headers = {};
      process.nextTick(() => {
        response.emit("data", Buffer.from(JSON.stringify({ sitename: "Moodle" })));
        response.emit("end");
      });
      responseCallback(response);
    });
    request.destroy = jest.fn(error => request.emit("error", error));
    const requestSpy = jest.spyOn(https, "request").mockImplementation((_url, _options, callback) => {
      responseCallback = callback;
      return request;
    });

    await expect(
      service.verifyMoodleConnection({
        moodleUrl: "https://8.8.8.8",
        wsToken: "test-token",
      })
    ).resolves.toMatchObject({ success: true });

    const [url, options] = requestSpy.mock.calls[0];
    expect(options.method).toBe("POST");
    expect(String(url)).not.toContain("test-token");
    expect(new URL(String(url)).searchParams.has("wstoken")).toBe(false);
    expect(new URLSearchParams(sentBody).get("wstoken")).toBe("test-token");
  });

  it("times out Moodle requests and returns a generic error", async () => {
    jest.useFakeTimers();
    const service = new MoodleService();
    const consoleError = jest.spyOn(console, "error").mockImplementation(() => {});
    const request = new EventEmitter();
    request.end = jest.fn();
    request.destroy = jest.fn(error => request.emit("error", error));
    const requestSpy = jest.spyOn(https, "request").mockReturnValue(request);

    const result = service.verifyMoodleConnection({
      moodleUrl: "https://8.8.8.8",
      wsToken: "test-token",
    });
    await jest.advanceTimersByTimeAsync(10_000);

    await expect(result).resolves.toMatchObject({
      success: false,
      error: expect.stringContaining("No se pudo completar la solicitud a Moodle"),
    });
    expect(requestSpy).toHaveBeenCalledTimes(1);
    expect(request.destroy).toHaveBeenCalledWith(expect.objectContaining({ message: "Moodle request timed out" }));
    jest.useRealTimers();
    consoleError.mockRestore();
  });
});
