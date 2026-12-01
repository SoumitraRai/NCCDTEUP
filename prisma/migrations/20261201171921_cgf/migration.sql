-- CreateTable
CREATE TABLE "CgfDemand" (
    "id" TEXT NOT NULL,
    "codeHeadId" TEXT NOT NULL,
    "year" TEXT NOT NULL,
    "unitId" TEXT NOT NULL,
    "groupId" TEXT NOT NULL,
    "directorateId" TEXT NOT NULL,
    "event" TEXT NOT NULL,
    "cadets" INTEGER NOT NULL,
    "startDate" DATE NOT NULL,
    "endDate" DATE NOT NULL,
    "purpose" TEXT NOT NULL,
    "demandedPaise" BIGINT NOT NULL,
    "sanctionedPaise" BIGINT,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "archivedAt" TIMESTAMP(3),
    "archivedById" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdById" TEXT NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CgfDemand_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CgfLine" (
    "id" TEXT NOT NULL,
    "demandId" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "category" TEXT NOT NULL,
    "item" TEXT NOT NULL,
    "quantity" INTEGER NOT NULL,
    "amountPaise" BIGINT NOT NULL,
    "justification" TEXT NOT NULL DEFAULT '',

    CONSTRAINT "CgfLine_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CgfSubmission" (
    "id" TEXT NOT NULL,
    "demandId" TEXT NOT NULL,
    "cycle" INTEGER NOT NULL,
    "snapshot" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CgfSubmission_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "CgfDemand_idempotencyKey_key" ON "CgfDemand"("idempotencyKey");

-- CreateIndex
CREATE INDEX "CgfDemand_year_status_idx" ON "CgfDemand"("year", "status");

-- CreateIndex
CREATE INDEX "CgfDemand_unitId_idx" ON "CgfDemand"("unitId");

-- CreateIndex
CREATE INDEX "CgfDemand_groupId_idx" ON "CgfDemand"("groupId");

-- CreateIndex
CREATE UNIQUE INDEX "CgfLine_demandId_position_key" ON "CgfLine"("demandId", "position");

-- CreateIndex
CREATE UNIQUE INDEX "CgfSubmission_demandId_cycle_key" ON "CgfSubmission"("demandId", "cycle");

-- AddForeignKey
ALTER TABLE "CgfDemand" ADD CONSTRAINT "CgfDemand_codeHeadId_fkey" FOREIGN KEY ("codeHeadId") REFERENCES "CodeHead"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CgfDemand" ADD CONSTRAINT "CgfDemand_unitId_fkey" FOREIGN KEY ("unitId") REFERENCES "Unit"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CgfLine" ADD CONSTRAINT "CgfLine_demandId_fkey" FOREIGN KEY ("demandId") REFERENCES "CgfDemand"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CgfSubmission" ADD CONSTRAINT "CgfSubmission_demandId_fkey" FOREIGN KEY ("demandId") REFERENCES "CgfDemand"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Facts the service also checks, kept true in the database.
ALTER TABLE "CodeHead" ADD CONSTRAINT "CodeHead_kind_check" CHECK ("kind" IN ('PUBLIC','CGF'));
ALTER TABLE "CgfDemand" ADD CONSTRAINT "CgfDemand_amounts_check" CHECK ("demandedPaise" > 0 AND ("sanctionedPaise" IS NULL OR ("sanctionedPaise" > 0 AND "sanctionedPaise" <= "demandedPaise")));
ALTER TABLE "CgfDemand" ADD CONSTRAINT "CgfDemand_event_check" CHECK ("cadets" > 0 AND "endDate" >= "startDate");
ALTER TABLE "CgfDemand" ADD CONSTRAINT "CgfDemand_status_check" CHECK ("status" IN ('DRAFT','PENDING','RETURNED','APPROVED','REJECTED','CANCELLED'));
-- Only disposed demands are archived.
ALTER TABLE "CgfDemand" ADD CONSTRAINT "CgfDemand_archive_check" CHECK ("archivedAt" IS NULL OR ("archivedById" IS NOT NULL AND "status" IN ('APPROVED','REJECTED','CANCELLED')));
ALTER TABLE "CgfLine" ADD CONSTRAINT "CgfLine_amounts_check" CHECK ("quantity" > 0 AND "amountPaise" > 0);
