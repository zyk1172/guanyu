import AccessPanel from '@/components/AccessPanel';

export default async function LoginPage({ searchParams }: PageProps<'/login'>) {
  const { callbackUrl, method } = await searchParams;
  return <AccessPanel returnHome={callbackUrl === '/'} initialMode={method === 'password' ? 'password' : 'email'} />;
}
