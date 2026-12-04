// test/ejecucionProduccion.test.js
//
// Ticket #44: en modo EJECUCION_CODIGO=local el código del alumno corre en el
// host, con acceso a los secretos del servidor. En producción la ejecución
// tiene que quedar deshabilitada (503) salvo que se use podman o docker.
// Este archivo usa el servicio y las rutas reales (no los mockea).

process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret-para-jwt-tests';
process.env.JWT_EXPIRES_IN = process.env.JWT_EXPIRES_IN || '2h';

const request = require('supertest');
const express = require('express');

const CodeExecutionService = require('../src/services/codeExecution.service.ts').default;
const {
  ejecucionDisponible,
  EjecucionNoDisponibleError,
} = require('../src/services/codeExecution.service.ts');
const CodeExecutionRoute = require('../src/routes/codeExecution.route.ts').default;

const ENTORNO_ORIGINAL = { ...process.env };

function configurar({ nodeEnv, render, modo, permitirEnHost = 'si' }) {
  if (nodeEnv === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = nodeEnv;
  if (render === undefined) delete process.env.RENDER; else process.env.RENDER = render;
  if (modo === undefined) delete process.env.EJECUCION_CODIGO; else process.env.EJECUCION_CODIGO = modo;
  if (permitirEnHost === null) delete process.env.PERMITIR_EJECUCION_EN_HOST;
  else process.env.PERMITIR_EJECUCION_EN_HOST = permitirEnHost;
}

afterEach(() => {
  process.env = { ...ENTORNO_ORIGINAL };
});

describe('ejecucionDisponible (ticket #44)', () => {
  it('en desarrollo el modo local sigue disponible', () => {
    configurar({ nodeEnv: 'development', modo: undefined });
    expect(ejecucionDisponible()).toBe(true);
  });

  it('con NODE_ENV=production y modo local queda deshabilitada', () => {
    configurar({ nodeEnv: 'production', modo: 'local' });
    expect(ejecucionDisponible()).toBe(false);
  });

  it('en Render (variable RENDER) queda deshabilitada aunque falte NODE_ENV', () => {
    configurar({ nodeEnv: undefined, render: 'true', modo: undefined });
    expect(ejecucionDisponible()).toBe(false);
  });

  it('variantes de NODE_ENV de producción también la deshabilitan', () => {
    for (const nodeEnv of ['prod', 'Production', ' production ']) {
      configurar({ nodeEnv, modo: 'local' });
      expect(ejecucionDisponible()).toBe(false);
    }
  });

  it('sin PERMITIR_EJECUCION_EN_HOST=si el modo local queda deshabilitado (ticket #92)', () => {
    configurar({ nodeEnv: undefined, modo: undefined, permitirEnHost: null });
    expect(ejecucionDisponible()).toBe(false);
    configurar({ nodeEnv: undefined, render: '', modo: 'local', permitirEnHost: 'no' });
    expect(ejecucionDisponible()).toBe(false);
  });

  it('en producción con contenedores está disponible', () => {
    configurar({ nodeEnv: 'production', modo: 'podman' });
    expect(ejecucionDisponible()).toBe(true);
    configurar({ nodeEnv: 'production', modo: 'docker' });
    expect(ejecucionDisponible()).toBe(true);
  });
});

describe('CodeExecutionService en producción con modo local', () => {
  it('executeCode rechaza la ejecución en vez de devolver un resultado con error', async () => {
    configurar({ nodeEnv: 'production', modo: 'local' });
    const servicio = new CodeExecutionService();
    await expect(servicio.executeCode('print(1)', 'python')).rejects.toBeInstanceOf(EjecucionNoDisponibleError);
  });

  it('runTests también se rechaza (no se cuentan como tests fallados)', async () => {
    configurar({ nodeEnv: 'production', modo: 'local' });
    const servicio = new CodeExecutionService();
    await expect(
      servicio.runTests('print(1)', 'python', [{ description: 't', input: '', expectedOutput: '1' }])
    ).rejects.toBeInstanceOf(EjecucionNoDisponibleError);
  });
});

describe('Rutas de /code-execution en producción con modo local', () => {
  const app = express();
  app.use(express.json());
  app.use('/code-execution', CodeExecutionRoute({}));

  it.each(['/run', '/execute'])('POST %s responde 503', async (ruta) => {
    configurar({ nodeEnv: 'production', modo: 'local' });
    const res = await request(app).post(`/code-execution${ruta}`).send({ code: 'print(1)', language: 'python' });
    expect(res.statusCode).toBe(503);
    expect(res.body.code).toBe('EJECUCION_NO_DISPONIBLE');
  });
});
