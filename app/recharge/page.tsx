import RechargeWorkspace from '@/components/RechargeWorkspace';
import { requirePageAccount } from '@/lib/page-auth';

export const metadata = { robots: { index: false, follow: false } };

export default async function RechargePage() {
  const { user } = await requirePageAccount();
  return <RechargeWorkspace key={user.id} />;
}
