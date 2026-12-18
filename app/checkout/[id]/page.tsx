import SecureCheckout from '@/components/SecureCheckout';

export const metadata = { robots: { index: false, follow: false } };

export default async function CheckoutPage({ params, searchParams }: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ creem_return?: string | string[] }>;
}) {
  const [{ id }, query] = await Promise.all([params, searchParams]);
  return <SecureCheckout key={id} id={id} returnedFromCreem={query.creem_return === '1'} />;
}
