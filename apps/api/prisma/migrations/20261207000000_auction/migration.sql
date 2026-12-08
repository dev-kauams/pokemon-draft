-- Leilão funcional (Fase 3): fila persistida, ordem serializável de lances,
-- liquidação transacional e estado do lote (README RF-07, RF-11, RF-13).
-- Migration: 20261207000000_auction

ALTER TABLE "Lot"
    ADD COLUMN "pokemonId" TEXT NOT NULL DEFAULT '',
    ADD COLUMN "baseSpecies" TEXT NOT NULL DEFAULT '',
    ADD COLUMN "position" INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN "minBid" INTEGER NOT NULL DEFAULT 1,
    ADD COLUMN "winnerId" TEXT,
    ADD COLUMN "finalPrice" INTEGER,
    ADD COLUMN "closedReason" TEXT,
    ADD COLUMN "retryCount" INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN "startsAt" TIMESTAMP(3),
    ADD COLUMN "closedAt" TIMESTAMP(3);

-- Lotes legados recebem a espécie como id de catálogo e espécie-base provisória.
UPDATE "Lot" SET "pokemonId" = "species", "baseSpecies" = "species";

ALTER TABLE "Bid"
    ADD COLUMN "sequence" INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN "acceptedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

-- Backfill: lances legados recebem a ordem de aceitação dentro do lote.
WITH ranked AS (
    SELECT "id", ROW_NUMBER() OVER (PARTITION BY "lotId" ORDER BY "createdAt", "id") AS rn
    FROM "Bid"
)
UPDATE "Bid" AS b SET "sequence" = ranked.rn FROM ranked WHERE b."id" = ranked."id";

CREATE INDEX "Lot_roomId_state_idx" ON "Lot"("roomId", "state");
CREATE INDEX "Lot_roomId_position_idx" ON "Lot"("roomId", "position");
CREATE UNIQUE INDEX "Bid_lotId_sequence_key" ON "Bid"("lotId", "sequence");

ALTER TABLE "Lot"
    ADD CONSTRAINT "Lot_winnerId_fkey"
    FOREIGN KEY ("winnerId") REFERENCES "Member"("id") ON DELETE SET NULL ON UPDATE CASCADE;
