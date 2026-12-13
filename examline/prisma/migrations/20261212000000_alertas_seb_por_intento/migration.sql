-- Señales de que un intento podría no venir de SEB real, para que el profesor lo revise (#83)
ALTER TABLE "ExamAttempt" ADD COLUMN "sebAlertas" TEXT[] DEFAULT ARRAY[]::TEXT[];
