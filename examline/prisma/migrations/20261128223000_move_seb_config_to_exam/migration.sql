ALTER TABLE "Exam" ADD COLUMN "usaSEB" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "Exam" ADD COLUMN "kioskMode" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "Exam" ADD COLUMN "sebKioskMode" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "Exam" ADD COLUMN "sebShowTaskBar" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "Exam" ADD COLUMN "sebBrowserViewMode" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "Exam" ADD COLUMN "sebAllowAddressBar" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "Exam" ADD COLUMN "sebEnableBrowserWindowToolbar" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "Exam" ADD COLUMN "sebAllowQuit" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "Exam" ADD COLUMN "sebAllowReload" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "Exam" ADD COLUMN "sebAllowBrowsingBackForward" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "Exam" ADD COLUMN "sebEnableEsc" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "Exam" ADD COLUMN "sebEnableAltTab" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "Exam" ADD COLUMN "sebEnableAltEsc" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "Exam" ADD COLUMN "sebEnableAltF4" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "Exam" ADD COLUMN "sebEnableStartMenu" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "Exam" ADD COLUMN "sebEnableRightMouse" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "Exam" ADD COLUMN "sebEnablePrintScreen" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "Exam" ADD COLUMN "sebEnableFunctionKeys" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "Exam" ADD COLUMN "sebEnableCtrlEsc" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "Exam" ADD COLUMN "sebClipboardPolicy" INTEGER NOT NULL DEFAULT 2;
ALTER TABLE "Exam" ADD COLUMN "sebCreateNewDesktop" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "Exam" ADD COLUMN "sebLockOnMessageSocketClose" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "Exam" ADD COLUMN "sebAllowSwitchToApplications" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "Exam" ADD COLUMN "sebAllowDeveloperConsole" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "Exam" ADD COLUMN "sebAllowDownloads" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "Exam" ADD COLUMN "sebAllowUploads" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "Exam" ADD COLUMN "sebUnsafeMode" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "Exam" ADD COLUMN "sebEnableTaskManager" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "Exam" ADD COLUMN "sebAllowZoom" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "Exam" ADD COLUMN "sebAllowTeams" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "Exam" ADD COLUMN "sebBrowserWindowAllowMinimize" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "Exam" ADD COLUMN "sebQuitUrl" TEXT NOT NULL DEFAULT 'https://ferocarcineto.com.ar/';
ALTER TABLE "Exam" ADD COLUMN "sebQuitPassword" TEXT NOT NULL DEFAULT '12345';
ALTER TABLE "Exam" ADD COLUMN "sebSettingsPassword" TEXT NOT NULL DEFAULT '12345';

UPDATE "Exam" AS e
SET
  "usaSEB" = w."usaSEB",
  "kioskMode" = w."kioskMode",
  "sebKioskMode" = w."sebKioskMode",
  "sebShowTaskBar" = w."sebShowTaskBar",
  "sebBrowserViewMode" = w."sebBrowserViewMode",
  "sebAllowAddressBar" = w."sebAllowAddressBar",
  "sebEnableBrowserWindowToolbar" = w."sebEnableBrowserWindowToolbar",
  "sebAllowQuit" = w."sebAllowQuit",
  "sebAllowReload" = w."sebAllowReload",
  "sebAllowBrowsingBackForward" = w."sebAllowBrowsingBackForward",
  "sebEnableEsc" = w."sebEnableEsc",
  "sebEnableAltTab" = w."sebEnableAltTab",
  "sebEnableAltEsc" = w."sebEnableAltEsc",
  "sebEnableAltF4" = w."sebEnableAltF4",
  "sebEnableStartMenu" = w."sebEnableStartMenu",
  "sebEnableRightMouse" = w."sebEnableRightMouse",
  "sebEnablePrintScreen" = w."sebEnablePrintScreen",
  "sebEnableFunctionKeys" = w."sebEnableFunctionKeys",
  "sebEnableCtrlEsc" = w."sebEnableCtrlEsc",
  "sebClipboardPolicy" = w."sebClipboardPolicy",
  "sebCreateNewDesktop" = w."sebCreateNewDesktop",
  "sebLockOnMessageSocketClose" = w."sebLockOnMessageSocketClose",
  "sebAllowSwitchToApplications" = w."sebAllowSwitchToApplications",
  "sebAllowDeveloperConsole" = w."sebAllowDeveloperConsole",
  "sebAllowDownloads" = w."sebAllowDownloads",
  "sebAllowUploads" = w."sebAllowUploads",
  "sebUnsafeMode" = w."sebUnsafeMode",
  "sebEnableTaskManager" = w."sebEnableTaskManager",
  "sebAllowZoom" = w."sebAllowZoom",
  "sebAllowTeams" = w."sebAllowTeams",
  "sebBrowserWindowAllowMinimize" = w."sebBrowserWindowAllowMinimize",
  "sebQuitUrl" = w."sebQuitUrl",
  "sebQuitPassword" = w."sebQuitPassword",
  "sebSettingsPassword" = w."sebSettingsPassword"
FROM (
  SELECT DISTINCT ON ("examId") *
  FROM "ExamWindow"
  ORDER BY "examId", "id"
) AS w
WHERE w."examId" = e."id";
