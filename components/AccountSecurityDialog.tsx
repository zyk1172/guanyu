'use client';

import { useUiLanguage } from '@/components/LanguageProvider';
import Dialog from '@/components/ui/Dialog';
import { Button, Input } from '@/components/ui/controls';
import { useRef, useState } from 'react';

type Method = 'recent' | 'passkey' | 'email' | 'password';
export type AccountProof = { password?: string; emailCode?: string };
export type AccountSecurityFields = { email: string; code: string; newPassword: string; confirmPassword: string };

export class AccountActionError extends Error {
  constructor(message: string, public code?: string) { super(message); }
}

export async function readAccountResponse(response: Response, zh: boolean) {
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const messages: Record<string, string> = {
      PASSKEY_ORIGIN_MISMATCH: 'Use the official Guanyu sign-in address to manage passkeys.',
      PASSKEY_REGISTRATION_REJECTED: 'Guanyu could not verify the new passkey. Start the setup again.',
      RECENT_AUTH_REQUIRED: 'Verify your identity to continue.',
      IDENTITY_VERIFICATION_FAILED: 'Identity verification failed. Check your details and try again.',
    };
    const defaultMessage = zh ? '操作未完成，请检查输入后重试。' : 'The action could not be completed. Check your details and try again.';
    throw new AccountActionError(zh && typeof data.error === 'string' ? data.error : messages[data.code] || defaultMessage, data.code);
  }
  return data;
}

