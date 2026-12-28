'use client';

import AccountSecurityDialog, { AccountActionError, readAccountResponse, type AccountProof } from '@/components/AccountSecurityDialog';
import { startAuthentication, startRegistration, type PublicKeyCredentialCreationOptionsJSON } from '@simplewebauthn/browser';
import { useConfirmation } from '@/components/ui/ConfirmationProvider';

import { useUiLanguage } from '@/components/LanguageProvider';
import { Button, Input, Panel, Select } from '@/components/ui/controls';
import { COUNTRY_CODES } from '@/lib/profile';
import { Fingerprint, Mail, Plus, Trash2, UserRound } from 'lucide-react';
import Image from 'next/image';
import Link from 'next/link';
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';

type Profile = { name: string | null; email: string; emailVerified: boolean; image: string | null; gender: string | null; country: string | null };
type Passkey = { id: string; name: string; createdAt: string; lastUsedAt: string | null };
const subscribe = () => () => {};
const supported = () => typeof PublicKeyCredential !== 'undefined' && window.isSecureContext;

export default function AccountProfile({ onEmailVerified }: { onEmailVerified: () => void }) {
  const { action } = useConfirmation();
  const { language } = useUiLanguage();
  const text = (zh: string, en: string) => language.startsWith('zh') ? zh : en;
  const canPasskey = useSyncExternalStore(subscribe, supported, () => false);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [keys, setKeys] = useState<Passkey[]>([]);
  const [busy, setBusy] = useState('');
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [loadFailed, setLoadFailed] = useState(false);
  const [reload, setReload] = useState(0);
  const [recentAuthUntil, setRecentAuthUntil] = useState(0);
  const [verificationSent, setVerificationSent] = useState(false);
  const [verificationCode, setVerificationCode] = useState('');
  const [keyName, setKeyName] = useState('');
  const countries = useMemo(() => {
    const names = new Intl.DisplayNames([language], { type: 'region' });
    return COUNTRY_CODES.map(code => ({ code, name: names.of(code) || code })).sort((a, b) => a.name.localeCompare(b.name, language));
  }, [language]);
  useEffect(() => {
    const controller = new AbortController();
    Promise.all(['/api/account/profile', '/api/account/passkeys'].map(async url => {
      const response = await fetch(url, { signal: controller.signal, cache: 'no-store' });
      if (!response.ok) throw new Error('load');
      return response.json();
    })).then(([data, passkeys]) => { setProfile(data.profile); setRecentAuthUntil(data.recentAuthUntil || 0); setKeys(passkeys.keys); setLoadFailed(false); }).catch(() => { if (!controller.signal.aborted) setLoadFailed(true); });
    return () => controller.abort();
  }, [reload]);
  async function request(url: string, method: string, body?: unknown) {
    const response = await fetch(url, { method, ...(body !== undefined ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}) });
    return readAccountResponse(response, language.startsWith('zh'));
  }
  async function run(action: string, work: () => Promise<void>) {
    if (busy) return;
    setBusy(action); setError(''); setMessage('');
    try { await work(); }
    catch (error) { setError((error as Error).message); }
    finally { setBusy(''); }
  }
  function describePasskeyError(failure: unknown) {
    const error = failure as { code?: string; name?: string; cause?: { name?: string } };
    const name = error?.cause?.name || error?.name;
    if (error?.code === 'ERROR_AUTHENTICATOR_PREVIOUSLY_REGISTERED' || name === 'InvalidStateError') {
      return text('此密码管理器里已有观隅的通行密钥。可以使用现有密钥，或选择另一处保存。', 'This password manager already has a Guanyu passkey. Use the existing one or save in another provider.');
    }
    if (name === 'SecurityError' || error?.code === 'ERROR_INVALID_RP_ID' || error?.code === 'ERROR_INVALID_DOMAIN') {
      return text('当前地址与通行密钥的站点配置不一致，请通过观隅的正式 HTTPS 登录地址重试。', 'The current address does not match the passkey site configuration. Retry from the official Guanyu HTTPS address.');
    }
    if (name === 'NotAllowedError' || name === 'AbortError') {
      return text('系统验证已取消或超时。请重试，并在提示出现后解锁设备。', 'The system prompt was cancelled or timed out. Try again and unlock your device when prompted.');
    }
    return text('设备或密码管理器未能完成验证。请确认已启用屏幕锁或换一个密码管理器重试。', 'Your device or password manager could not finish. Enable a screen lock or try another password manager.');
  }

  async function createPasskey(optionsJSON: PublicKeyCredentialCreationOptionsJSON) {
    let credential;
    try { credential = await startRegistration({ optionsJSON }); }
    catch (failure) { throw new AccountActionError(describePasskeyError(failure), 'PASSKEY_DEVICE_ERROR'); }
    const { key } = await request('/api/passkeys/verify', 'POST', { mode: 'register', response: credential, name: keyName.trim() || text('我的通行密钥', 'My passkey') });
    if (key?.id) setKeys(previous => [key, ...previous]);
    else setReload(value => value + 1);
    setKeyName('');
    setMessage(text('通行密钥已添加，下次可用设备解锁登录。', 'Passkey added. Next time, sign in with your device unlock.'));
  }

  async function registerWith(proof: AccountProof = {}) {
    const options = await request('/api/passkeys/options', 'POST', { mode: 'register', ...proof });
    await createPasskey(options);
  }

  async function verifyExistingPasskey() {
    const optionsJSON = await request('/api/passkeys/options', 'POST', { mode: 'enroll-auth' });
    let assertion;
    try { assertion = await startAuthentication({ optionsJSON }); }
    catch (failure) { throw new Error(describePasskeyError(failure)); }
    const registration = await request('/api/passkeys/verify', 'POST', { mode: 'enroll-auth', response: assertion });
    return () => createPasskey(registration);
  }

  function verifyEnrollment(opener: HTMLButtonElement) {
    return action(({ close, opener: returnFocus }) => <AccountSecurityDialog title={text('添加通行密钥', 'Add a passkey')}
      description={text('请验证一次身份，随后按设备提示创建新的通行密钥。', 'Verify your identity once, then follow your device’s instructions to create a passkey.')}
      submitLabel={text('验证并添加', 'Verify and add')} canUseEmail={profile?.emailVerified}
      verifyPasskey={keys.length ? verifyExistingPasskey : undefined}
      onSubmit={async proof => {
        const registration = await request('/api/passkeys/options', 'POST', { mode: 'register', ...proof });
        return () => createPasskey(registration);
      }} close={close} opener={returnFocus} />, opener);
  }

  async function addPasskey(opener: HTMLButtonElement) {
    if (busy) return;
    setError(''); setMessage('');
    if (Date.now() >= recentAuthUntil) { await verifyEnrollment(opener); return; }
    let needsVerification = false;
    await run('passkey', async () => {
      try { await registerWith(); }
      catch (failure) {
        if (!(failure instanceof AccountActionError && failure.code === 'RECENT_AUTH_REQUIRED')) throw failure;
        needsVerification = true;
      }
    });
    if (needsVerification) await verifyEnrollment(opener);
  }

  async function verifyEmail(proof: AccountProof = {}) {
    await request('/api/account/email', 'POST', { code: verificationCode, ...proof });
    setProfile(previous => previous && ({ ...previous, emailVerified: true }));
    setVerificationSent(false);
    setVerificationCode('');
    setMessage(text('邮箱已验证。', 'Email verified.'));
    onEmailVerified();
  }

  function continueEmailVerification(opener?: HTMLElement) {
    void action(({ close, opener: returnFocus }) => <AccountSecurityDialog title={text('验证邮箱', 'Verify email')}
      description={text('确认当前账号身份后，即可完成邮箱验证。', 'Confirm your account identity to finish verifying this email.')}
      submitLabel={text('完成邮箱验证', 'Verify email')}
      onSubmit={verifyEmail} close={close} opener={returnFocus} />, opener);
  }

  function removePasskey(key: Passkey, opener: HTMLButtonElement) {
    void action(({ close, opener: returnFocus }) => <AccountSecurityDialog title={text('移除通行密钥', 'Remove passkey')}
      description={text('移除后，将无法再使用「' + key.name + '」登录此账号。', 'After removal, “' + key.name + '” can no longer sign in to this account.')}
      submitLabel={text('移除通行密钥', 'Remove passkey')} danger canUseEmail={profile?.emailVerified} recent={Date.now() < recentAuthUntil}
      onSubmit={async proof => {
        await request('/api/account/passkeys', 'DELETE', { id: key.id, ...proof });
        setKeys(previous => previous.filter(item => item.id !== key.id));
        setMessage(text('通行密钥已移除。', 'Passkey removed.'));
      }} close={close} opener={returnFocus} />, opener);
  }

  function changeEmail(opener: HTMLButtonElement) {
    void action(({ close, opener: returnFocus }) => <AccountSecurityDialog title={text('更换登录邮箱', 'Change sign-in email')}
      description={text('请验证新邮箱。保存后，其他设备和浏览器扩展将退出登录。', 'Verify the new email address. Other devices and browser extensions will be signed out after saving.')}
      submitLabel={text('保存新邮箱', 'Save new email')} fields="new-email" canUseEmail={profile?.emailVerified}
      recent={Date.now() < recentAuthUntil}
      onSubmit={async (proof, { email, code }) => {
        await request('/api/account/email', 'PATCH', { email, code, ...proof });
        window.location.reload();
      }} close={close} opener={returnFocus} />, opener);
  }
  if (loadFailed) return <div role="alert" className="rounded-lg border border-[var(--color-border)] p-4 text-sm">{text('个人资料加载失败。', 'Could not load your profile.')} <Button variant="ghost" type="button"  onClick={() => setReload(reload + 1)}>{text('重试', 'Retry')}</Button></div>;
  if (!profile) return <p role="status" className="text-sm text-[var(--color-text-muted)]">{text('正在加载个人资料…', 'Loading your profile…')}</p>;
  return <section className="settings-form grid items-start gap-6 lg:grid-cols-2" aria-label={text('个人资料与登录方式', 'Profile and sign-in')}>
    <div className="space-y-5">
    <div className="flex items-center gap-3">
      {profile.image ? <Image unoptimized src={profile.image} alt={text('你的头像', 'Your avatar')} width={64} height={64} className="h-16 w-16 shrink-0 rounded-full object-cover" /> : <span className="grid h-16 w-16 shrink-0 place-items-center rounded-full bg-[var(--color-primary-soft)] text-[var(--color-primary)]"><UserRound size={28} aria-hidden="true" /></span>}
      <div className="min-w-0 flex-1">
        <h4 className="font-bold">{text('个人资料', 'Your profile')}</h4>
        <p className="mt-1 break-all text-xs text-[var(--color-text-muted)]">{profile.email}</p>
        <p className="mt-1 text-xs text-[var(--color-text-muted)]">
          {profile.emailVerified ? text('邮箱已验证', 'Email verified') : text('邮箱未验证', 'Email not verified')}
        </p>
        <div className="mt-2 flex flex-wrap items-center gap-3 text-xs text-[var(--color-link)]">
          <label className="ui-label ui-file-action cursor-pointer underline">{text('上传头像', 'Upload avatar')}<Input aria-label={text('上传头像', 'Upload avatar')} className="sr-only" type="file" accept="image/jpeg,image/png,image/webp" disabled={Boolean(busy)} onChange={event => { const file = event.target.files?.[0]; event.target.value = ''; if (file) void run('avatar', async () => { if (file.size > 2 * 1024 * 1024) throw new Error(text('图片不能超过 2 MB。', 'Image must be under 2 MB.')); const response = await fetch('/api/account/avatar', { method: 'POST', body: file }); const data = await response.json(); if (!response.ok) throw new Error(data.error); setProfile(previous => previous && ({ ...previous, image: data.image })); setMessage(text('头像已更新。', 'Avatar updated.')); }); }} /></label>
          {profile.image && <Button variant="ghost" type="button" disabled={Boolean(busy)} onClick={() => void run('avatar', async () => { await request('/api/account/avatar', 'DELETE'); setProfile(previous => previous && ({ ...previous, image: null })); setMessage(text('头像已移除。', 'Avatar removed.')); })}>{text('移除', 'Remove')}</Button>}
        </div>
        <p className="mt-1 text-xs text-[var(--color-text-muted)]">JPG / PNG / WebP · {text('最大 2 MB', 'up to 2 MB')}</p>
      </div>
    </div>
    {!profile.emailVerified && (
      <div className="space-y-3">
        <p className="text-sm text-[var(--color-text-muted)]">
          {text('验证邮箱后，可用验证码登录、找回密码并领取注册赠送点数。', 'Verify your email to sign in with a code, reset your password, and claim your signup credits.')}
        </p>
        <Button variant="secondary" disabled={Boolean(busy)} onClick={() => void run('verification-code', async () => {
          await request('/api/access/send-code', 'POST', { purpose: 'verify-email' });
          setVerificationSent(true);
          setMessage(text('验证码已发送，10 分钟内有效。', 'Code sent. It expires in 10 minutes.'));
        })}>
          {verificationSent ? text('重新发送验证码', 'Resend verification code') : text('发送邮箱验证码', 'Send verification code')}
        </Button>
        {verificationSent && (
          <form className="space-y-3" onSubmit={event => {
            event.preventDefault();
            const opener = (event.nativeEvent as SubmitEvent).submitter as HTMLElement | undefined;
            if (Date.now() >= recentAuthUntil) continueEmailVerification(opener);
            else void run('verify-email', async () => {
              try { await verifyEmail(); }
              catch (failure) {
                if (!(failure instanceof AccountActionError && failure.code === 'RECENT_AUTH_REQUIRED')) throw failure;
                continueEmailVerification(opener);
              }
            });
          }}>
            <label className="ui-label block">
              {text('邮箱验证码', 'Email verification code')}
              <Input className="mt-2 w-full" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" required maxLength={6} value={verificationCode} onChange={event => setVerificationCode(event.target.value.replace(/\D/g, ''))} />
            </label>
            <Button variant="primary" type="submit" busy={busy === 'verify-email'} disabled={Boolean(busy)}>{text('验证邮箱', 'Verify email')}</Button>
          </form>
        )}
      </div>
    )}
    <form className="space-y-4" onSubmit={event => { event.preventDefault(); void run('profile', async () => { const data = await request('/api/account/profile', 'PATCH', { name: profile.name || '', gender: profile.gender || '', country: profile.country || '' }); setProfile(data.profile); setMessage(text('个人资料已保存。', 'Profile saved.')); }); }}>
      <label className="ui-label block">{text('显示名称（选填）', 'Display name (optional)')}<Input className="mt-2 w-full" maxLength={60} autoComplete="nickname" value={profile.name || ''} onChange={event => setProfile({ ...profile, name: event.target.value })} /><span className="mt-1 block text-xs font-normal text-[var(--color-text-muted)]">{text('会显示在你参与的讨论中。', 'Shown when you join a discussion.')}</span></label>
      <div className="grid gap-4 sm:grid-cols-2">
        <label className="ui-label block">{text('性别（选填）', 'Gender (optional)')}<Select className="mt-2 w-full" value={profile.gender || ''} onChange={event => setProfile({ ...profile, gender: event.target.value })}>{[['', text('不填写', 'Not specified')], ['female', text('女', 'Female')], ['male', text('男', 'Male')], ['non_binary', text('非二元', 'Non-binary')], ['undisclosed', text('不愿透露', 'Prefer not to say')]].map(([value, label]) => <option key={value} value={value}>{label}</option>)}</Select></label>
        <label className="ui-label block">{text('国家或地区（选填）', 'Country or region (optional)')}<Select autoComplete="country" className="mt-2 w-full" value={profile.country || ''} onChange={event => setProfile({ ...profile, country: event.target.value })}><option value="">{text('不填写', 'Not specified')}</option>{countries.map(country => <option key={country.code} value={country.code}>{country.name}</option>)}</Select></label>
      </div>
      <p className="text-xs text-[var(--color-text-muted)]">{text('性别和地区仅保存在个人资料中，不会公开展示。', 'Gender and region are private and are not displayed publicly.')}</p>
      <Button variant="primary" type="submit" disabled={Boolean(busy)}>{busy === 'profile' ? text('保存中…', 'Saving…') : text('保存个人资料', 'Save profile')}</Button>
    </form>
    </div>
    <Panel>
      <h4 className="flex items-center gap-2 font-bold"><Fingerprint size={18} aria-hidden="true" />{text('通行密钥', 'Passkeys')}</h4>
      <p className="mt-2 text-sm leading-relaxed text-[var(--color-text-muted)]">{text('使用指纹、面容或设备解锁登录。密钥保存在你的设备或密码管理器中，观隅只保存公钥；无需提供生物特征。', 'Sign in with your fingerprint, face or device unlock. Your device or password manager keeps the key; Guanyu stores only the public key, never biometric data.')}</p>
      {keys.length ? <ul className="mt-3 divide-y divide-[var(--color-border)]">
        {keys.map(key => <li key={key.id} className="flex items-center justify-between gap-3 py-3">
          <div className="min-w-0">
            <p className="break-words text-sm font-semibold">{key.name}</p>
            <p className="mt-1 text-xs text-[var(--color-text-muted)]">{key.lastUsedAt ? text('最近使用：', 'Last used: ') + new Date(key.lastUsedAt).toLocaleDateString(language) : text('尚未用于登录', 'Not used to sign in yet')}</p>
          </div>
          <Button variant="danger-ghost" size="icon" disabled={Boolean(busy)} aria-label={text('移除 ' + key.name, 'Remove ' + key.name)} onClick={event => removePasskey(key, event.currentTarget)}>
            <Trash2 size={16} aria-hidden="true" />
          </Button>
        </li>)}
      </ul> : <p className="mt-3 text-sm text-[var(--color-text-muted)]">{text('还没有通行密钥。', 'No passkeys yet.')}</p>}
      {canPasskey ? <div className="mt-4 flex flex-wrap items-end gap-2">
        <label className="ui-label min-w-0 flex-1">{text('密钥名称（选填）', 'Passkey name (optional)')}<Input className="mt-2 w-full" value={keyName} maxLength={60} placeholder={text('例如：我的手机', 'For example: My phone')} onChange={event => setKeyName(event.target.value)} /></label>
        <Button variant="primary" onClick={event => void addPasskey(event.currentTarget)} disabled={Boolean(busy) || keys.length >= 10} busy={busy === 'passkey'}>
          <Plus size={16} aria-hidden="true" />{busy === 'passkey' ? text('等待设备确认…', 'Waiting for device…') : text('添加通行密钥', 'Add passkey')}
        </Button>
      </div> : <p className="mt-3 text-xs text-[var(--color-text-muted)]">{text('此浏览器暂不支持通行密钥，请在支持的浏览器中通过 HTTPS 打开本站。', 'Passkeys require a supported browser and HTTPS.')}</p>}
      <div className="mt-4 border-t border-[var(--color-border)] pt-3">
        <Button variant="secondary" disabled={Boolean(busy)} onClick={event => changeEmail(event.currentTarget)}><Mail size={16} aria-hidden="true" />{text('更换登录邮箱', 'Change sign-in email')}</Button>
      </div>
    </Panel>
    {profile.emailVerified && <p className="text-xs text-[var(--color-text-muted)] lg:col-span-full">{text('没有设置过密码？可以通过', 'No password yet? Use ')}<Link className="text-[var(--color-link)] underline" href="/forgot-password">{text('邮箱找回／设置密码', 'email recovery to set one')}</Link>。</p>}
    {error && <p role="alert" className="rounded-lg bg-[var(--color-surface-muted)] p-3 text-sm text-[var(--color-danger)] lg:col-span-full">{error}</p>}
    {message && <p role="status" className="rounded-lg bg-[var(--color-primary-soft)] p-3 text-sm text-[var(--color-on-primary-soft)] lg:col-span-full">{message}</p>}
  </section>;
}
