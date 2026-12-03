-- CreateTable
CREATE TABLE "Session" (
    "id" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "lastSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Session_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Session_tokenHash_key" ON "Session"("tokenHash");

-- CreateIndex
CREATE INDEX "Session_expiresAt_idx" ON "Session"("expiresAt");

-- Backfill: cada Member precisa de uma Session correspondente (Member.userId é
-- o id da sessão). Membros legados recebem uma sessão já expirada e sem token
-- conhecido — não podem ser reutilizados e serão removidos na limpeza.
INSERT INTO "Session" ("id", "tokenHash", "createdAt", "expiresAt", "lastSeenAt")
SELECT
    m."userId",
    md5('legacy:' || m."userId"),
    m."joinedAt",
    m."joinedAt",
    m."joinedAt"
FROM "Member" m
WHERE NOT EXISTS (SELECT 1 FROM "Session" s WHERE s."id" = m."userId");

-- AddForeignKey
ALTER TABLE "Member" ADD CONSTRAINT "Member_userId_fkey" FOREIGN KEY ("userId") REFERENCES "Session"("id") ON DELETE CASCADE ON UPDATE CASCADE;
