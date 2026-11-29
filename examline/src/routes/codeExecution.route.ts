import { Router } from 'express';
import { PrismaClient } from '@prisma/client';
import { authenticateToken, requireRole } from '../middleware/auth';
import CodeExecutionService from '../services/codeExecution.service.ts';
import { loadExamDatasets } from '../services/exam.service.ts';
import { validateSEBExamRequest } from '../services/sebRequest.service.ts';

const CodeExecutionRoute = (prisma: PrismaClient) => {
  const router = Router();
  const codeExecutionService = new CodeExecutionService();

  /**
   * POST /code-execution/run
   * Ejecuta código de programación
   * Body: { code: string, language: 'python' | 'javascript', examId: number, input?: string }
   */
  router.post('/run', authenticateToken, async (req, res) => {
    try {
      const { code, language, examId, partId, input } = req.body;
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

      // Validar examen y permisos
      let datasets;
      if (examId) {
        const exam = await prisma.exam.findUnique({
          where: { id: parseInt(examId) }
        });

        if (!exam) {
          return res.status(404).json({ error: 'Examen no encontrado' });
        }

        const sebError = await validateSEBExamRequest(prisma, req, exam.id);
        if (sebError) {
          return res.status(403).json({ error: sebError });
        }

        // 🔒 Validación de seguridad: verificar que el estudiante esté inscrito
        if (userRole === 'student') {
          const inscription = await prisma.inscription.findFirst({
            where: {
              userId: userId,
              examWindow: {
                examId: parseInt(examId),
                activa: true
              },
              cancelledAt: null
            }
          });

          if (!inscription) {
            return res.status(403).json({ error: 'No estás inscrito en una ventana activa de este examen' });
          }
        }

        // Los datasets viven en cada ExamPart (no en Exam). Si el cliente indica la
        // parte se usan los de esa parte; si no, los de todas las partes del examen.
        let parts = await prisma.examPart.findMany({
          where: {
            examId: parseInt(examId),
            ...(partId ? { id: parseInt(partId) } : {})
          }
        });
        if (parts.length === 0 && partId) {
          // partId inválido o de otro examen: usar las partes del examen
          parts = await prisma.examPart.findMany({ where: { examId: parseInt(examId) } });
        }
        const loaded = await Promise.all(parts.map(p => loadExamDatasets(p)));
        datasets = loaded.flat();
      }

      // Ejecutar código
      const result = await codeExecutionService.executeCode(
        code,
        language,
        {
          timeout: 10000, // 10 segundos
          maxMemory: '128m',
          input: input || '', // Pasar el input del usuario
          datasets,
        }
      );

      return res.json({
        success: true,
        output: result.output,
        error: result.error,
        exitCode: result.exitCode,
        executionTime: result.executionTime,
      });

    } catch (error: any) {
      console.error('Error ejecutando código:', error);
      return res.status(500).json({
        error: 'Error interno al ejecutar código',
        details: error.message
      });
    }
  });

  /**
   * POST /code-execution/validate
   * Valida sintaxis del código sin ejecutarlo
   */
  router.post('/validate', authenticateToken, async (req, res) => {
    try {
      const { code, language } = req.body;

      if (!code || !language) {
        return res.status(400).json({
          error: 'Código y lenguaje son requeridos'
        });
      }

      const result = await codeExecutionService.validateSyntax(code, language);

      return res.json({
        valid: result.valid,
        errors: result.errors
      });

    } catch (error: any) {
      console.error('Error validando código:', error);
      return res.status(500).json({
        error: 'Error interno al validar código',
        details: error.message
      });
    }
  });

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
