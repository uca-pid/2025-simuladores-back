CREATE TABLE "SEBConfigFile" (
    "id" TEXT NOT NULL,
    "plist" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SEBConfigFile_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "SEBConfigFile_expiresAt_idx" ON "SEBConfigFile"("expiresAt");
