-- RepoRevive 2.0: repository intelligence, findings and agent runs. Additive only; existing rows keep working.

-- AlterTable
ALTER TABLE "Resurrection" ADD COLUMN "deepAnalysis" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "Resurrection" ADD COLUMN "autoRepair" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "Resurrection" ADD COLUMN "retryCount" INTEGER NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "RepositoryIntel" (
    "id" TEXT NOT NULL,
    "resurrectionId" TEXT NOT NULL,
    "inventory" JSONB NOT NULL,
    "architecture" JSONB,
    "coverage" JSONB NOT NULL,
    "plan" JSONB,
    "summary" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RepositoryIntel_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Finding" (
    "id" TEXT NOT NULL,
    "resurrectionId" TEXT NOT NULL,
    "fingerprint" TEXT NOT NULL,
    "rule" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "severity" TEXT NOT NULL,
    "confidence" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "project" TEXT,
    "package" TEXT,
    "file" TEXT,
    "line" INTEGER,
    "evidence" TEXT NOT NULL,
    "rootCause" TEXT NOT NULL,
    "reproduction" TEXT,
    "suggestedRepair" TEXT NOT NULL,
    "autoRepairSafe" BOOLEAN NOT NULL DEFAULT false,
    "source" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'open',
    "references" TEXT[],
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Finding_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AgentRun" (
    "id" TEXT NOT NULL,
    "resurrectionId" TEXT NOT NULL,
    "seq" INTEGER NOT NULL,
    "role" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "summary" TEXT NOT NULL,
    "model" TEXT,
    "fingerprint" TEXT,
    "promptTokens" INTEGER,
    "completionTokens" INTEGER,
    "durationMs" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AgentRun_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "RepositoryIntel_resurrectionId_key" ON "RepositoryIntel"("resurrectionId");
CREATE UNIQUE INDEX "Finding_resurrectionId_fingerprint_key" ON "Finding"("resurrectionId", "fingerprint");
CREATE INDEX "Finding_resurrectionId_severity_idx" ON "Finding"("resurrectionId", "severity");
CREATE INDEX "Finding_category_severity_idx" ON "Finding"("category", "severity");
CREATE UNIQUE INDEX "AgentRun_resurrectionId_seq_key" ON "AgentRun"("resurrectionId", "seq");
CREATE INDEX "AgentRun_resurrectionId_role_idx" ON "AgentRun"("resurrectionId", "role");

-- AddForeignKey
ALTER TABLE "RepositoryIntel" ADD CONSTRAINT "RepositoryIntel_resurrectionId_fkey" FOREIGN KEY ("resurrectionId") REFERENCES "Resurrection"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "Finding" ADD CONSTRAINT "Finding_resurrectionId_fkey" FOREIGN KEY ("resurrectionId") REFERENCES "Resurrection"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "AgentRun" ADD CONSTRAINT "AgentRun_resurrectionId_fkey" FOREIGN KEY ("resurrectionId") REFERENCES "Resurrection"("id") ON DELETE CASCADE ON UPDATE CASCADE;