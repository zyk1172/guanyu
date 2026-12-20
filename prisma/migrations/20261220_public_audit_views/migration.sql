CREATE TABLE "AuditPublicView" (
    "id" BIGSERIAL PRIMARY KEY,
    "auditId" TEXT NOT NULL REFERENCES "Audit"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX "AuditPublicView_createdAt_auditId_idx" ON "AuditPublicView"("createdAt", "auditId");
CREATE INDEX "AuditPublicView_auditId_idx" ON "AuditPublicView"("auditId");
