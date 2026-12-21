import { arrayMove } from '@dnd-kit/sortable';
import type { ModelMapping, ModelMappingProvider, ModelMappingCreate, ModelMappingProviderCreate } from '@/types';

export function reorderProviders(
  orderedProviders: ModelMappingProvider[], active: string | number, over: string | number,
) {
  const oldIndex = orderedProviders.findIndex((p) => String(p.id) === String(active));
  const newIndex = orderedProviders.findIndex((p) => String(p.id) === String(over));
  if (oldIndex === -1 || newIndex === -1) return null;
  return arrayMove(orderedProviders, oldIndex, newIndex).map((p, i) => ({
    ...p,
    priority: i + 1,
  }));
}

export function copyModelData(model: ModelMapping, newName: string) {
  return {
    model: {
      requested_model: newName,
      capabilities: model.capabilities,
      strategy: model.strategy,
      model_type: model.model_type,
      alias_target_model: model.alias_target_model,
      latency_routing: model.latency_routing,
      disable_thinking: model.disable_thinking,
      is_active: model.is_active,
      input_price: model.input_price,
      output_price: model.output_price,
      billing_mode: model.billing_mode,
      per_request_price: model.per_request_price,
      per_image_price: model.per_image_price,
      tiered_pricing: model.tiered_pricing,
      cache_billing_enabled: model.cache_billing_enabled,
      cached_input_price: model.cached_input_price,
      cached_output_price: model.cached_output_price,
      cache_creation_input_price: model.cache_creation_input_price,
    } satisfies ModelMappingCreate,
    providers: (model.providers ?? []).map(provider => ({
      name: provider.provider_name,
      data: {
        requested_model: newName,
        provider_id: provider.provider_id,
        target_model_name: provider.target_model_name,
        provider_rules: provider.provider_rules ?? undefined,
        input_price: provider.input_price,
        output_price: provider.output_price,
        billing_mode: provider.billing_mode ?? 'token_flat',
        per_request_price: provider.per_request_price,
        per_image_price: provider.per_image_price,
        tiered_pricing: provider.tiered_pricing,
        cache_billing_enabled: provider.cache_billing_enabled,
        cached_input_price: provider.cached_input_price,
        cached_output_price: provider.cached_output_price,
        cache_creation_input_price: provider.cache_creation_input_price,
        priority: provider.priority,
        weight: provider.weight,
        is_active: provider.is_active,
      } satisfies ModelMappingProviderCreate,
    })),
  };
}
