'use client';

import React, { useId, useRef, useState } from 'react';
import { Archive, Download, Upload } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useQueryClient } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import { get, post } from '@/lib/api/client';

const endpoint = '/api/admin/backup';

export function ConfigBackup({ collapsed }: { collapsed: boolean }) {
  const t = useTranslations('backup');
  const keyHint = useId();
  const query = useQueryClient();
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');

  async function run(file?: File) {
    setBusy(true);
    setMessage('');
    try {
      if (file) {
        if (file.size > 16 * 1024 * 1024) throw new Error(t('invalid'));
        const token = (await file.text()).trim();
        if (!/^[A-Za-z0-9_-]+=*$/.test(token)) throw new Error(t('invalid'));
        if (!window.confirm(t('confirm', { name: file.name }))) return;
        const counts = await post<Record<string, number>>(endpoint, { token }, { timeout: 120000 });
        setMessage(t('success', counts));
        await query.invalidateQueries();
      } else {
        const { token } = await get<{ token: string }>(endpoint);
        const link = document.createElement('a');
        link.href = URL.createObjectURL(new Blob([token], { type: 'application/octet-stream' }));
        link.download = 'gateway-' + new Date().toISOString().replace(/[:.]/g, '-') + '.lgw';
        link.click();
        setMessage(t('downloaded'));
        setTimeout(() => URL.revokeObjectURL(link.href), 1000);
      }
    } catch (error) {
      setMessage(error instanceof Error ? error.message : t('invalid'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog>
      <DialogTrigger asChild>
        <Button variant="ghost" className="mx-2 mb-2 gap-3" title={t('title')} aria-label={t('title')}>
          <Archive className="h-5 w-5" />{!collapsed && t('title')}
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[90dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{t('title')}</DialogTitle>
          <DialogDescription>{t('scope')}</DialogDescription>
        </DialogHeader>
        <p className="text-sm">{t('warning')}</p>
        <div id={keyHint} role="note" className="space-y-2 rounded-md border border-amber-500/50 bg-amber-500/10 p-3 text-sm [overflow-wrap:anywhere]">
          <p className="font-semibold">{t('keyTitle')}</p>
          <p>{t('keyLocation')}</p>
          <p>{t('keyNotice')}</p>
        </div>
        <div className="flex flex-wrap gap-3">
          <Button aria-describedby={keyHint} disabled={busy} onClick={() => run()}><Download />{t('download')}</Button>
          <Button disabled={busy} variant="outline" onClick={() => input.current?.click()}>
            <Upload />{t('restore')}
          </Button>
          <input hidden type="file" ref={input} accept=".lgw" onChange={event => {
            const file = event.target.files?.[0];
            event.target.value = '';
            if (file) void run(file);
          }} />
        </div>
        <p role="status" className="text-sm">{busy ? t('busy') : message}</p>
      </DialogContent>
    </Dialog>
  );
}
