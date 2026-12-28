// @vitest-environment jsdom
import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { CopyModelDialog } from '@/components/models/CopyModelDialog';

const api = vi.hoisted(() => ({
  post: vi.fn(), invalidateQueries: vi.fn(), error: vi.fn(), close: vi.fn(), copied: vi.fn(),
}));
vi.mock('next-intl', () => ({ useTranslations: () => (key: string) => key }));
vi.mock('sonner', () => ({ toast: { error: api.error, success: vi.fn() } }));
vi.mock('@/lib/api/client', () => ({ post: api.post }));
vi.mock('@tanstack/react-query', () => ({ useQueryClient: () => api }));

beforeEach(() => {
  vi.resetAllMocks();
  api.post.mockResolvedValue({ success: true });
});

function open(list = true) {
  render(<CopyModelDialog source="a/b" onClose={api.close} onCopied={list ? api.copied : undefined} />);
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

it.each(['list', 'detail'])('posts only names once from %s', async entry => {
  const input = open(entry === 'list');
  fireEvent.change(input, { target: { value: ' new/x ' } });
  fireEvent.keyDown(input, { key: 'Enter' });
  fireEvent.keyDown(input, { key: 'Enter' });
  await waitFor(() => expect(api.close).toHaveBeenCalledOnce());
  expect(api.post.mock.calls).toEqual([['/api/admin/models/copy', {
    source_model: 'a/b', new_name: 'new/x',
  }]]);
  expect(api.copied.mock.calls).toEqual(entry === 'list' ? [['new/x']] : []);
  expect(api.invalidateQueries).toHaveBeenCalledWith({ queryKey: ['models', 'list'], refetchType: 'none' });
});

it('keeps the dialog on conflict, then allows retry', async () => {
  api.post.mockRejectedValueOnce(new Error('duplicate'));
  const input = open();
  fireEvent.click(screen.getByText('save'));
  await waitFor(() => expect(api.error).toHaveBeenCalledWith('duplicate'));
  expect(api.close).not.toHaveBeenCalled();
  expect(api.invalidateQueries).not.toHaveBeenCalled();
  fireEvent.change(input, { target: { value: 'retry' } });
  fireEvent.click(screen.getByText('save'));
  await waitFor(() => expect(api.copied).toHaveBeenCalledWith('retry'));
  expect(api.post).toHaveBeenCalledTimes(2);
});
