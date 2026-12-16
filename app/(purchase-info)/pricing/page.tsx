import PurchaseInfo from '@/components/PurchaseInfo';
import { PRODUCT_CATALOG } from '@/lib/product-catalog';

export const metadata = { title: '套餐价格', alternates: { canonical: '/pricing' } };

export default function PricingPage() {
  return <PurchaseInfo page="pricing" products={Object.values(PRODUCT_CATALOG)} supportEmail={process.env.GUANYU_SUPPORT_EMAIL?.trim()} />;
}
