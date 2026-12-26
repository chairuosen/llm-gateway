// @vitest-environment jsdom
import React from 'react';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ApiKeyForm } from '@/components/api-keys/ApiKeyForm';
import { ApiKeyList } from '@/components/api-keys/ApiKeyList';
import type { ApiKey } from '@/types';

vi.mock('next-intl', () => ({ useTranslations: () => (key: string) => key }));
vi.mock('@/lib/hooks', () => ({ useModels: () => ({ data: { items: [] } }) }));

// Radix measures switch labels with ResizeObserver, which jsdom lacks.
beforeAll(() => vi.stubGlobal('ResizeObserver', class {
  observe() {}
  unobserve() {}
  disconnect() {}
}));
afterAll(() => vi.unstubAllGlobals());

const item: ApiKey = {
  id: 1, key_name: 'sample', key_value: '***', is_active: true,
  record_details: false, is_mcp_admin: false, allowed_models: ['existing'],
  created_at: '2026-01-01T00:00:00Z',
  daily_cost: 0.0001, daily_cost_limit: 0.000001,
  weekly_cost: 0.25, weekly_cost_limit: 0, monthly_cost: 3,
};

function edit() {
  const save = vi.fn();
  render(<ApiKeyForm open onOpenChange={vi.fn()} apiKey={item} onSubmit={save} />);
  return save;
}

describe('API key spending limits', () => {
  it('shows precise spend, limits and unlimited periods independently', () => {
    render(<ApiKeyList apiKeys={[item]} canViewApiKeys={false} onEdit={vi.fn()} onDelete={vi.fn()} />);
    const amounts = screen.getAllByRole('cell').slice(4, 7).map(cell => cell.textContent);
    expect(amounts).toEqual(['$0.0001 / $0.000001', '$0.25 / $0.00', '$3.00 / form.limitPlaceholder']);
  });

  it('round-trips zero and small amounts, clears fields, and keeps the whitelist', async () => {
    const save = edit();
    const fields = ['daily', 'weekly', 'monthly'].map(period =>
      screen.getByLabelText<HTMLInputElement>(`form.${period}LimitLabel`));
    expect(fields.map(input => input.value)).toEqual(['0.000001', '0', '']);
    ['', '3.141592', '9999.999999'].forEach((value, index) =>
      fireEvent.change(fields[index], { target: { value } }));
    fireEvent.click(screen.getByText('actions.save'));
    await waitFor(() => expect(save).toHaveBeenCalledWith(expect.objectContaining({
      daily_cost_limit: null, weekly_cost_limit: 3.141592, monthly_cost_limit: 9999.999999,
      allowed_models: ['existing'], record_details: false, is_mcp_admin: false,
    })));
  });

  it.each(['-1', '1oops', '1e3', '0.0000001', '10000', ' ', 'Infinity'])(
    'rejects %s without silently clearing the limit', async value => {
      const save = edit();
      fireEvent.change(screen.getByLabelText('form.dailyLimitLabel'), { target: { value } });
      fireEvent.click(screen.getByText('actions.save'));
      await screen.findByText('form.limitInvalid');
      expect(save).not.toHaveBeenCalled();
    });

  it('does not set limits on creation', async () => {
    const save = vi.fn();
    render(<ApiKeyForm open onOpenChange={vi.fn()} onSubmit={save} />);
    expect(screen.queryByText('form.dailyLimitLabel')).toBeNull();
    fireEvent.change(screen.getByPlaceholderText('form.namePlaceholder'), { target: { value: 'sample' } });
    fireEvent.click(screen.getByText('actions.create'));
    await waitFor(() => expect(save).toHaveBeenCalledWith({
      key_name: 'sample', record_details: true, allowed_models: null,
    }));
  });
});
