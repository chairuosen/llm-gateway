import { arrayMove } from '@dnd-kit/sortable';
import type { ModelMappingProvider } from '@/types';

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
