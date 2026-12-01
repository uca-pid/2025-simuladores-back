import { execFile } from "child_process";
import CodeExecutionService from "../src/services/codeExecution.service.ts";

jest.mock("child_process", () => ({
  exec: jest.fn(),
  execFile: jest.fn(),
  spawn: jest.fn(),
}));

describe("CodeExecutionService", () => {
  const service = new CodeExecutionService();
  const originalExecutionMode = process.env.EJECUCION_CODIGO;

  afterEach(() => {
    if (originalExecutionMode === undefined) {
      delete process.env.EJECUCION_CODIGO;
    } else {
      process.env.EJECUCION_CODIGO = originalExecutionMode;
    }
    jest.clearAllMocks();
  });

  it("reports the actual container timeout budget", async () => {
    process.env.EJECUCION_CODIGO = "docker";
    service.ejecutarProceso = jest.fn().mockResolvedValue({
      stdout: "",
      stderr: "",
      exitCode: 124,
      isTimeout: true,
      salidaExcedida: false,
      spawnError: null,
    });

    const result = await service.executeCode("console.log('ok')", "javascript", { timeout: 1000 });

    expect(result.error).toContain("máximo 4000ms");
    expect(service.ejecutarProceso).toHaveBeenCalledWith(
      "docker",
      expect.any(Array),
      expect.objectContaining({ timeout: 4000 })
    );
  });

  it("rejects a dataset that would overwrite the source file", async () => {
    process.env.EJECUCION_CODIGO = "local";

    const result = await service.executeCode("print('ok')", "python", {
      datasets: [{ name: "CODE.PY", content: "not source code" }],
    });

    expect(result.error).toMatch(/nombre de dataset.*reservado/i);
    expect(service.ejecutarProceso).not.toHaveBeenCalled();
  });

  it("validates Python through compile without writing bytecode", async () => {
    execFile.mockImplementation((command, args, options, callback) => {
      callback(null, { stdout: "", stderr: "" });
    });

    const result = await service.validateSyntax("print('ok')", "python");

    expect(result).toEqual({ valid: true, errors: [] });
    expect(execFile).toHaveBeenCalledWith(
      "python",
      ["-c", expect.stringContaining("compile("), expect.any(String)],
      expect.objectContaining({ timeout: 5000, windowsHide: true }),
      expect.any(Function)
    );
    expect(execFile.mock.calls[0][1][1]).not.toContain("py_compile");
  });
});
