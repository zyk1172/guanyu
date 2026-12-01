'use client';

import { useUiLanguage } from '@/components/LanguageProvider';
import LanguageSwitcher from '@/components/LanguageSwitcher';
import { Button, Input, Panel } from '@/components/ui/controls';
import Image from 'next/image';
import Link from 'next/link';
import { useState, type FormEvent } from 'react';

export default function RegistrationPanel({ returnHome }: { returnHome: boolean }) {
  const { language } = useUiLanguage();
  const isChinese = language.startsWith('zh');
  const text = (zh: string, en: string) => isChinese ? zh : en;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function register(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = Object.fromEntries(new FormData(event.currentTarget));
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
          {text('注册成功后自动登录。邮箱可稍后在个人资料中验证。', 'You can sign in right away and verify your email later in your profile.')}
        </p>
        <form className="mt-5 space-y-4" action="/api/register" method="post" onSubmit={register}>
          <label className="ui-label block">
            {text('邮箱', 'Email')}
            <Input name="email" type="email" autoComplete="email" required maxLength={254} className="mt-2 w-full" />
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
          {error && <p role="alert" className="text-sm text-[var(--color-danger)]">{error}</p>}
          <Button variant="primary" type="submit" busy={busy} className="w-full">
            {busy ? text('正在创建…', 'Creating account…') : text('创建账号', 'Create account')}
          </Button>
        </form>
        <p className="mt-5 text-sm text-[var(--color-text-muted)]">
          {text('已有账号？', 'Already have an account? ')}
          <Link href={returnHome ? '/login?callbackUrl=/' : '/login'} className="text-[var(--color-link)] underline">{text('登录', 'Sign in')}</Link>
        </p>
      </Panel>
    </main>
  );
}
