// @vitest-environment jsdom
import React from 'react';
import { expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ConfigBackup } from '@/components/common/ConfigBackup';
import { get } from '@/lib/api/client';
import zh from '../../../messages/zh.json';
import en from '../../../messages/en.json';

vi.mock('@/lib/api/client', () => ({ get: vi.fn(), post: vi.fn() }));

it.each([['zh', zh], ['en', en]] as const)('explains key recovery before and after download (%s)', async (locale, messages) => {
  const text = messages.backup;
  const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  vi.mocked(get).mockResolvedValue({ token: 'test' });
  vi.stubGlobal('URL', class extends URL {
    static createObjectURL() { return 'blob:test'; }
    static revokeObjectURL() {}
  });
  try {
    render(
      <NextIntlClientProvider locale={locale} messages={messages} timeZone="UTC">
        <QueryClientProvider client={new QueryClient()}>
          <ConfigBackup collapsed={false} />
        </QueryClientProvider>
      </NextIntlClientProvider>
    );
    fireEvent.click(screen.getByRole('button', { name: text.title }));
    const note = screen.getByRole('note');
    expect(note.textContent).toContain('ENCRYPTION_KEY');
    expect(note.textContent).toContain('llm-gateway-sync/.env');
    expect(note.textContent).toContain(text.keyNotice);
    const download = screen.getByRole('button', { name: text.download });
    expect(download.getAttribute('aria-describedby')).toBe(note.id);
    fireEvent.click(download);
    expect(await screen.findByText(text.downloaded)).toBeTruthy();
    expect(click).toHaveBeenCalledTimes(1);
  } finally {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});
