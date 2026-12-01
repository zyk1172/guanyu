import AccessPanel from '@/components/AccessPanel';

export default async function LoginPage({ searchParams }: PageProps<'/login'>) {
  const { callbackUrl } = await searchParams;
  return <AccessPanel returnHome={callbackUrl === '/'} />;
}
