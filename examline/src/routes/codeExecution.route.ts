import { Router } from 'express';
import { PrismaClient } from '@prisma/client';
import { authenticateToken, requireRole } from '../middleware/auth';
import CodeExecutionService, { requiereEjecucionDisponible } from '../services/codeExecution.service.ts';
import { DatasetFaltanteError, loadExamDatasets } from '../services/exam.service.ts';
import { validateSEBExamRequest } from '../services/sebRequest.service.ts';
import { parteDeProgramacionEnCurso } from '../services/attemptAccess.service.ts';

const CodeExecutionRoute = (prisma: PrismaClient) => {
  const router = Router();
  const codeExecutionService = new CodeExecutionService();
  // Alumnos con una ejecución en curso: de a una por alumno, para que nadie
  // ocupe varios lugares de la cola que comparten todos (#97)
  const alumnosEjecutando = new Set<number>();

  // En producción con EJECUCION_CODIGO=local todas estas rutas responden 503 (ticket #44)
  router.use(requiereEjecucionDisponible);

  /**
   * POST /code-execution/run
   * Ejecuta código de programación
   * Body: { code: string, language: 'python' | 'javascript', examId: number, input?: string }
   */
  router.post('/run', authenticateToken, async (req, res) => {
    try {
      const { code, language, examId, input } = req.body;
      const userId = req.user!.userId;
      const userRole = req.user!.rol;

      // Validaciones
      if (!code || !language) {
        return res.status(400).json({
          error: 'Código y lenguaje son requeridos'
        });
      }

      if (!['python', 'javascript', 'c'].includes(language)) {
        return res.status(400).json({
          error: 'Lenguaje no soportado. Use "python", "javascript" o "c"'
        });
      }

      // Un alumno sólo ejecuta código mientras rinde una parte de programación
      if (userRole === 'student' && (examId === undefined || examId === null || examId === '')) {
        return res.status(403).json({ error: 'Sólo podés ejecutar código mientras rendís un examen de programación' });
      }

      // Datasets del examen: sólo para quien tiene derecho a verlos AHORA
      // (tickets #51 y #56). El partId del cliente no se usa: la parte sale
      // del intento del alumno, que es server-authoritative.
      let datasets;
      if (examId !== undefined && examId !== null && examId !== '') {
        const examIdNum = parseInt(examId);
        if (isNaN(examIdNum)) {
          return res.status(400).json({ error: 'ID de examen inválido' });
        }

        const exam = await prisma.exam.findUnique({ where: { id: examIdNum } });
        if (!exam) {
          return res.status(404).json({ error: 'Examen no encontrado' });
        }

        const sebError = await validateSEBExamRequest(prisma, req, exam.id);
        if (sebError) {
          return res.status(403).json({ error: sebError });
        }

        if (userRole === 'student') {
          // Intento en curso, ventana abierta y parte actual de programación;
          // sólo los datasets de esa parte (no los de partes futuras)
          const acceso = await parteDeProgramacionEnCurso(prisma, userId, examIdNum);
          if (acceso.error) {
            return res.status(acceso.error.status).json({ error: acceso.error.error, code: acceso.error.code });
          }
          datasets = await loadExamDatasets(acceso.parte!);
        } else {
          // Profesor: sólo con sus propios exámenes, igual que /execute (ticket #51)
          if (userRole !== 'system' && exam.profesorId !== userId) {
            return res.status(403).json({ error: 'No tienes permiso para usar los datasets de este examen' });
          }
          const parts = await prisma.examPart.findMany({ where: { examId: examIdNum } });
          datasets = (await Promise.all(parts.map(p => loadExamDatasets(p)))).flat();
        }
      }

      if (userRole === 'student') {
        if (alumnosEjecutando.has(userId)) {
          return res.status(429).json({ error: 'Esperá a que termine la ejecución anterior' });
        }
        alumnosEjecutando.add(userId);
      }

      // Ejecutar código
      let result;
      try {
        result = await codeExecutionService.executeCode(
          code,
          language,
          {
            timeout: 10000, // 10 segundos
            maxMemory: '128m',
            input: input || '', // Pasar el input del usuario
            datasets,
          }
        );
      } finally {
        if (userRole === 'student') alumnosEjecutando.delete(userId);
      }

      return res.json({
        success: true,
        output: result.output,
        error: result.error,
        exitCode: result.exitCode,
        executionTime: result.executionTime,
      });

    } catch (error: any) {
      if (error instanceof DatasetFaltanteError) {
        return res.status(409).json({ error: error.message });
      }
      console.error('Error ejecutando código:', error);
      return res.status(500).json({
        error: 'Error interno al ejecutar código',
        details: error.message
      });
    }
  });

  // POST /code-execution/validate se eliminó (ticket #45): compilaba C en el
  // host con el entorno del servidor, y con #include se podían leer archivos
  // como el .env. /run ya devuelve los errores de compilación desde el sandbox.

  /**
   * POST /code-execution/execute
   * Ejecuta código con tests cases o input personalizado (para profesores)
   * Body: { 
   *   code: string, 
   *   language: 'python' | 'javascript', 
   *   filename?: string,
   *   testCases?: array,
   *   customInput?: string 
   * }
   */
  router.post('/execute', authenticateToken, requireRole(['professor']), async (req, res) => {
    try {
      const { code, language, filename, testCases, customInput, examId } = req.body;

      // Validaciones
      if (!code || !language) {
        return res.status(400).json({
          error: 'Código y lenguaje son requeridos'
        });
      }

      if (!['python', 'javascript', 'c'].includes(language)) {
        return res.status(400).json({
          error: 'Lenguaje no soportado. Use "python", "javascript" o "c"'
        });
      }

      // Datasets del examen (viven en cada ExamPart). Solo se cargan si el examen
      // es del profesor que ejecuta, para no exponer archivos de otros profesores.
      let datasets: Awaited<ReturnType<typeof loadExamDatasets>> | undefined;
      if (examId) {
        const exam = await prisma.exam.findUnique({ where: { id: parseInt(examId) } });
        if (exam && exam.profesorId === req.user!.userId) {
          const parts = await prisma.examPart.findMany({ where: { examId: exam.id } });
          datasets = (await Promise.all(parts.map(p => loadExamDatasets(p)))).flat();
        }
      }

      // Si hay input personalizado, ejecutar con ese input
      if (customInput !== undefined && customInput !== null) {
        const result = await codeExecutionService.executeCode(
          code,
          language,
          {
            timeout: 10000,
            maxMemory: '128m',
            input: customInput,
            datasets,
          }
        );

        return res.json({
          success: !result.error,
          output: result.output,
          error: result.error,
          exitCode: result.exitCode,
          executionTime: result.executionTime,
        });
      }

      // Si hay test cases, ejecutarlos
      if (testCases && Array.isArray(testCases) && testCases.length > 0) {
        const testResults: any[] = [];
        let passedTests = 0;

        for (const testCase of testCases) {
          try {
            const result = await codeExecutionService.executeCode(
              code,
              language,
              {
                timeout: 10000,
                maxMemory: '128m',
                input: testCase.input || '',
                datasets,
              }
            );

            const passed = result.output?.replace(/\r\n/g, '\n').trim() === testCase.expectedOutput?.replace(/\r\n/g, '\n').trim();
            if (passed) passedTests++;

            testResults.push({
              input: testCase.input,
              expectedOutput: testCase.expectedOutput,
              actualOutput: result.output?.trim(),
              passed,
              error: result.error,
              executionTime: result.executionTime
            });
          } catch (err: any) {
            testResults.push({
              input: testCase.input,
              expectedOutput: testCase.expectedOutput,
              passed: false,
              error: err.message || 'Error desconocido'
            });
          }
        }

        const score = (passedTests / testCases.length) * 100;

        return res.json({
          success: true,
          score,
          passedTests,
          totalTests: testCases.length,
          testResults
        });
      }

      // Si no hay ni input ni test cases, ejecutar sin input
      const result = await codeExecutionService.executeCode(
        code,
        language,
        {
          timeout: 10000,
          maxMemory: '128m',
          input: '',
          datasets,
        }
      );

      return res.json({
        success: !result.error,
        output: result.output,
        error: result.error,
        exitCode: result.exitCode,
        executionTime: result.executionTime,
      });

    } catch (error: any) {
      if (error instanceof DatasetFaltanteError) {
        return res.status(409).json({ error: error.message });
      }
      console.error('Error ejecutando código:', error);
      return res.status(500).json({
        error: 'Error interno al ejecutar código',
        details: error.message
      });
    }
  });

  return router;
};

export default CodeExecutionRoute;
