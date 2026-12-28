CREATE TABLE "NewsPushMaterial" (
    "cacheId" TEXT NOT NULL,
    "content" TEXT,
    "jpeg" BYTEA,

    CONSTRAINT "NewsPushMaterial_pkey" PRIMARY KEY ("cacheId")
);

ALTER TABLE "NewsPushMaterial" ADD CONSTRAINT "NewsPushMaterial_cacheId_fkey"
    FOREIGN KEY ("cacheId") REFERENCES "NewsSearchCache"("id") ON DELETE CASCADE ON UPDATE CASCADE;
