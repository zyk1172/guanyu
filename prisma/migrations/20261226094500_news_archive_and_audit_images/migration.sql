CREATE TABLE "NewsHeadlineHistory" (
    "feedKey" TEXT NOT NULL,
    "articleKey" TEXT NOT NULL,
    "headline" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "summary" TEXT NOT NULL,
    "postedAt" TIMESTAMP(3) NOT NULL,
    "observedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "NewsHeadlineHistory_pkey" PRIMARY KEY ("feedKey", "articleKey")
);
CREATE INDEX "NewsHeadlineHistory_articleKey_idx" ON "NewsHeadlineHistory"("articleKey");
CREATE INDEX "NewsHeadlineHistory_postedAt_idx" ON "NewsHeadlineHistory"("postedAt");

CREATE TABLE "AuditImage" (
    "auditId" TEXT NOT NULL,
    "jpeg" BYTEA,
    "digest" TEXT,
    "retryAfter" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "AuditImage_pkey" PRIMARY KEY ("auditId"),
    CONSTRAINT "AuditImage_auditId_fkey" FOREIGN KEY ("auditId") REFERENCES "Audit"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
