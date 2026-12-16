import PurchaseInfo from '@/components/PurchaseInfo';

export const metadata = { title: '服务条款', alternates: { canonical: '/terms' } };

export default function TermsPage() {
  return <PurchaseInfo page="terms" supportEmail={process.env.GUANYU_SUPPORT_EMAIL?.trim()} />;
}
