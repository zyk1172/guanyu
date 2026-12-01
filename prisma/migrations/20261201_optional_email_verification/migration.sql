BEGIN;
-- Keep email sign-in and recovery available for accounts created before this migration.
ALTER TABLE "User" ADD COLUMN "emailVerified" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "User" ALTER COLUMN "emailVerified" SET DEFAULT false;
COMMIT;
