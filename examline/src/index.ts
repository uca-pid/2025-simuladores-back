import 'dotenv/config'; // Load environment variables first

import dns from 'node:dns';
import { randomUUID } from 'node:crypto';

// Configurar zona horaria del servidor para Argentina
process.env.TZ = 'America/Argentina/Buenos_Aires';

import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import pg from 'pg';
import express, { NextFunction, Request, Response } from 'express';
import cors from 'cors';
import helmet from 'helmet';
import { createServer } from 'http';
import addRoutes from './routes'; // Asegúrate de que esta ruta sea correcta
import { verificarEjecucionCodigo } from './services/codeExecution.service.ts';
import { createCorsOptions, errorHandler } from './middleware/httpSecurity.ts';
import { usarBaseParaSesiones } from './middleware/auth.ts';
import { verificarSecretoMezcla } from './utils/seededShuffle.ts';

dns.setDefaultResultOrder('ipv4first');

// Sin SHUFFLE_SECRET la mezcla de opciones no se puede generar ni corregir
// (ticket #54): mejor no arrancar que fallar cuando un alumno abre un examen
try {
  verificarSecretoMezcla();
} catch (error: any) {
  console.error(`❌ ${error.message}`);
  process.exit(1);
}

// Reintenta automáticamente cualquier query que falle por P1001 ("Can't reach
// database server"): pasa cuando Neon (plan free) suspendió el compute por
// inactividad y la request golpea la conexión justo mientras se está
// "despertando" de nuevo, en cualquier momento durante el uso del server
// (no solo al arrancar).
const MAX_QUERY_RETRIES = 3;
const RETRY_DELAY_MS = 1500;
const pool = new pg.Pool({
  connectionString: process.env.DATABASE_URL,
  family: 4,
});
const adapter = new PrismaPg(pool);
const prisma = new PrismaClient({ adapter }).$extends({
  query: {
    async $allOperations({ model, operation, args, query }) {
      for (let intento = 1; intento <= MAX_QUERY_RETRIES; intento++) {
        try {
          return await query(args);
        } catch (error: any) {
          const isConnectionError = error?.code === 'P1001';
          if (!isConnectionError || intento === MAX_QUERY_RETRIES) throw error;
          console.warn(`⏳ Conexión a la base perdida, reintentando ${model}.${operation} (${intento}/${MAX_QUERY_RETRIES})...`);
          await new Promise((resolve) => setTimeout(resolve, RETRY_DELAY_MS));
        }
      }
    },
  },
}) as unknown as PrismaClient;
usarBaseParaSesiones(prisma);
const app = express();
const httpServer = createServer(app);

// Detrás de un proxy (Render, balanceador de AWS) la IP del alumno llega en
// X-Forwarded-For. TRUST_PROXY es la cantidad de proxies delante del backend;
// sin la variable no se confía en ninguno.
const trustProxy = Number(process.env.TRUST_PROXY || 0);
if (Number.isInteger(trustProxy) && trustProxy > 0) {
  app.set('trust proxy', trustProxy);
}

// Espera a que la base de datos esté disponible antes de aceptar tráfico.
// Neon (plan free) suspende el compute cuando está inactivo; la primera
// conexión después de eso tarda unos segundos en "despertarlo".
async function waitForDatabase(retries = 5, delayMs = 2000) {
  for (let intento = 1; intento <= retries; intento++) {
    try {
      await prisma.$queryRaw`SELECT 1`;
      console.log('✅ Conexión a la base de datos establecida');
      return;
    } catch (error) {
      console.warn(`⏳ Esperando a la base de datos (intento ${intento}/${retries})...`);
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
  console.error('❌ No se pudo conectar a la base de datos tras varios intentos');
}

app.use(helmet());
app.use(cors(createCorsOptions()));

app.use((req: Request, res: Response, next: NextFunction) => {
  const suppliedId = req.get('X-Request-ID');
  const requestId = suppliedId && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(suppliedId)
    ? suppliedId
    : randomUUID();
  res.locals.requestId = requestId;
  res.setHeader('X-Request-ID', requestId);
  next();
});

app.use(express.json({ limit: '100kb' }));

app.use((req: Request, res: Response, next: NextFunction) => {
  const isExamFlowRequest =
    req.path.startsWith('/exam-start') ||
    req.path.startsWith('/exam-attempts') ||
    req.path.startsWith('/exams/');

  if (process.env.NODE_ENV !== 'production' && isExamFlowRequest) {
    const path = req.originalUrl.split('?')[0].replace(/\d+/g, ':id');
    res.on('finish', () => {
      console.info(`[exam-flow] requestId=${res.locals.requestId} ${req.method} ${path} -> ${res.statusCode}`);
    });
  }

  next();
});

// Ruta de ejemplo
app.get('/', (req: Request, res: Response) => {
  res.json({ message: 'Hola, Express!' });
});

// Función para loguear errores
function logErrors(err: Error, req: Request, res: Response, next: NextFunction) {
  console.error(err.stack);
  next(err);
}

// Iniciar el servidor una vez confirmada la conexión a la base de datos,
// para que las rutas y los timers de examWindow no arranquen contra una
// conexión todavía no establecida (cold start de Neon)
const PORT = process.env.PORT || 4000;
waitForDatabase().then(async () => {
  // Si EJECUCION_CODIGO pide contenedores y no están disponibles, no arrancar:
  // es mejor enterarse ahora que cuando un alumno ejecuta código en un examen
  try {
    const modo = await verificarEjecucionCodigo();
    console.log(`🧪 Ejecución de código de alumnos: ${modo}`);
  } catch (error: any) {
    console.error(`❌ ${error.message}`);
    process.exit(1);
  }

  // Añadir otras rutas desde addRoutes
  addRoutes(app, prisma);

  // Middleware para loguear y manejar errores
  app.use(logErrors);
  app.use(errorHandler);

  httpServer.listen(PORT, () => {
    console.log(`🚀 Server ready at: http://localhost:${PORT}`);
  });
});

// Cerrar la conexión de Prisma cuando se cierra el servidor
process.on('SIGINT', async () => {
  await prisma.$disconnect();
  process.exit(0);
});

process.on('SIGTERM', async () => {
  await prisma.$disconnect();
  process.exit(0);
});
