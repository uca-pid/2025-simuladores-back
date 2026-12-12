// test/loginRateLimit.test.js
//
// Ticket #95: el límite de login no tiene que ser compartido por todos los que
// salen por la misma IP (un laboratorio, el balanceador).

import request from "supertest";
import express from "express";
import http from "http";
import { loginRateLimit } from "../src/middleware/rateLimit.ts";

// src/index.ts sin base de datos: waitForDatabase queda esperando y no se
// cargan las rutas ni se abre el puerto
jest.mock("@prisma/client", () => ({
  PrismaClient: jest.fn(() => ({
    $extends: () => ({ $queryRaw: () => new Promise(() => {}), $disconnect: jest.fn() }),
  })),
}));
jest.mock("@prisma/adapter-pg", () => ({ PrismaPg: jest.fn() }));
jest.mock("pg", () => ({ Pool: jest.fn() }));
jest.mock("../src/routes", () => jest.fn());
jest.mock("../src/services/codeExecution.service.ts", () => ({ verificarEjecucionCodigo: jest.fn() }));
jest.mock("../src/middleware/auth.ts", () => ({ usarBaseParaSesiones: jest.fn() }));

const cargarAppPrincipal = (trustProxy) => {
  const anterior = process.env.TRUST_PROXY;
  process.env.TRUST_PROXY = trustProxy;
  const createServer = jest.spyOn(http, "createServer");
  try {
    jest.isolateModules(() => {
      require("../src/index.ts");
    });
    return createServer.mock.calls[0][0];
  } finally {
    createServer.mockRestore();
    if (anterior === undefined) delete process.env.TRUST_PROXY;
    else process.env.TRUST_PROXY = anterior;
  }
};

const crearApp = () => {
  const app = express();
  app.use(express.json());
  app.post("/login", loginRateLimit, (req, res) => res.status(401).json({ error: "Credenciales inválidas" }));
  return app;
};

const login = (app, email) => request(app).post("/login").send({ email, password: "mal" });

describe("loginRateLimit", () => {
  it("bloquea el email después de 10 intentos sin bloquear a otro de la misma IP", async () => {
    const app = crearApp();

    for (let i = 0; i < 10; i++) {
      expect((await login(app, "alumno1@uca.edu.ar")).statusCode).toBe(401);
    }

    expect((await login(app, "Alumno1@uca.edu.ar ")).statusCode).toBe(429);
    expect((await login(app, "alumno2@uca.edu.ar")).statusCode).toBe(401);
  });

  it("con TRUST_PROXY cuenta por la IP del alumno que agrega el proxy y no por la que manda el cliente (#95)", async () => {
    const app = cargarAppPrincipal("1");
    app.post("/login", loginRateLimit, (req, res) => res.status(401).json({ error: "Credenciales inválidas" }));
    const loginDesde = (forwardedFor) => request(app)
      .post("/login")
      .set("X-Forwarded-For", forwardedFor)
      .send({ email: "alumno3@uca.edu.ar", password: "mal" });

    expect(app.get("trust proxy")).toBe(1);

    // El primer valor lo puede inventar el cliente; el último lo agrega el proxy
    for (let i = 0; i < 10; i++) {
      expect((await loginDesde(`10.0.0.${i}, 203.0.113.1`)).statusCode).toBe(401);
    }

    expect((await loginDesde("10.0.0.50, 203.0.113.1")).statusCode).toBe(429);
    expect((await loginDesde("203.0.113.2")).statusCode).toBe(401);
  });
});
