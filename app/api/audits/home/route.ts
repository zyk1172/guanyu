import { prisma } from '@/lib/prisma';

const limit = 4;
const week = 7 * 86400_000;
const reportFields = { id: true, title: true, newsSummary: true, createdAt: true } as const;

export async function GET() {
  const now = new Date();
  const since = new Date(now.getTime() - week);
  try {
    const [latest, hot] = await Promise.all([
      prisma.audit.findMany({
        where: { isPublic: true },
        select: reportFields,
        orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
        take: limit,
      }),
      prisma.$queryRaw<Array<{ id: string; title: string; newsSummary: string; createdAt: Date; recentViews: number }>>`
        SELECT a."id", a."title", a."newsSummary", a."createdAt", COUNT(*)::integer AS "recentViews"
        FROM "AuditPublicView" v
        JOIN "Audit" a ON a."id" = v."auditId"
        WHERE a."isPublic" = true AND v."createdAt" >= ${since} AND v."createdAt" <= ${now}
        GROUP BY a."id"
        ORDER BY "recentViews" DESC, a."createdAt" DESC, a."id" ASC
        LIMIT ${limit}
      `,
    ]);
    return Response.json({ latest, hot }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    console.error('[home-audits]', error instanceof Error ? error.name : 'unknown');
    return Response.json({ error: '暂时无法读取公开报告。' }, { status: 503 });
  }
}
