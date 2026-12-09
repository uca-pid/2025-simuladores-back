// test/loginRateLimit.test.js
//
// Ticket #95: el límite de login no tiene que ser compartido por todos los que
// salen por la misma IP (un laboratorio, el balanceador).

import request from "supertest";
import express from "express";
import { loginRateLimit } from "../src/middleware/rateLimit.ts";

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
});