export default function AccountSecurityDialog({
  title, description, submitLabel, canUseEmail, recent, danger, fields, verifyPasskey, onSubmit, close, opener,
}: {
  title: string;
  description: string;
  submitLabel: string;
  canUseEmail?: boolean;
  recent?: boolean;
  danger?: boolean;
  fields?: 'new-email' | 'new-password';
  verifyPasskey?: () => Promise<() => Promise<void>>;
  onSubmit: (proof: AccountProof, fields: AccountSecurityFields) => Promise<void | (() => Promise<void>)>;
  close: () => void;
  opener: HTMLElement | null;
}) {
  const { language } = useUiLanguage();
  const zh = language.startsWith('zh');
  const [method, setMethod] = useState<Method>(recent ? 'recent' : verifyPasskey ? 'passkey' : canUseEmail ? 'email' : 'password');
  const [newEmail, setNewEmail] = useState('');
  const [sent, setSent] = useState({ current: false, next: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [continuation, setContinuation] = useState<(() => Promise<void>) | null>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const firstField = useRef<HTMLInputElement>(null);
  const pending = useRef(false);
  async function run(work: () => Promise<void>) {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setError('');
    try { await work(); }
    catch (failure) {
      if (failure instanceof AccountActionError && failure.code === 'RECENT_AUTH_REQUIRED') {
        setMethod(verifyPasskey ? 'passkey' : canUseEmail ? 'email' : 'password');
      }
      setError(failure instanceof Error ? failure.message : (zh ? '操作失败。' : 'The action failed.'));
    } finally { pending.current = false; setBusy(false); }
  }
  async function sendCode(next: boolean) {
    const result = await fetch('/api/access/send-code', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(next ? { purpose: 'new-email', email: newEmail } : { purpose: 'current-email' }),
    });
    await readAccountResponse(result, zh);
    setSent(previous => next ? { ...previous, next: newEmail } : { ...previous, current: true });
  }
  const methods = [
    ...(verifyPasskey ? [{ id: 'passkey', name: zh ? '通行密钥' : 'Passkey' } as const] : []),
    ...(canUseEmail ? [{ id: 'email', name: zh ? '邮箱验证码' : 'Email code' } as const] : []),
    { id: 'password', name: zh ? '当前密码' : 'Current password' } as const,
  ];
  const actionLabel = continuation ? (zh ? '继续创建通行密钥' : 'Continue creating passkey')
    : method === 'passkey' ? (zh ? '用通行密钥验证' : 'Verify with a passkey') : submitLabel;

  return <Dialog open title={title} description={description} closeLabel={zh ? '关闭' : 'Close'}
    role={danger ? 'alertdialog' : 'dialog'} returnFocus={opener} initialFocus={danger ? cancel : firstField}
    onClose={() => { if (!pending.current) close(); }}>
    <form aria-busy={busy} className="space-y-4" onSubmit={event => {
      event.preventDefault();
      const data = new FormData(event.currentTarget);
      void run(async () => {
        if (continuation) {
          try { await continuation(); }
          catch (failure) {
            if (!(failure instanceof AccountActionError && failure.code === 'PASSKEY_DEVICE_ERROR')) setContinuation(null);
            throw failure;
          }
        } else if (method === 'passkey' && verifyPasskey) {
          const next = await verifyPasskey();
          setContinuation(() => next);
          return;
        } else {
          const next = await onSubmit({
            ...(method === 'password' ? { password: String(data.get('password') || '') } : {}),
            ...(method === 'email' ? { emailCode: String(data.get('emailCode') || '') } : {}),
          }, {
            email: newEmail,
            code: String(data.get('newCode') || ''),
            newPassword: String(data.get('newPassword') || ''),
            confirmPassword: String(data.get('confirmPassword') || ''),
          });
          if (next) {
            setContinuation(() => next);
            return;
          }
        }
        close();
      });
    }}>
      {!continuation && method !== 'recent' && methods.length > 1 && <div className="flex flex-wrap gap-2" role="group" aria-label={zh ? '验证方式' : 'Verification method'}>
        {methods.map(choice => <Button key={choice.id} variant="choice" aria-pressed={method === choice.id} disabled={busy}
          onClick={() => { setMethod(choice.id); setError(''); }}>{choice.name}</Button>)}
      </div>}
      {continuation && <p role="status" className="text-sm text-[var(--color-text-muted)]">{zh ? '身份已验证。继续后会打开设备的通行密钥创建面板。' : 'Identity verified. Continue to open your device’s passkey creation prompt.'}</p>}
      {!continuation && method === 'email' && <div className="space-y-2">
        <Button variant="secondary" disabled={busy} onClick={() => void run(() => sendCode(false))}>{sent.current ? (zh ? '重发当前邮箱验证码' : 'Resend current email code') : (zh ? '发送当前邮箱验证码' : 'Send current email code')}</Button>
        {sent.current && <p role="status" className="text-sm text-[var(--color-text-muted)]">{zh ? '已发送，10 分钟内有效。' : 'Sent. The code expires in 10 minutes.'}</p>}
        <label className="ui-prompt-field"><span className="ui-field-label">{zh ? '当前邮箱验证码' : 'Current email code'}</span><Input ref={firstField} name="emailCode" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} required /></label>
      </div>}
      {!continuation && method === 'password' && <label className="ui-prompt-field"><span className="ui-field-label">{zh ? '当前密码' : 'Current password'}</span><Input ref={firstField} name="password" type="password" autoComplete="current-password" maxLength={1024} required /></label>}
      {fields === 'new-email' && <div className="space-y-2">
        <label className="ui-prompt-field"><span className="ui-field-label">{zh ? '新邮箱地址' : 'New email address'}</span><Input ref={method === 'recent' ? firstField : undefined} type="email" autoComplete="email" maxLength={254} required value={newEmail} onChange={event => setNewEmail(event.target.value)} /></label>
        <Button variant="secondary" disabled={busy || !newEmail.trim()} onClick={() => void run(() => sendCode(true))}>{sent.next && sent.next === newEmail ? (zh ? '重发新邮箱验证码' : 'Resend new email code') : (zh ? '发送新邮箱验证码' : 'Send new email code')}</Button>
        {sent.next === newEmail && sent.next && <p role="status" className="text-sm text-[var(--color-text-muted)]">{zh ? '验证码已发至新邮箱，用于确认归属。' : 'Code sent to verify the new email address.'}</p>}
        <label className="ui-prompt-field"><span className="ui-field-label">{zh ? '新邮箱验证码' : 'New email code'}</span><Input key={newEmail} name="newCode" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} required /></label>
      </div>}
      {fields === 'new-password' && <div className="space-y-3">
        <label className="ui-prompt-field"><span className="ui-field-label">{zh ? '新密码' : 'New password'}</span><Input name="newPassword" type="password" autoComplete="new-password" minLength={8} maxLength={1024} required /></label>
        <label className="ui-prompt-field"><span className="ui-field-label">{zh ? '确认新密码' : 'Confirm new password'}</span><Input name="confirmPassword" type="password" autoComplete="new-password" minLength={8} maxLength={1024} required /></label>
      </div>}
      {error && <p role="alert" className="text-sm text-[var(--color-danger)]">{error}</p>}
      <div className="ui-dialog-actions">
        <Button ref={cancel} variant="secondary" disabled={busy} onClick={close}>{zh ? '取消' : 'Cancel'}</Button>
        <Button type="submit" variant={danger ? 'danger' : 'primary'} disabled={busy} busy={busy}>{busy ? (zh ? '处理中…' : 'Working…') : actionLabel}</Button>
      </div>
    </form>
  </Dialog>;
}
