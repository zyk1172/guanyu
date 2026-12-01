'use client';

import { useUiLanguage } from '@/components/LanguageProvider';
import { Button, type ButtonVariant } from '@/components/ui/controls';
import { Fingerprint } from 'lucide-react';
import { useState, useSyncExternalStore } from 'react';

const subscribe = () => () => {};
const supported = () => typeof PublicKeyCredential !== 'undefined' && window.isSecureContext;

export default function PasskeySignInButton({ returnHome, disabled, variant = 'primary', onBusyChange }: {
  returnHome: boolean;
  disabled?: boolean;
  variant?: ButtonVariant;
  onBusyChange?: (busy: boolean) => void;
}) {
  const { language } = useUiLanguage();
  const zh = language.startsWith('zh');
  const canPasskey = useSyncExternalStore(subscribe, supported, () => false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  async function post(url: string, body: unknown) {
    const response = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    if (!response.ok) throw new Error('Passkey request failed');
    return response.json();
  }

  async function signIn() {
    setBusy(true);
    onBusyChange?.(true);
    setFailed(false);
    try {
      const { startAuthentication } = await import('@simplewebauthn/browser');
      const optionsJSON = await post('/api/passkeys/options', { mode: 'login' });
      const assertion = await startAuthentication({ optionsJSON });
      const { url } = await post('/api/passkeys/verify', { mode: 'login', response: assertion });
      window.location.assign(returnHome ? '/' : url);
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
      onBusyChange?.(false);
    }
  }

  if (!canPasskey) return null;
  return (
    <>
      <Button variant={variant} busy={busy} disabled={disabled} onClick={() => void signIn()} className="w-full">
        <Fingerprint aria-hidden="true" />
        {zh ? '使用通行密钥登录' : 'Sign in with a passkey'}
      </Button>
      {failed && <p role="alert" className="mt-2 text-sm text-[var(--color-danger)]">
        {zh ? '通行密钥登录未完成。可以重试，或使用邮箱登录。' : 'Passkey sign-in did not finish. Try again or sign in with email.'}
      </p>}
    </>
  );
}
