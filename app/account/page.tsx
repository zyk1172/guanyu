import AccountWorkspace from './AccountWorkspace';
import { requirePageAccount } from '@/lib/page-auth';
import { prisma } from '@/lib/prisma';
import { ensureRuntimeSchema } from '@/lib/db-bootstrap';

export default async function AccountPage() {
  const { user, isSuperAdmin } = await requirePageAccount();
  await ensureRuntimeSchema();
  const { reportEmailEnabled } = await prisma.user.findUniqueOrThrow({
    where: { id: user.id },
    select: { reportEmailEnabled: true },
  });
  return (
    <AccountWorkspace
      key={user.id}
      account={{ id: user.id, email: user.email, emailVerified: user.emailVerified }}
      isSuperAdmin={isSuperAdmin}
      reportEmailEnabled={reportEmailEnabled}
      supportEmail={process.env.GUANYU_SUPPORT_EMAIL?.trim()}
    />
  );
}
