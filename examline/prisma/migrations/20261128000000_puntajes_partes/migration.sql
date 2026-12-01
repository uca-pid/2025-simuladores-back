-- Puntaje de cada parte cerrada del intento, para que la nota final promedie todas las partes
-- AlterTable
ALTER TABLE "ExamAttempt" ADD COLUMN "puntajesPartes" JSONB;
