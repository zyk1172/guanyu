import PurchaseInfo from '@/components/PurchaseInfo';

export const metadata = { title: '隐私政策', alternates: { canonical: '/privacy' } };

export default function PrivacyPage() {
  return <PurchaseInfo page="privacy" supportEmail={process.env.GUANYU_SUPPORT_EMAIL?.trim()} />;
}
