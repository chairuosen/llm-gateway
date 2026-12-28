// @vitest-environment jsdom
import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { CopyModelDialog } from '@/components/models/CopyModelDialog';

const api = vi.hoisted(() => ({
  post: vi.fn(), error: vi.fn(), close: vi.fn(), copied: vi.fn(),
}));
vi.mock('next-intl', () => ({ useTranslations: () => (key: string) => key }));
vi.mock('sonner', () => ({ toast: { error: api.error, success: vi.fn() } }));
vi.mock('@/lib/api/client', () => ({ post: api.post }));
let client: QueryClient;

beforeEach(() => {
  vi.resetAllMocks();
  client = new QueryClient();
  api.post.mockResolvedValue({ success: true });
});

function open() {
  render(
    <QueryClientProvider client={client}>
      <CopyModelDialog source="a/b" onClose={api.close} onCopied={api.copied} />
    </QueryClientProvider>
  );
  return screen.getByRole('textbox') as HTMLInputElement;
}

it('does not submit on open, invalid name or cancel', () => {
  const input = open();
  expect(input.value).toBe('a/b_copy');
  for (const value of [' ', ' a/b ', 'x'.repeat(101)]) {
    fireEvent.change(input, { target: { value } });
    fireEvent.keyDown(input, { key: 'Enter' });
  }
  fireEvent.click(screen.getByText('cancel'));
  expect(api.close).toHaveBeenCalledOnce();
  expect(api.post).not.toHaveBeenCalled();
});

it('posts only names once and invalidates the list', async () => {
  client.setQueryData(['models', 'list'], []);
  const input = open();
  fireEvent.change(input, { target: { value: ' new/x ' } });
  fireEvent.keyDown(input, { key: 'Enter' });
  fireEvent.keyDown(input, { key: 'Enter' });
  await waitFor(() => expect(api.close).toHaveBeenCalledOnce());
  expect(api.post.mock.calls).toEqual([['/api/admin/models/copy', {
    source_model: 'a/b', new_name: 'new/x',
  }]]);
  expect(api.copied.mock.calls).toEqual([['new/x']]);
  expect(client.getQueryState(['models', 'list'])?.isInvalidated).toBe(true);
});

it('removes only stale destination data before navigation', async () => {
  const params = { requested_model: 'a/b_copy' };
  const oldKeys = [
    ['models', 'detail', 'a/b_copy'], ['models', 'match', 'a/b_copy'],
    ['models', 'stats', params], ['models', 'provider-stats', params],
  ];
  for (const key of oldKeys) client.setQueryData(key, 'old');
  client.setQueryData(['models', 'detail', 'a/b'], 'source');
  api.copied.mockImplementation(() => oldKeys.map(key => client.getQueryData(key)));
  open();
  fireEvent.click(screen.getByText('save'));
  await waitFor(() => expect(api.copied).toHaveReturnedWith(Array(4).fill(undefined)));
  expect(client.getQueryData(['models', 'detail', 'a/b'])).toBe('source');
});

it('keeps the dialog on conflict, then allows retry', async () => {
  client.setQueryData(['models', 'detail', 'a/b_copy'], 'existing');
  api.post.mockRejectedValueOnce(new Error('duplicate'));
  const input = open();
  fireEvent.click(screen.getByText('save'));
  await waitFor(() => expect(api.error).toHaveBeenCalledWith('duplicate'));
  expect(api.close).not.toHaveBeenCalled();
  expect(client.getQueryData(['models', 'detail', 'a/b_copy'])).toBe('existing');
  fireEvent.change(input, { target: { value: 'retry' } });
  fireEvent.click(screen.getByText('save'));
  await waitFor(() => expect(api.copied).toHaveBeenCalledWith('retry'));
  expect(api.post).toHaveBeenCalledTimes(2);
});
