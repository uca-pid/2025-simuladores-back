import cors from "cors";
import express from "express";
import http from "http";
import request from "supertest";
import { createCorsOptions, errorHandler } from "../src/middleware/httpSecurity.ts";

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

const cargarAppPrincipal = () => {
  const createServer = jest.spyOn(http, "createServer");
  jest.isolateModules(() => {
    require("../src/index.ts");
  });
  const app = createServer.mock.calls[0][0];
  createServer.mockRestore();
  return app;
};

describe("HTTP security middleware", () => {
  it("sends helmet security headers from the main app (#67)", async () => {
    const response = await request(cargarAppPrincipal()).get("/");

    expect(response.statusCode).toBe(200);
    expect(response.headers["x-content-type-options"]).toBe("nosniff");
    expect(response.headers["x-frame-options"]).toBe("SAMEORIGIN");
    expect(response.headers["content-security-policy"]).toBeDefined();
    expect(response.headers["x-powered-by"]).toBeUndefined();
  });

  it("allows only configured frontend origins in production", async () => {
    const app = express();
    app.use(cors(createCorsOptions({
      NODE_ENV: "production",
      FRONTEND_URL: "https://frontend.example.test/",
      FRONTEND_URLS: "https://admin.example.test, https://other.example.test/path",
    })));
    app.get("/", (_req, res) => res.sendStatus(200));

    const allowed = await request(app).get("/").set("Origin", "https://frontend.example.test");
    const denied = await request(app).get("/").set("Origin", "https://attacker.example.test");

    expect(allowed.headers["access-control-allow-origin"]).toBe("https://frontend.example.test");
    expect(denied.headers["access-control-allow-origin"]).toBeUndefined();
  });

  it("maps malformed JSON and oversized bodies to client error statuses", async () => {
    const app = express();
    app.use(express.json({ limit: "100kb" }));
    app.post("/", (_req, res) => res.sendStatus(200));
    app.use(errorHandler);

    const malformed = await request(app).post("/").set("Content-Type", "application/json").send("{");
    const oversized = await request(app).post("/").send({ value: "x".repeat(110 * 1024) });

    expect(malformed.statusCode).toBe(400);
    expect(malformed.body.errors[0].message).toBe("Invalid request");
    expect(oversized.statusCode).toBe(413);
    expect(oversized.body.errors[0].message).toBe("Request body too large");
  });
});
