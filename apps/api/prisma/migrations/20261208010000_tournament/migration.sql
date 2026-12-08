-- Persistência do torneio (README RF-22 a RF-25).
--
-- A chave gerada é persistida em "Tournament"."bracket"; cada partida carrega
-- o identificador da partida na chave ("bracketMatchId") e a rodada, o que
-- torna a aplicação do resultado idempotente (RF-25).

-- AlterTable: a partida do torneio ganha chave, rodada e o marco de resultado
-- já aplicado.
ALTER TABLE "Match"
    ADD COLUMN "bracketMatchId" TEXT,
    ADD COLUMN "round" INTEGER NOT NULL DEFAULT 1,
    ADD COLUMN "resultAppliedAt" TIMESTAMP(3);

-- AlterTable: o torneio guarda chave, participantes, campeão e instantes.
ALTER TABLE "Tournament"
    ADD COLUMN "bracket" JSONB NOT NULL DEFAULT '{}',
    ADD COLUMN "participants" JSONB NOT NULL DEFAULT '[]',
    ADD COLUMN "championId" TEXT,
    ADD COLUMN "seed" TEXT,
    ADD COLUMN "startedAt" TIMESTAMP(3),
    ADD COLUMN "completedAt" TIMESTAMP(3),
    ADD COLUMN "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

-- O formato passa a ser "ELIMINATION" ou "ROUND_ROBIN" (o valor antigo
-- "BRACKET" é normalizado para "ELIMINATION").
UPDATE "Tournament" SET "format" = 'ELIMINATION' WHERE "format" = 'BRACKET';

-- CreateIndex
CREATE INDEX "Match_tournamentId_bracketMatchId_idx" ON "Match"("tournamentId", "bracketMatchId");

-- AddForeignKey
ALTER TABLE "Tournament" ADD CONSTRAINT "Tournament_championId_fkey" FOREIGN KEY ("championId") REFERENCES "Member"("id") ON DELETE SET NULL ON UPDATE CASCADE;
