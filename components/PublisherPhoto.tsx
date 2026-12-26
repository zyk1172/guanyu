'use client';

import { useEffect, useState } from 'react';
import { publisherArt } from '@/lib/publisher-art';

export default function PublisherPhoto({ className, source, src, auditId }: {
  className: string; source: string; src?: string; auditId?: string;
}) {
  const art = publisherArt(source);
  const [saved, setSaved] = useState<{ id: string; url: string }>();
  const [failed, setFailed] = useState('');
  useEffect(() => {
    if (!auditId) return;
    const controller = new AbortController();
    let timer: number | undefined;
    let url = '';
    async function load(id: string, retries = 10) {
      const response = await fetch('/api/audits/' + encodeURIComponent(id) + '/image', {
        signal: controller.signal, cache: 'no-store',
      });
      if (response.status === 202 && retries) {
        timer = window.setTimeout(() => void load(id, retries - 1).catch(() => {}), 2000);
      } else if (response.status === 200 && response.headers.get('content-type') === 'image/jpeg') {
        const blob = await response.blob();
        if (controller.signal.aborted) return;
        url = URL.createObjectURL(blob);
        setSaved({ id, url });
      }
    }
    void load(auditId).catch(() => {});
    return () => {
      controller.abort();
      window.clearTimeout(timer);
      if (url) URL.revokeObjectURL(url);
    };
  }, [auditId]);
  const photo = auditId && saved?.id === auditId ? saved.url : src;
  return <div className={'publisher-photo ' + className}>
    <picture><img src={art.src} width={640} height={360} alt="" loading="lazy" /></picture>
    {art.label && <span aria-hidden="true">{art.label}</span>}
    {photo && failed !== photo && <picture key={photo}><img className="article-photo" src={photo} width={640} height={360}
      alt="" loading="lazy" onError={() => setFailed(photo)} /></picture>}
  </div>;
}
