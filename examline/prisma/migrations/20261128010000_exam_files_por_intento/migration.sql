-- Los archivos de código del alumno pasan a pertenecer a un intento y a una parte,
-- para que cada parte de programación y cada intento tengan su propio código.

-- AlterTable
ALTER TABLE "ExamFile" ADD COLUMN "attemptId" INTEGER,
ADD COLUMN "partId" INTEGER;

-- Archivos existentes del alumno: se asignan a su intento más reciente de ese examen
UPDATE "ExamFile" f
SET "attemptId" = a."id"
FROM (
  SELECT DISTINCT ON ("userId", "examId") "id", "userId", "examId"
  FROM "ExamAttempt"
  ORDER BY "userId", "examId", "startedAt" DESC
) a
WHERE f."userId" = a."userId"
  AND f."examId" = a."examId"
  AND f."version" IN ('manual', 'submission');

-- ...y a la última parte de programación a la que llegó ese intento (el contenido
-- guardado es el de la última parte que editó); si no llegó a ninguna, a la primera.
UPDATE "ExamFile" f
SET "partId" = COALESCE(
  (
    SELECT p."id" FROM "ExamPart" p
    WHERE p."examId" = f."examId" AND p."tipo" = 'programming'
      AND p."orden" <= a."currentPartIndex" + 1
    ORDER BY p."orden" DESC
    LIMIT 1
  ),
  (
    SELECT p."id" FROM "ExamPart" p
    WHERE p."examId" = f."examId" AND p."tipo" = 'programming'
    ORDER BY p."orden" ASC
    LIMIT 1
  )
)
FROM "ExamAttempt" a
WHERE f."attemptId" = a."id";

-- DropIndex
DROP INDEX "ExamFile_examId_userId_filename_version_key";

-- CreateIndex
CREATE INDEX "ExamFile_examId_userId_version_idx" ON "ExamFile"("examId", "userId", "version");

-- CreateIndex
CREATE UNIQUE INDEX "ExamFile_attemptId_partId_filename_version_key" ON "ExamFile"("attemptId", "partId", "filename", "version");

-- AddForeignKey
ALTER TABLE "ExamFile" ADD CONSTRAINT "ExamFile_attemptId_fkey" FOREIGN KEY ("attemptId") REFERENCES "ExamAttempt"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ExamFile" ADD CONSTRAINT "ExamFile_partId_fkey" FOREIGN KEY ("partId") REFERENCES "ExamPart"("id") ON DELETE SET NULL ON UPDATE CASCADE;
