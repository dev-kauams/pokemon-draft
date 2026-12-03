-- Catálogo (RF-04) e presets versionados/validados (RF-17/RF-18).
-- Migration: 20261203000000_catalog_presets

CREATE TABLE "PokemonCatalog" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "baseSpecies" TEXT NOT NULL,
    "baseName" TEXT,
    "forme" TEXT,
    "num" INTEGER,
    "types" JSONB NOT NULL,
    "baseStats" JSONB NOT NULL,
    "abilities" JSONB NOT NULL,
    "tier" TEXT,
    "isNonstandard" BOOLEAN NOT NULL DEFAULT false,
    "battleOnly" BOOLEAN NOT NULL DEFAULT false,
    "cosmeticFormes" BOOLEAN NOT NULL DEFAULT false,
    "spriteId" TEXT,
    "otherFormes" JSONB NOT NULL DEFAULT '[]',
    "changesFrom" TEXT,
    "showdownVersion" TEXT NOT NULL,
    "eligible" BOOLEAN NOT NULL DEFAULT false,
    "ineligibleReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PokemonCatalog_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "PokemonCatalog_baseSpecies_idx" ON "PokemonCatalog"("baseSpecies");

ALTER TABLE "Preset"
    ADD COLUMN "pokemonId" TEXT,
    ADD COLUMN "item" TEXT NOT NULL DEFAULT '',
    ADD COLUMN "ability" TEXT NOT NULL DEFAULT '',
    ADD COLUMN "moves" JSONB NOT NULL DEFAULT '[]',
    ADD COLUMN "nature" TEXT NOT NULL DEFAULT '',
    ADD COLUMN "evs" JSONB NOT NULL DEFAULT '{}',
    ADD COLUMN "ivs" JSONB NOT NULL DEFAULT '{}',
    ADD COLUMN "level" INTEGER NOT NULL DEFAULT 100,
    ADD COLUMN "teraType" TEXT,
    ADD COLUMN "isAutomatic" BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN "source" TEXT NOT NULL DEFAULT 'import',
    ADD COLUMN "validatedAt" TIMESTAMP(3),
    ADD COLUMN "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

CREATE INDEX "Preset_pokemonId_idx" ON "Preset"("pokemonId");

ALTER TABLE "Preset"
    ADD CONSTRAINT "Preset_pokemonId_fkey"
    FOREIGN KEY ("pokemonId") REFERENCES "PokemonCatalog"("id") ON DELETE SET NULL ON UPDATE CASCADE;