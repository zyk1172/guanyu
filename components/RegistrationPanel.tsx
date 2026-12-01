'use client';

import { useUiLanguage } from '@/components/LanguageProvider';
import LanguageSwitcher from '@/components/LanguageSwitcher';
import PasskeySignInButton from '@/components/PasskeySignInButton';
import { Button, Input, Panel } from '@/components/ui/controls';
import Image from 'next/image';
import Link from 'next/link';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';

function RegistrationVerification({ email, validateEmail, disabled, onSending }: {
  email: string;
  validateEmail: () => boolean;
  disabled: boolean;
  onSending: (value: boolean) => void;
}) {
  const { language, t } = useUiLanguage();
  const zh = language.startsWith('zh');
  const [challenge, setChallenge] = useState<{ challengeId: string; image: string } | null>(null);
  const [answer, setAnswer] = useState('');
  const [loadingCaptcha, setLoadingCaptcha] = useState(true);
  const [proof, setProof] = useState<{ email: string; token: string } | null>(null);
  const [showEmail, setShowEmail] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const normalizedEmail = email.trim().toLowerCase();
  const captchaProof = proof?.email === normalizedEmail ? proof.token : '';

  const refreshCaptcha = useCallback(async (signal?: AbortSignal) => {
    try {
      const response = await fetch('/api/captcha', { cache: 'no-store', signal });
      if (!response.ok) throw new Error('CAPTCHA request failed');
      const data = await response.json();
      if (signal?.aborted) return;
      setChallenge(data);
      setAnswer('');
    } catch {
      if (!signal?.aborted) setError(t('auth.captchaLoadFailed'));
    } finally {
      if (!signal?.aborted) setLoadingCaptcha(false);
    }
  }, [t]);

  useEffect(() => {
    const controller = new AbortController();
    void refreshCaptcha(controller.signal);
    return () => controller.abort();
  }, [refreshCaptcha]);

  function reloadCaptcha() {
    setProof(null);
    setError('');
    setLoadingCaptcha(true);
    void refreshCaptcha();
  }

  async function sendCode() {
    if (!validateEmail() || !challenge || !answer || sending || loadingCaptcha) return;
    setError('');
    setSending(true);
    onSending(true);
    try {
      const response = await fetch('/api/register/send-code', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: normalizedEmail, captchaId: challenge.challengeId, captchaAnswer: answer }),
      });
      const data = await response.json();
      if (!response.ok) {
        setError(zh ? data.error : t('auth.codeSendFailed'));
        await refreshCaptcha();
        return;
      }
      setProof({ email: normalizedEmail, token: data.captchaProof });
      setAnswer('');
      setChallenge(null);
    } catch {
      setError(t('auth.codeSendFailed'));
    } finally {
      setSending(false);
      onSending(false);
    }
  }

  return (
    <div className="space-y-3">
      {captchaProof ? (
        <div className="flex flex-wrap items-center gap-2">
          <Input type="hidden" name="captchaProof" value={captchaProof} />
          <p role="status" className="text-sm text-[var(--color-text-muted)]">{zh ? '图形验证码已通过' : 'Image verification passed'}</p>
          <Button variant="ghost" onClick={reloadCaptcha} disabled={disabled}>{zh ? '重新验证' : 'Verify again'}</Button>
        </div>
      ) : (
        <div>
          <label className="ui-label block" htmlFor="register-captcha">{t('auth.captcha')}</label>
          {challenge && <Input type="hidden" name="captchaId" value={challenge.challengeId} />}
          <div className="mt-2 flex items-stretch gap-2">
            <Input id="register-captcha" name="captchaAnswer" value={answer} onChange={event => setAnswer(event.target.value)} required maxLength={6} autoCapitalize="characters" autoComplete="off" spellCheck={false} className="min-w-0 flex-1" />
            <Button variant="secondary" onClick={reloadCaptcha} className="captcha-button" aria-label={t('auth.refreshCaptcha')} disabled={disabled || sending || loadingCaptcha}>
              {challenge ? (
                // The CAPTCHA is a short-lived data URL.
                // eslint-disable-next-line @next/next/no-img-element
                <img src={challenge.image} alt={t('auth.captcha')} width={158} height={44} className="block h-full w-full object-contain" />
              ) : loadingCaptcha ? (zh ? '加载中…' : 'Loading…') : t('auth.refresh')}
            </Button>
          </div>
        </div>
      )}
      <Button variant="secondary" aria-expanded={showEmail} aria-controls={showEmail ? 'registration-email-verification' : undefined} onClick={() => setShowEmail(!showEmail)}>
        {showEmail ? (zh ? '收起邮箱验证' : 'Hide email verification') : (zh ? '现在验证邮箱（可选）' : 'Verify email now (optional)')}
      </Button>
      {showEmail && (
        <div id="registration-email-verification" className="space-y-3">
          <p className="text-sm text-[var(--color-text-muted)]">
            {zh ? '填写图形验证码后可以发送邮件。邮箱验证码可以留空，注册后再验证邮箱。' : 'Complete the image verification to request an email. You can leave the email code blank and verify after registering.'}
          </p>
          {captchaProof ? (
            <p role="status" className="text-sm text-[var(--color-text-muted)]">
              {zh ? '如果该邮箱可用于注册，请查收验证码。验证码 10 分钟内有效。' : 'If this email can be used to register, check your inbox for a code. It expires in 10 minutes.'}
            </p>
          ) : (
            <Button variant="secondary" onClick={() => void sendCode()} disabled={disabled || !challenge || !answer || loadingCaptcha} busy={sending}>{t('auth.sendCode')}</Button>
          )}
          <label className="ui-label block">
            {t('auth.emailCode')}
            <Input key={normalizedEmail} name="emailCode" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} className="mt-2 w-full" />
          </label>
        </div>
      )}
      {error && <p role="alert" className="text-sm text-[var(--color-danger)]">{error}</p>}
    </div>
  );
}

