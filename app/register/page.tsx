import RegistrationPanel from '@/components/RegistrationPanel';

export default async function RegisterPage({ searchParams }: PageProps<'/register'>) {
  const { callbackUrl } = await searchParams;
  return <RegistrationPanel returnHome={callbackUrl === '/'} />;
}
