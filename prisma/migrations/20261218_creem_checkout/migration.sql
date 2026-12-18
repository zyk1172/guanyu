ALTER TABLE "PurchaseOrder"
    ADD COLUMN "creemProductId" TEXT,
    ADD COLUMN "creemCheckoutMode" TEXT,
    ADD COLUMN "creemCheckoutId" TEXT;

CREATE UNIQUE INDEX "PurchaseOrder_creemCheckoutId_key" ON "PurchaseOrder"("creemCheckoutId");