export default function RegistrationPanel({ returnHome }: { returnHome: boolean }) {
  const { language, t } = useUiLanguage();
  const isChinese = language.startsWith('zh');
  const text = (zh: string, en: string) => isChinese ? zh : en;
  const [email, setEmail] = useState('');
  const [sendingCode, setSendingCode] = useState(false);
  const [busy, setBusy] = useState(false);
  const [passkeyBusy, setPasskeyBusy] = useState(false);
  const [error, setError] = useState('');
  const emailInput = useRef<HTMLInputElement>(null);
  const callbackQuery = returnHome ? '&callbackUrl=/' : '';
  const loginHref = returnHome ? '/login?callbackUrl=/' : '/login';

  async function register(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (sendingCode || passkeyBusy) return;
    const fields = Object.fromEntries(new FormData(event.currentTarget));
    if (fields.password !== fields.confirmPassword) {
      setError(t('auth.passwordMismatch'));
      event.currentTarget.querySelector<HTMLInputElement>('[name="confirmPassword"]')?.focus();
      return;
    }
    setBusy(true);
    setError('');
    try {
      const response = await fetch('/api/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(fields),
      });
      const data = await response.json();
      if (response.ok) {
        window.location.assign(returnHome ? '/' : data.url);
        return;
      }
      setError(text(data.error, 'Unable to create your account. Check your details or sign in if you already have an account.'));
    } catch {
      setError(text('暂时无法注册，请稍后重试。', 'Registration is temporarily unavailable. Please try again.'));
    }
    setBusy(false);
  }

  return (
    <main className="auth-page relative flex min-h-screen items-center justify-center px-4 py-16">
      <div className="absolute right-4 top-4"><LanguageSwitcher variant="auth" /></div>
      <Panel as="div" className="settings-form w-full max-w-md">
        <Link href="/" aria-label={text('返回首页', 'Home')}><Image src="/guanyu-icon.png" alt="观隅 Guanyu" width={44} height={44} className="mb-6 rounded-xl" priority /></Link>
        <h1 className="font-bold text-[var(--color-text)]">{text('注册观隅', 'Create your Guanyu account')}</h1>
        <p className="mt-2 text-sm leading-relaxed text-[var(--color-text-muted)]">
          {text('注册成功后自动登录。邮箱可以现在验证，也可以稍后在个人资料中验证。', 'You’ll be signed in after registering. Verify your email now or later in your profile.')}
        </p>
        <form className="mt-5 space-y-4" action="/api/register" method="post" onSubmit={register}>
          <label className="ui-label block">
            {text('邮箱', 'Email')}
            <Input ref={emailInput} name="email" type="email" autoComplete="email" readOnly={sendingCode} required maxLength={254} value={email} onChange={event => setEmail(event.target.value)} className="mt-2 w-full" />
          </label>
          <label className="ui-label block">
            {text('昵称', 'Nickname')}
            <Input name="name" autoComplete="nickname" required maxLength={60} className="mt-2 w-full" />
          </label>
          <label className="ui-label block">
            {text('密码', 'Password')}
            <Input name="password" type="password" autoComplete="new-password" required minLength={8} maxLength={1024} aria-describedby="register-password-hint" className="mt-2 w-full" />
          </label>
          <p id="register-password-hint" className="text-sm text-[var(--color-text-muted)]">
            {text('至少 8 个字符。', 'Use at least 8 characters.')}
          </p>
          <label className="ui-label block">
            {t('auth.confirmPassword')}
            <Input name="confirmPassword" type="password" autoComplete="new-password" required minLength={8} maxLength={1024} className="mt-2 w-full" />
          </label>
          <RegistrationVerification email={email} validateEmail={() => emailInput.current?.reportValidity() ?? false} disabled={busy || passkeyBusy} onSending={setSendingCode} />
          {error && <p role="alert" className="text-sm text-[var(--color-danger)]">{error}</p>}
          <Button variant="primary" type="submit" busy={busy} disabled={passkeyBusy || sendingCode} className="w-full">
            {busy ? text('正在创建…', 'Creating account…') : text('创建账号', 'Create account')}
          </Button>
        </form>
        <div className="mt-5 space-y-3 border-t border-[var(--color-border)] pt-4 text-sm text-[var(--color-text-muted)]">
          <p>{text('已有账号？', 'Already have an account?')}</p>
          <div className="flex flex-wrap gap-x-4 gap-y-2">
            <Link href={`/login?method=password${callbackQuery}`} className="text-[var(--color-link)] underline">{text('使用密码登录', 'Sign in with a password')}</Link>
            <Link href={loginHref} className="text-[var(--color-link)] underline">{t('auth.emailCodeLogin')}</Link>
          </div>
          <PasskeySignInButton returnHome={returnHome} disabled={busy || sendingCode} variant="secondary" onBusyChange={setPasskeyBusy} />
        </div>
        <div className="mt-6 border-t border-[var(--color-border)] pt-4 text-xs leading-relaxed text-[var(--color-text-muted)]">
          <Link href="/demo" className="text-[var(--color-link)] underline">{text('先看示例报告', 'Explore a sample report')}</Link>
          {text('，无需登录。', ', no sign-in needed.')}
        </div>
      </Panel>
    </main>
  );
}
