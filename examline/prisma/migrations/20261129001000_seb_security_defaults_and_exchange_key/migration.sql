UPDATE "Exam"
SET
  "sebQuitUrl" = CASE
    WHEN "sebQuitUrl" = 'https://ferocarcineto.com.ar/' THEN ''
    ELSE "sebQuitUrl"
  END;

UPDATE "ExamWindow"
SET
  "sebQuitUrl" = CASE
    WHEN "sebQuitUrl" = 'https://ferocarcineto.com.ar/' THEN ''
    ELSE "sebQuitUrl"
  END,
  "sebQuitPassword" = CASE
    WHEN length(trim("sebQuitPassword")) < 16 THEN gen_random_uuid()::text
    ELSE "sebQuitPassword"
  END,
  "sebSettingsPassword" = CASE
    WHEN length(trim("sebSettingsPassword")) < 16 THEN gen_random_uuid()::text
    ELSE "sebSettingsPassword"
  END;

UPDATE "Exam"
SET
  "sebQuitPassword" = '',
  "sebSettingsPassword" = '';

ALTER TABLE "Exam"
  ALTER COLUMN "sebQuitUrl" SET DEFAULT '',
  ALTER COLUMN "sebQuitPassword" SET DEFAULT '',
  ALTER COLUMN "sebSettingsPassword" SET DEFAULT '';

ALTER TABLE "ExamWindow"
  ALTER COLUMN "sebQuitUrl" SET DEFAULT '',
  ALTER COLUMN "sebQuitPassword" SET DEFAULT '',
  ALTER COLUMN "sebSettingsPassword" SET DEFAULT '';

ALTER TABLE "SEBExchangeCode"
  ADD COLUMN "configKey" TEXT NOT NULL DEFAULT '';
