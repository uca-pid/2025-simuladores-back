import { execFile } from "child_process";
import CodeExecutionService, { conTurnoDeEjecucion } from "../src/services/codeExecution.service.ts";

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
});

describe("cola de ejecuciones (#97)", () => {
  const original = process.env.MAX_EJECUCIONES_SIMULTANEAS;

  afterEach(() => {
    if (original === undefined) delete process.env.MAX_EJECUCIONES_SIMULTANEAS;
    else process.env.MAX_EJECUCIONES_SIMULTANEAS = original;
  });

  it("no corre más ejecuciones a la vez que el máximo configurado y las demás esperan su turno", async () => {
    process.env.MAX_EJECUCIONES_SIMULTANEAS = "2";
    let enCurso = 0;
    let maximo = 0;
    const terminar = [];
    const ejecucion = () => new Promise((resolve) => {
      enCurso++;
      maximo = Math.max(maximo, enCurso);
      terminar.push(() => { enCurso--; resolve(); });
    });
    const esperarTurnos = () => new Promise((resolve) => setImmediate(resolve));

    const todas = Promise.all(Array.from({ length: 5 }, () => conTurnoDeEjecucion(ejecucion)));
    await esperarTurnos();
    expect(enCurso).toBe(2);

    while (terminar.length) {
      terminar.shift()();
      await esperarTurnos();
    }
    await todas;

    expect(maximo).toBe(2);
    expect(enCurso).toBe(0);
  });

  it("libera el turno aunque la ejecución falle", async () => {
    process.env.MAX_EJECUCIONES_SIMULTANEAS = "1";

    await expect(conTurnoDeEjecucion(() => Promise.reject(new Error("falló")))).rejects.toThrow("falló");
    await expect(conTurnoDeEjecucion(() => Promise.resolve("ok"))).resolves.toBe("ok");
  });
});
