// @vitest-environment jsdom
import React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { ModelTestDialog } from '@/components/models/ModelTestDialog';
import { copyModelData, reorderProviders } from '@/lib/modelActions';
import type { ModelMapping, ModelMappingProvider } from '@/types';

const providers: ModelMappingProvider[] = [1, 2, 3, 4].map(id => ({
  id, provider_id: id + 10, requested_model: 'source', provider_name: 'p' + id,
  target_model_name: 'target' + id, priority: id * 10, weight: id,
  is_active: id !== 3, provider_is_active: id !== 4,
  created_at: '', updated_at: '', cache_creation_input_price: 0,
  billing_mode: 'inherit_model_default',
}));
const mutateAsync = vi.fn();
vi.mock('next-intl', () => ({ useTranslations: () => (key: string) => key }));
vi.mock('@/lib/hooks', () => ({
  useModel: () => ({ data: { model_type: 'chat', providers } }),
  useTestModel: () => ({ mutateAsync, isPending: false }),
}));
vi.mock('@/lib/providerProtocols', () => ({
  useProviderProtocolConfigs: () => ({ configs: [] }),
  getProviderProtocolLabel: (name: string) => name,
}));

describe('private model actions', () => {
  it('copies settings and disabled mappings without copying IDs or runtime state', () => {
    const model = { requested_model: 'source', strategy: 'priority', model_type: 'chat',
      capabilities: { vision: true }, cache_creation_input_price: 5,
      disable_thinking: true, providers, is_active: true, created_at: '', updated_at: '',
      latency_routing: { enabled: false, ttft_threshold_ms: 5000, min_samples: 2, breach_count: 2,
        penalty_weight_percent: 50, cooldown_seconds: 60, recovery_count: 2 } } satisfies ModelMapping;
    const copy = copyModelData(model, 'new');
    expect(copy.model).toMatchObject({ requested_model: 'new', capabilities: { vision: true },
      strategy: 'priority', cache_creation_input_price: 5, disable_thinking: true });
    expect(copy.providers).toHaveLength(4);
    expect(copy.providers[2].data).toMatchObject({ requested_model: 'new', provider_id: 13,
      target_model_name: 'target3', is_active: false, priority: 30, weight: 3,
      billing_mode: 'inherit_model_default', cache_creation_input_price: 0 });
    expect(copy.providers[2].data).not.toHaveProperty('id');
    expect(copy.providers[2].data).not.toHaveProperty('provider_is_active');
    expect(providers[2].requested_model).toBe('source');
  });

  it('uses mapping IDs for drag sorting and keeps the previous list for rollback', () => {
    const moved = reorderProviders(providers, '3', 1);
    expect(moved?.map(p => [p.id, p.priority])).toEqual([[3, 1], [1, 2], [2, 3], [4, 4]]);
    expect(providers[0].priority).toBe(10);
    expect(reorderProviders(providers, 99, 1)).toBeNull();
  });

  it('runs active providers in parallel and displays success alongside failure', async () => {
    let finish!: (value: unknown) => void;
    mutateAsync.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }))
      .mockRejectedValueOnce(new Error('failed'));
    render(<ModelTestDialog open requestedModel="source" onOpenChange={() => {}} />);
    fireEvent.change(screen.getByLabelText('testDialog.customPrompt'), { target: { value: '  你好  ' } });
    fireEvent.click(screen.getByRole('button', { name: 'test' }));
    expect(mutateAsync.mock.calls.map(([args]) => args)).toEqual([11, 12].map(provider_id => ({
      requestedModel: 'source', data: { protocol: 'openai', stream: false, provider_id, prompt: '你好' },
    })));
    finish({ content: 'success', response_status: 200 });
    expect(await screen.findByText('success')).toBeTruthy();
    expect(screen.getByText('ERR')).toBeTruthy();
  });
});

it('lets an administrator explicitly test a disabled provider', async () => {
  const original = HTMLElement.prototype.scrollIntoView;
  HTMLElement.prototype.scrollIntoView = vi.fn();
  try {
    mutateAsync.mockReset().mockResolvedValue({ content: 'single answer', response_status: 200 });
    render(<ModelTestDialog open requestedModel="source" onOpenChange={() => {}} />);
    fireEvent.keyDown(screen.getAllByRole('combobox')[1], { key: 'ArrowDown' });
    const option = await screen.findByRole('option', { name: /p4/ });
    fireEvent.click(option);
    await screen.findByPlaceholderText('testDialog.noResponse');
    fireEvent.click(screen.getByRole('button', { name: 'test' }));
    expect(mutateAsync).toHaveBeenCalledTimes(1);
    expect(await screen.findByDisplayValue('single answer')).toBeTruthy();
    expect(mutateAsync.mock.calls[0][0].data.provider_id).toBe(14);
  } finally {
    HTMLElement.prototype.scrollIntoView = original;
  }
});
