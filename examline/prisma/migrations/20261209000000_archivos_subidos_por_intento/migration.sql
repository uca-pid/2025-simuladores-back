-- Cantidad de archivos de respuesta subidos por intento, para limitarlos (#91)
ALTER TABLE "ExamAttempt" ADD COLUMN "archivosSubidos" INTEGER NOT NULL DEFAULT 0;
