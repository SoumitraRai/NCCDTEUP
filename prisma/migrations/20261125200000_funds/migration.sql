-- CreateTable
CREATE TABLE "CodeHead" (
    "id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "kind" TEXT NOT NULL DEFAULT 'PUBLIC',
    "directorateId" TEXT NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CodeHead_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LedgerEntry" (
    "id" TEXT NOT NULL,
    "codeHeadId" TEXT NOT NULL,
    "year" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "amountPaise" BIGINT NOT NULL,
    "demandId" TEXT,
    "actorId" TEXT NOT NULL,
    "note" TEXT NOT NULL DEFAULT '',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "LedgerEntry_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PublicFundDemand" (
    "id" TEXT NOT NULL,
    "codeHeadId" TEXT NOT NULL,
    "year" TEXT NOT NULL,
    "level" TEXT NOT NULL,
    "unitId" TEXT,
    "groupId" TEXT NOT NULL,
    "directorateId" TEXT NOT NULL,
    "cfa" TEXT NOT NULL,
    "purpose" TEXT NOT NULL,
    "sanctioningHq" TEXT NOT NULL DEFAULT '',
    "demandedPaise" BIGINT NOT NULL,
    "sanctionedPaise" BIGINT,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdById" TEXT NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PublicFundDemand_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PublicFundLine" (
    "id" TEXT NOT NULL,
    "demandId" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "particulars" TEXT NOT NULL,
    "accountingUnit" TEXT NOT NULL,
    "quantity" INTEGER NOT NULL,
    "ratePaise" BIGINT NOT NULL,
    "amountPaise" BIGINT NOT NULL,

    CONSTRAINT "PublicFundLine_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PublicFundSubmission" (
    "id" TEXT NOT NULL,
    "demandId" TEXT NOT NULL,
    "cycle" INTEGER NOT NULL,
    "snapshot" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PublicFundSubmission_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "CodeHead_directorateId_code_key" ON "CodeHead"("directorateId", "code");

-- CreateIndex
CREATE INDEX "LedgerEntry_codeHeadId_year_idx" ON "LedgerEntry"("codeHeadId", "year");

-- CreateIndex
CREATE INDEX "LedgerEntry_demandId_idx" ON "LedgerEntry"("demandId");

-- CreateIndex
CREATE UNIQUE INDEX "PublicFundDemand_idempotencyKey_key" ON "PublicFundDemand"("idempotencyKey");

-- CreateIndex
CREATE INDEX "PublicFundDemand_year_status_idx" ON "PublicFundDemand"("year", "status");

-- CreateIndex
CREATE INDEX "PublicFundDemand_groupId_idx" ON "PublicFundDemand"("groupId");

-- CreateIndex
CREATE UNIQUE INDEX "PublicFundLine_demandId_position_key" ON "PublicFundLine"("demandId", "position");

-- CreateIndex
CREATE UNIQUE INDEX "PublicFundSubmission_demandId_cycle_key" ON "PublicFundSubmission"("demandId", "cycle");

-- AddForeignKey
ALTER TABLE "LedgerEntry" ADD CONSTRAINT "LedgerEntry_codeHeadId_fkey" FOREIGN KEY ("codeHeadId") REFERENCES "CodeHead"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PublicFundDemand" ADD CONSTRAINT "PublicFundDemand_codeHeadId_fkey" FOREIGN KEY ("codeHeadId") REFERENCES "CodeHead"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PublicFundLine" ADD CONSTRAINT "PublicFundLine_demandId_fkey" FOREIGN KEY ("demandId") REFERENCES "PublicFundDemand"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PublicFundSubmission" ADD CONSTRAINT "PublicFundSubmission_demandId_fkey" FOREIGN KEY ("demandId") REFERENCES "PublicFundDemand"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Ledger facts the service also checks, kept true in the database.
ALTER TABLE "LedgerEntry" ADD CONSTRAINT "LedgerEntry_kind_check" CHECK ("kind" IN ('ALLOT','WITHDRAW','COMMIT','RELEASE','SANCTION'));
ALTER TABLE "LedgerEntry" ADD CONSTRAINT "LedgerEntry_amount_check" CHECK ("amountPaise" > 0);
ALTER TABLE "PublicFundDemand" ADD CONSTRAINT "PublicFundDemand_amounts_check" CHECK ("demandedPaise" > 0 AND ("sanctionedPaise" IS NULL OR ("sanctionedPaise" > 0 AND "sanctionedPaise" <= "demandedPaise")));
ALTER TABLE "PublicFundLine" ADD CONSTRAINT "PublicFundLine_amounts_check" CHECK ("quantity" > 0 AND "ratePaise" > 0 AND "amountPaise" = "quantity" * "ratePaise");
-- Ledger entries are append-only.
CREATE FUNCTION ledger_entry_immutable() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'Ledger entries cannot be changed or removed.'; END; $$ LANGUAGE plpgsql;
CREATE TRIGGER "LedgerEntry_append_only" BEFORE UPDATE OR DELETE ON "LedgerEntry" FOR EACH ROW EXECUTE FUNCTION ledger_entry_immutable();
