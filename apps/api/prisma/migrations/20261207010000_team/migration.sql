-- AlterTable: Team ganha estado de rascunho, erros da última validação,
-- instante de confirmação e timestamp de atualização (README RF-19/RF-20/RF-21).
ALTER TABLE "Team"
    ADD COLUMN "errors" JSONB NOT NULL DEFAULT '[]',
    ADD COLUMN "confirmedAt" TIMESTAMP(3),
    ADD COLUMN "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

-- O snapshot congelado passa a ter lista vazia por padrão: até a confirmação,
-- os sets vivem nos slots escolhidos.
ALTER TABLE "Team" ALTER COLUMN "sets" SET DEFAULT '[]';

-- Equipes duplicadas da mesma sala impedem o índice único abaixo; mantém-se a
-- mais recente de cada par (sala, membro).
DELETE FROM "Team" t
USING "Team" d
WHERE t."roomId" = d."roomId"
  AND t."memberId" = d."memberId"
  AND t."createdAt" < d."createdAt";

-- CreateTable: slot da equipe (espécie adquirida + preset escolhido).
CREATE TABLE "TeamSlot" (
    "id" TEXT NOT NULL,
    "teamId" TEXT NOT NULL,
    "pokemonId" TEXT NOT NULL,
    "baseSpecies" TEXT NOT NULL,
    "presetId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TeamSlot_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Team_roomId_memberId_key" ON "Team"("roomId", "memberId");

-- CreateIndex
CREATE UNIQUE INDEX "TeamSlot_teamId_pokemonId_key" ON "TeamSlot"("teamId", "pokemonId");

-- CreateIndex
CREATE INDEX "TeamSlot_presetId_idx" ON "TeamSlot"("presetId");

-- AddForeignKey
ALTER TABLE "TeamSlot" ADD CONSTRAINT "TeamSlot_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "Team"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TeamSlot" ADD CONSTRAINT "TeamSlot_presetId_fkey" FOREIGN KEY ("presetId") REFERENCES "Preset"("id") ON DELETE SET NULL ON UPDATE CASCADE;
