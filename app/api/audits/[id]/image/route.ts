import { getSuperAdminStatus } from '@/lib/admin';
import { ensureAuditImage } from '@/lib/audit-image';
import { getCurrentUser } from '@/lib/auth';
import { prisma } from '@/lib/prisma';

export const runtime = 'nodejs';
export const maxDuration = 30;

const headers = {
  'Cache-Control': 'private, no-store',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'X-Content-Type-Options': 'nosniff',
};

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const audit = await prisma.audit.findUnique({
    where: { id }, select: { id: true, userId: true, isPublic: true, auditResultJson: true },
  });
  const missing = () => new Response(null, { status: 404, headers });
  if (!audit) return missing();
  if (!audit.isPublic) {
    const user = await getCurrentUser(request);
    if (!user || (user.id !== audit.userId && !await getSuperAdminStatus(user.id))) return missing();
  }
  const photo = await ensureAuditImage(audit);
  if (photo === 'pending') return new Response(null, { status: 202, headers: { ...headers, 'Retry-After': '2' } });
  if (!photo) return new Response(null, { status: 204, headers });
  // Anonymous access may have changed during a slow download.
  if (audit.isPublic && !await prisma.audit.count({ where: { id, isPublic: true } })) return missing();
  return new Response(new Uint8Array(photo), { headers: { ...headers, 'Content-Type': 'image/jpeg' } });
}
