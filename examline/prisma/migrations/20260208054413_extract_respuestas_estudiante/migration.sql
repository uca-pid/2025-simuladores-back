-- CreateTable
CREATE TABLE "public"."RespuestaEstudiante" (
    "id" SERIAL NOT NULL,
    "attemptId" INTEGER NOT NULL,
    "preguntaId" INTEGER NOT NULL,
    "valor" JSONB NOT NULL,

    CONSTRAINT "RespuestaEstudiante_pkey" PRIMARY KEY ("id")
);

-- Copy legacy answer objects before removing the source column.
INSERT INTO "public"."RespuestaEstudiante" ("attemptId", "preguntaId", "valor")
SELECT
    attempt."id",
    question."id",
    answers."value"
FROM "public"."ExamAttempt" AS attempt
CROSS JOIN LATERAL jsonb_each(
    CASE
        WHEN jsonb_typeof(attempt."respuestas") = 'object' THEN attempt."respuestas"
        ELSE '{}'::jsonb
    END
) AS answers("key", "value")
INNER JOIN "public"."Pregunta" AS question
    ON question."id"::TEXT = answers."key"
WHERE answers."key" ~ '^[0-9]+$';

-- CreateIndex
CREATE INDEX "RespuestaEstudiante_attemptId_idx" ON "public"."RespuestaEstudiante"("attemptId");

-- CreateIndex
CREATE INDEX "RespuestaEstudiante_preguntaId_idx" ON "public"."RespuestaEstudiante"("preguntaId");

-- CreateIndex
CREATE UNIQUE INDEX "RespuestaEstudiante_attemptId_preguntaId_key" ON "public"."RespuestaEstudiante"("attemptId", "preguntaId");

-- AddForeignKey
ALTER TABLE "public"."RespuestaEstudiante" ADD CONSTRAINT "RespuestaEstudiante_attemptId_fkey" FOREIGN KEY ("attemptId") REFERENCES "public"."ExamAttempt"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."RespuestaEstudiante" ADD CONSTRAINT "RespuestaEstudiante_preguntaId_fkey" FOREIGN KEY ("preguntaId") REFERENCES "public"."Pregunta"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- The legacy JSON payload has been copied to the relational answer table.
ALTER TABLE "public"."ExamAttempt" DROP COLUMN "respuestas";
