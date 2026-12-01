CREATE TABLE "SEBExchangeCode" (
  "id" TEXT NOT NULL,
  "codeHash" TEXT NOT NULL,
  "userId" INTEGER NOT NULL,
  "examId" INTEGER NOT NULL,
  "examWindowId" INTEGER NOT NULL,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "usedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "SEBExchangeCode_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "SEBExchangeCode_codeHash_key" ON "SEBExchangeCode"("codeHash");
