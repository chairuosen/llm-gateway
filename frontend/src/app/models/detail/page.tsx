/**
 * Model Detail Page
 * Displays model mapping details and provider configurations
 */

'use client';

import React, { Suspense, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useSearchParams, useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from '@/components/ui/tooltip';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import {
  ArrowLeft,
  ChevronsUp,
  Loader2,
  Plus,
  Pencil,
  PauseCircle,
  Trash2,
  TriangleAlert,
} from 'lucide-react';
import {
  BillingDisplay,
  ModelProviderForm,
  ModelMatchDialog,
  ModelTestDialog,
  ProviderAvailabilityDialog,
} from '@/components/models';
import { ConfirmDialog, LoadingSpinner, ErrorState } from '@/components/common';
import { updateModelProvider as updateModelProviderApi } from '@/lib/api';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
  DialogDescription,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  useModel,
  useModelStats,
  useModelProviderStats,
  useProviderNames,
  useCreateModel,
  useCreateModelProvider,
  useUpdateModelProvider,
  useDeleteModelProvider,
} from '@/lib/hooks';
import {
  ModelMappingProvider,
  ModelMappingProviderCreate,
  ModelMappingProviderUpdate,
  ModelProviderStats,
  ModelType,
  SelectionStrategy,
} from '@/types';
import { formatDateTime, getActiveStatus, formatDuration, normalizeReturnTo } from '@/lib/utils';
import { ProtocolType } from '@/types/provider';
import { getProviderProtocolLabel, useProviderProtocolConfigs } from '@/lib/providerProtocols';
import {
  DndContext,
  closestCenter,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
  type DragEndEvent,
} from '@dnd-kit/core';
import {
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
  arrayMove,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { Copy as CopyIcon, GripVertical } from 'lucide-react';
import { bulkReorderProviders } from '@/lib/api';

function protocolLabel(
  protocol: ProtocolType,
  configs: ReturnType<typeof useProviderProtocolConfigs>['configs']
) {
  return getProviderProtocolLabel(protocol, configs);
}

function formatRate(value: number | null | undefined) {
  if (value === null || value === undefined) return '-';
  return `${(value * 100).toFixed(1)}%`;
}

/** True when the mapping is temporarily paused with a still-future window. */
function isMappingPaused(mapping: ModelMappingProvider): boolean {
  if (!mapping.is_active || !mapping.paused_until) return false;
  return new Date(mapping.paused_until).getTime() > Date.now();
}

/** Minutes remaining in the pause window (>= 1), or null if not paused. */
function pauseRemainingMinutes(mapping: ModelMappingProvider): number | null {
  if (!isMappingPaused(mapping)) return null;
  const ms = new Date(mapping.paused_until as string).getTime() - Date.now();
  return Math.max(1, Math.round(ms / 60000));
}



function SortableTableRow({
  id,
  disabled = false,
  children,
}: {
  id: string;
  disabled?: boolean;
  children: (dragListeners: Record<string, unknown> | undefined) => React.ReactNode;
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } =
    useSortable({ id, disabled });
  const style: React.CSSProperties = {
    transform: CSS.Transform.toString(transform),
    transition,
    ...(isDragging ? { opacity: 0.5, zIndex: 1, position: 'relative' } : {}),
  };
  return (
    <TableRow ref={setNodeRef} style={style} {...attributes}>
      {children(listeners as Record<string, unknown> | undefined)}
    </TableRow>
  );
}

export default function ModelDetailPage() {
  return (
    <Suspense fallback={<LoadingSpinner />}>
      <ModelDetailContent />
    </Suspense>
  );
}

function ModelDetailContent() {
  const t = useTranslations('models');
  const tCommon = useTranslations('common');
  const router = useRouter();
  const searchParams = useSearchParams();
  const requestedModelParam = searchParams.get('model');
  const requestedModel = requestedModelParam ? decodeURIComponent(requestedModelParam) : '';
  const returnTo = useMemo(
    () => normalizeReturnTo(searchParams.get('returnTo'), '/models'),
    [searchParams]
  );

  const [formOpen, setFormOpen] = useState(false);
  const [editingMapping, setEditingMapping] = useState<ModelMappingProvider | null>(null);
  const [matchDialogOpen, setMatchDialogOpen] = useState(false);
  const [testDialogOpen, setTestDialogOpen] = useState(false);

  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  const [deletingMapping, setDeletingMapping] = useState<ModelMappingProvider | null>(null);
  const [prioritizingMappingId, setPrioritizingMappingId] = useState<number | null>(null);
  const [availabilityDialogOpen, setAvailabilityDialogOpen] = useState(false);
  const [availabilityMapping, setAvailabilityMapping] =
    useState<ModelMappingProvider | null>(null);

  const { data: model, isLoading, isError, refetch } = useModel(requestedModel, {
    refetchInterval: 30 * 1000,
  });
  const { data: modelStatsData } = useModelStats({ requested_model: requestedModel });
  const { data: providerStatsData } = useModelProviderStats({ requested_model: requestedModel });
  const { data: providerNames = [] } = useProviderNames();
  const { configs: protocolConfigs } = useProviderProtocolConfigs();
  const providersById = useMemo(() => {
    const entries = providerNames.map((p) => [p.id, p] as const);
    return new Map(entries);
  }, [providerNames]);

  const createMutation = useCreateModelProvider();
  const updateMutation = useUpdateModelProvider();
  const deleteMutation = useDeleteModelProvider();
  const [orderedProviders, setOrderedProviders] = useState<ModelMappingProvider[]>([]);

  const sensors = useSensors(
    useSensor(PointerSensor),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  const createModelMutation = useCreateModel();

  // Sync ordered providers when model data loads
  useEffect(() => {
    if (model?.providers) {
      const sorted = [...model.providers].sort((a, b) => a.priority - b.priority);
      setOrderedProviders(sorted);
    }
  }, [model?.providers]);

  const handleDragEnd = async (event: DragEndEvent) => {
    const { active, over } = event;
    if (!over || active.id === over.id) return;
    const oldIndex = orderedProviders.findIndex((p) => String(p.id) === String(active.id));
    const newIndex = orderedProviders.findIndex((p) => String(p.id) === String(over.id));
    if (oldIndex === -1 || newIndex === -1) return;
    const reordered = arrayMove(orderedProviders, oldIndex, newIndex).map((p, i) => ({
      ...p,
      priority: i + 1,
    }));
    setOrderedProviders(reordered);
    try {
      await bulkReorderProviders(reordered.map((p) => ({ id: p.id, priority: p.priority })));
      refetch();
    } catch {
      toast.error(t('detail.reorderFailed'));
      setOrderedProviders(orderedProviders);
    }
  };

  const handleAddProvider = () => {
    setEditingMapping(null);
    setFormOpen(true);
  };

  const handleEditMapping = (mapping: ModelMappingProvider) => {
    setEditingMapping(mapping);
    setFormOpen(true);
  };

  const handleOpenAvailability = (mapping: ModelMappingProvider) => {
    setAvailabilityMapping(mapping);
    setAvailabilityDialogOpen(true);
  };

  const handleAvailabilitySubmit = async (
    data: ModelMappingProviderUpdate
  ) => {
    if (!availabilityMapping) return;
    try {
      await updateMutation.mutateAsync({ id: availabilityMapping.id, data });
      setAvailabilityDialogOpen(false);
      setAvailabilityMapping(null);
      refetch();
    } catch {
      // Errors are surfaced via mutation onError toast
    }
  };

  const handleDeleteMapping = (mapping: ModelMappingProvider) => {
    setDeletingMapping(mapping);
    setDeleteDialogOpen(true);
  };

  const handlePrioritizeMapping = async (mapping: ModelMappingProvider) => {
    if (!model || !model.providers || model.providers.length === 0 || model.strategy !== 'priority') {
      return;
    }

    const reorderedMappings = [
      mapping,
      ...model.providers.filter((item) => item.id !== mapping.id),
    ];

    const priorityUpdates = reorderedMappings
      .map((item, index) => ({
        id: item.id,
        priority: (index + 1) * 100,
      }))
      .filter((item) => {
        const current = model.providers?.find((provider) => provider.id === item.id);
        return current?.priority !== item.priority;
      });

    if (priorityUpdates.length === 0) {
      return;
    }

    setPrioritizingMappingId(mapping.id);
    try {
      await Promise.all(
        priorityUpdates.map((item) =>
          updateModelProviderApi(item.id, {
            priority: item.priority,
          })
        )
      );
      await refetch();
      toast.success(t('detail.priorityPromoted'));
    } catch {
      toast.error(t('detail.priorityPromoteFailed'));
    } finally {
      setPrioritizingMappingId(null);
    }
  };

  const handleSubmit = async (
    formData: ModelMappingProviderCreate | ModelMappingProviderUpdate
  ) => {
    try {
      if (editingMapping) {
        await updateMutation.mutateAsync({
          id: editingMapping.id,
          data: formData as ModelMappingProviderUpdate,
        });
      } else {
        await createMutation.mutateAsync(formData as ModelMappingProviderCreate);
      }
      setFormOpen(false);
      setEditingMapping(null);
      refetch();
    } catch {
      // Errors are surfaced via mutation onError toast
    }
  };

  const handleConfirmDelete = async () => {
    if (!deletingMapping) return;
    try {
      await deleteMutation.mutateAsync(deletingMapping.id);
      setDeleteDialogOpen(false);
      setDeletingMapping(null);
      refetch();
    } catch {
      // Errors are surfaced via mutation onError toast
    }
  };

  const [copying, setCopying] = useState(false);
  const [copyDialogOpen, setCopyDialogOpen] = useState(false);
  const [copyName, setCopyName] = useState('');
  const handleCopyModel = () => {
    if (!model) return;
    setCopyName(`${model.requested_model}_copy`);
    setCopyDialogOpen(true);
  };
  const handleConfirmCopy = async () => {
    if (!model || !copyName.trim()) return;
    setCopying(true);
    try {
      const newName = copyName.trim();
      await createModelMutation.mutateAsync({
        requested_model: newName,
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
      });
      if (model.providers && model.providers.length > 0) {
        for (const provider of model.providers) {
          try {
            await createMutation.mutateAsync({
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
            });
          } catch {
            toast.error(t('detail.copyProviderFailed', { name: provider.provider_name }));
          }
        }
      }
      setCopyDialogOpen(false);
      router.push(`/models/detail?model=${encodeURIComponent(newName)}`);
    } catch {
      // Errors surfaced via mutation onError toast
    } finally {
      setCopying(false);
    }
  };

  const getStrategyLabel = (strategy: SelectionStrategy) => {
    switch (strategy) {
      case 'cost_first':
        return t('list.strategy.costFirst');
      case 'priority':
        return t('list.strategy.priority');
      case 'round_robin':
      default:
        return t('list.strategy.roundRobin');
    }
  };

  const getModelTypeLabel = (type?: ModelType | null) => {
    switch (type) {
      case 'speech':
        return t('filters.speech');
      case 'transcription':
        return t('filters.transcription');
      case 'embedding':
        return t('filters.embedding');
      case 'images':
        return t('filters.images');
      case 'jev':
        return t('filters.jev');
      case 'chat':
      default:
        return t('filters.chat');
    }
  };

  if (!requestedModel) {
    return (
      <ErrorState
        message={t('detail.missingModelParam')}
        onRetry={() => {
          window.location.href = returnTo;
        }}
      />
    );
  }

  if (isLoading) return <LoadingSpinner />;

  if (isError || !model) {
    return (
      <ErrorState
        message={t('detail.loadFailed')}
        onRetry={() => refetch()}
      />
    );
  }

  const status = getActiveStatus(model.is_active);
  const modelType = model.model_type ?? 'chat';
  const supportsBilling =
    modelType === 'chat' ||
    modelType === 'embedding' ||
    modelType === 'images' ||
    modelType === 'jev';
  // Jev models are testable too: the dialog posts to /v1/systemone.
  const supportsModelTest = modelType === 'chat' || modelType === 'jev';
  const modelStats = modelStatsData?.find((stat) => stat.requested_model === requestedModel);
  const providerStats = providerStatsData ?? [];
  const isPriorityStrategy = model.strategy === 'priority';

  return (
    <div className="space-y-6">
      <div className="flex items-center gap-4">
        <Link href={returnTo}>
          <Button variant="ghost" size="icon">
            <ArrowLeft className="h-4 w-4" suppressHydrationWarning />
          </Button>
        </Link>
        <div>
          <h1 className="text-2xl font-bold font-mono">{model.requested_model}</h1>
          <p className="mt-1 text-muted-foreground">{t('detail.title')}</p>
        </div>
        <Button
          variant="outline"
          size="sm"
          onClick={handleCopyModel}
          className="ml-auto"
        >
          <CopyIcon className="mr-2 h-4 w-4" suppressHydrationWarning />
          {t('actions.copyModel')}
        </Button>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>{t('detail.basicInfo')}</CardTitle>
        </CardHeader>
        <CardContent>
          <div className="grid grid-cols-2 gap-4 md:grid-cols-4">
            <div>
              <p className="text-sm text-muted-foreground">
                {t('detail.requestedModelName')}
              </p>
              <code className="text-sm">{model.requested_model}</code>
            </div>
            <div>
              <p className="text-sm text-muted-foreground">{t('detail.strategy')}</p>
              <Badge variant="outline">{getStrategyLabel(model.strategy)}</Badge>
            </div>
            <div>
              <p className="text-sm text-muted-foreground">{t('detail.modelType')}</p>
              <Badge variant="secondary">{getModelTypeLabel(modelType)}</Badge>
            </div>
            <div>
              <p className="text-sm text-muted-foreground">{t('detail.status')}</p>
              <Badge className={status.className}>
                {model.is_active ? t('filters.active') : t('filters.inactive')}
              </Badge>
            </div>
            <div>
              <p className="text-sm text-muted-foreground">{t('detail.updatedAt')}</p>
              <p className="text-sm">{formatDateTime(model.updated_at)}</p>
            </div>
            {supportsBilling && (
              <div className="md:col-span-2">
                <p className="text-sm text-muted-foreground">{t('detail.pricing')}</p>
                <div className="text-sm">
                  <BillingDisplay
                    billingMode={model.billing_mode}
                    inputPrice={model.input_price}
                    outputPrice={model.output_price}
                    perRequestPrice={model.per_request_price}
                    perImagePrice={model.per_image_price}
                    tieredPricing={model.tiered_pricing}
                    cacheBillingEnabled={model.cache_billing_enabled}
                    cachedInputPrice={model.cached_input_price}
                    cacheCreationInputPrice={model.cache_creation_input_price}
                    cachedOutputPrice={model.cached_output_price}
                  />
                </div>
              </div>
            )}
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{t('detail.usageStats')}</CardTitle>
        </CardHeader>
        <CardContent>
          <div className="grid grid-cols-2 gap-4 md:grid-cols-4">
            <div>
              <p className="text-sm text-muted-foreground">{t('detail.avgResponseTime')}</p>
              <p className="text-sm">{formatDuration(modelStats?.avg_response_time_ms ?? null)}</p>
            </div>
            <div>
              <p className="text-sm text-muted-foreground">
                {t('detail.avgFirstTokenStream')}
              </p>
              <p className="text-sm">
                {formatDuration(modelStats?.avg_first_byte_time_ms ?? null)}
              </p>
            </div>
            <div>
              <p className="text-sm text-muted-foreground">{t('detail.successRate')}</p>
              <p className="text-sm">{formatRate(modelStats?.success_rate)}</p>
            </div>
            <div>
              <p className="text-sm text-muted-foreground">{t('detail.failureRate')}</p>
              <p className="text-sm">{formatRate(modelStats?.failure_rate)}</p>
            </div>
          </div>
        </CardContent>
      </Card>

      {/* {model.capabilities && (
        <Card>
          <CardHeader>
            <CardTitle>Capabilities</CardTitle>
          </CardHeader>
          <CardContent>
            <JsonViewer data={model.capabilities} />
          </CardContent>
        </Card>
      )} */}

      <Card>
        <CardHeader className="flex flex-row items-center justify-between">
          <CardTitle>{t('detail.providerConfig')}</CardTitle>
          <div className="flex items-center gap-2">
            {supportsModelTest && (
              <Button
                variant="outline"
                size="sm"
                onClick={() => setTestDialogOpen(true)}
              >
                {t('actions.modelTest')}
              </Button>
            )}
            <Button
              variant="outline"
              size="sm"
              onClick={() => setMatchDialogOpen(true)}
            >
              {t('actions.matchTest')}
            </Button>
            <Button onClick={handleAddProvider} size="sm">
              <Plus className="mr-2 h-4 w-4" suppressHydrationWarning />
              {t('actions.addProvider')}
            </Button>
          </div>
        </CardHeader>
        <CardContent>
          {model.providers && model.providers.length > 0 ? (
            <Table>
              <TableHeader>
                <TableRow>
                  {model.strategy === 'priority' && <TableHead className="w-8" />}
                  <TableHead>{t('detail.provider')}</TableHead>
                  <TableHead>{t('detail.targetModel')}</TableHead>
                  {supportsBilling && <TableHead>{t('detail.billing')}</TableHead>}
                  <TableHead>{t('detail.priority')}</TableHead>
                  <TableHead>{t('detail.weight')}</TableHead>
                  <TableHead>{t('detail.status')}</TableHead>
                  <TableHead className="text-right">{t('detail.actions')}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={handleDragEnd}>
                  <SortableContext
                    items={orderedProviders.map((p) => String(p.id))}
                    strategy={verticalListSortingStrategy}
                    disabled={model.strategy !== 'priority'}
                  >
                {orderedProviders.map((mapping) => {
                  const providerIsActive =
                    mapping.provider_is_active ??
                    providersById.get(mapping.provider_id)?.is_active ??
                    true;
                  const isProviderDisabledWhileMappingActive =
                    mapping.is_active && !providerIsActive;
                  const mappingStatusText = mapping.is_active
                    ? t('filters.active')
                    : t('filters.inactive');
                  const mappingStatus = isProviderDisabledWhileMappingActive
                    ? {
                        text: mappingStatusText,
                        className:
                          'border-transparent bg-amber-500/15 text-amber-700 dark:text-amber-300',
                      }
                    : {
                        ...getActiveStatus(mapping.is_active),
                        text: mappingStatusText,
                      };
                  const protocol =
                    mapping.provider_protocol ??
                    providersById.get(mapping.provider_id)?.protocol;
                  const healthFailureRate = formatRate(mapping.health_failure_rate);
                  const healthTooltip = mapping.health_degraded
                    ? t('detail.healthDegradedTooltip', {
                        samples: mapping.health_sample_count ?? 0,
                        failures: mapping.health_failure_count ?? 0,
                        failureRate: healthFailureRate,
                      })
                    : undefined;
                  const paused = isMappingPaused(mapping);
                  const pausedMinutes = pauseRemainingMinutes(mapping);
                  const pausedRemainingText =
                    pausedMinutes === null
                      ? ''
                      : pausedMinutes < 60
                        ? t('availability.remainingMinutes', { minutes: pausedMinutes })
                        : (() => {
                            const hours = Math.floor(pausedMinutes / 60);
                            const mins = pausedMinutes % 60;
                            return mins > 0
                              ? t('availability.remainingHoursMinutes', {
                                  hours,
                                  minutes: mins,
                                })
                              : t('availability.remainingHours', { hours });
                          })();
                  return (
                    <SortableTableRow key={mapping.id} id={String(mapping.id)} disabled={model.strategy !== 'priority'}>
                      {(dragListeners) => (<>
                      {model.strategy === 'priority' && (
                        <TableCell className="w-8 p-1">
                          <span className="flex cursor-grab text-muted-foreground touch-none" {...(dragListeners ?? {})}>
                            <GripVertical className="h-4 w-4" suppressHydrationWarning />
                          </span>
                        </TableCell>
                      )}
                      <TableCell className="font-medium">
                        <div className="flex flex-wrap items-center gap-2">
                          <span>{mapping.provider_name}</span>
                          {protocol ? (
                            <Badge
                              variant="outline"
                              className="font-normal text-muted-foreground border-muted-foreground/30"
                              title={t('detail.protocolTitle', { protocol })}
                            >
                              {protocolLabel(protocol, protocolConfigs)}
                            </Badge>
                          ) : null}
                          {mapping.health_degraded ? (
                            <TooltipProvider delayDuration={200}>
                              <Tooltip>
                                <TooltipTrigger asChild>
                                  <Badge
                                    variant="warning"
                                    className="gap-1 whitespace-nowrap font-medium"
                                    tabIndex={0}
                                    aria-label={healthTooltip}
                                  >
                                    <TriangleAlert
                                      className="h-3 w-3"
                                      aria-hidden="true"
                                      suppressHydrationWarning
                                    />
                                    {t('detail.healthDegraded')}
                                    <span className="font-mono tabular-nums">
                                      {healthFailureRate}
                                    </span>
                                  </Badge>
                                </TooltipTrigger>
                                <TooltipContent className="max-w-72 text-xs leading-relaxed">
                                  {healthTooltip}
                                </TooltipContent>
                              </Tooltip>
                            </TooltipProvider>
                          ) : null}
                        </div>
                      </TableCell>
                      <TableCell>
                        <code className="text-sm">{mapping.target_model_name}</code>
                      </TableCell>
                      {supportsBilling && (
                        <TableCell className="text-sm">
                          <BillingDisplay
                            billingMode={mapping.billing_mode}
                            inputPrice={mapping.input_price}
                            outputPrice={mapping.output_price}
                            perRequestPrice={mapping.per_request_price}
                            perImagePrice={mapping.per_image_price}
                            tieredPricing={mapping.tiered_pricing}
                            fallbackInputPrice={model.input_price}
                            fallbackOutputPrice={model.output_price}
                            cacheBillingEnabled={mapping.cache_billing_enabled}
                            cachedInputPrice={mapping.cached_input_price}
                            cacheCreationInputPrice={mapping.cache_creation_input_price}
                            cachedOutputPrice={mapping.cached_output_price}
                          />
                        </TableCell>
                      )}
                      <TableCell>{mapping.priority}</TableCell>
                      <TableCell>{mapping.weight}</TableCell>
                      <TableCell>
                        {isProviderDisabledWhileMappingActive ? (
                          <TooltipProvider>
                            <Tooltip>
                              <TooltipTrigger asChild>
                                <Badge className={mappingStatus.className}>
                                  {mappingStatus.text}
                                </Badge>
                              </TooltipTrigger>
                              <TooltipContent>
                                {t('detail.providerDisabledTooltip')}
                              </TooltipContent>
                            </Tooltip>
                          </TooltipProvider>
                        ) : paused ? (
                          <TooltipProvider>
                            <Tooltip>
                              <TooltipTrigger asChild>
                                <Badge
                                  className="gap-1 border-transparent bg-amber-500/15 text-amber-700 dark:text-amber-300"
                                  tabIndex={0}
                                >
                                  <PauseCircle
                                    className="h-3 w-3"
                                    aria-hidden="true"
                                    suppressHydrationWarning
                                  />
                                  {t('availability.pausedBadge', {
                                    remaining: pausedRemainingText,
                                  })}
                                </Badge>
                              </TooltipTrigger>
                              <TooltipContent className="max-w-72 text-xs leading-relaxed">
                                {t('availability.pausedStatusTooltip')}
                              </TooltipContent>
                            </Tooltip>
                          </TooltipProvider>
                        ) : (
                          <Badge className={mappingStatus.className}>
                            {mappingStatus.text}
                          </Badge>
                        )}
                      </TableCell>
                      <TableCell className="text-right">
                        <div className="flex justify-end gap-2">
                          {isPriorityStrategy ? (
                            <TooltipProvider>
                              <Tooltip>
                                <TooltipTrigger asChild>
                                  <Button
                                    variant="ghost"
                                    size="icon"
                                    onClick={() => handlePrioritizeMapping(mapping)}
                                    disabled={prioritizingMappingId !== null}
                                  >
                                    {prioritizingMappingId === mapping.id ? (
                                      <Loader2
                                        className="h-4 w-4 animate-spin"
                                        suppressHydrationWarning
                                      />
                                    ) : (
                                      <ChevronsUp className="h-4 w-4" suppressHydrationWarning />
                                    )}
                                  </Button>
                                </TooltipTrigger>
                                <TooltipContent>
                                  {prioritizingMappingId === mapping.id
                                    ? tCommon('saving')
                                    : t('actions.prioritize')}
                                </TooltipContent>
                              </Tooltip>
                            </TooltipProvider>
                          ) : null}
                          <Button
                            variant="ghost"
                            size="icon"
                            onClick={() => handleOpenAvailability(mapping)}
                            title={t('availability.title')}
                          >
                            <PauseCircle
                              className={
                                mapping.is_active && isMappingPaused(mapping)
                                  ? 'h-4 w-4 text-amber-600'
                                  : 'h-4 w-4'
                              }
                              suppressHydrationWarning
                            />
                          </Button>
                          <Button
                            variant="ghost"
                            size="icon"
                            onClick={() => handleEditMapping(mapping)}
                            title={tCommon('edit')}
                          >
                            <Pencil className="h-4 w-4" suppressHydrationWarning />
                          </Button>
                          <Button
                            variant="ghost"
                            size="icon"
                            onClick={() => handleDeleteMapping(mapping)}
                            title={tCommon('delete')}
                          >
                            <Trash2
                              className="h-4 w-4 text-destructive"
                              suppressHydrationWarning
                            />
                          </Button>
                        </div>
                      </TableCell>
                  </>)}
                    </SortableTableRow>
                  );
                })}
                  </SortableContext>
                </DndContext>
              </TableBody>
            </Table>
          ) : (
            <p className="py-8 text-center text-muted-foreground">
              {t('detail.noProviders')}
            </p>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{t('detail.providerStats')}</CardTitle>
        </CardHeader>
        <CardContent>
          {providerStats.length > 0 ? (
            <Table>
              <TableHeader>
                <TableRow>
                  {model.strategy === 'priority' && <TableHead className="w-8" />}
                  <TableHead>{t('detail.provider')}</TableHead>
                  <TableHead>{t('detail.targetModel')}</TableHead>
                  <TableHead>{t('detail.avgResponse')}</TableHead>
                  <TableHead>{t('detail.avgFirstToken')}</TableHead>
                  <TableHead>{t('detail.success')}</TableHead>
                  <TableHead>{t('detail.failure')}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {providerStats.map((stat: ModelProviderStats) => (
                  <TableRow key={`${stat.provider_name}-${stat.target_model}`}>
                    <TableCell className="font-medium">{stat.provider_name}</TableCell>
                    <TableCell>
                      <code className="text-sm">{stat.target_model}</code>
                    </TableCell>
                    <TableCell className="text-muted-foreground">
                      {formatDuration(stat.avg_response_time_ms ?? null)}
                    </TableCell>
                    <TableCell className="text-muted-foreground">
                      {formatDuration(stat.avg_first_byte_time_ms ?? null)}
                    </TableCell>
                    <TableCell className="text-muted-foreground">
                      {formatRate(stat.success_rate)}
                    </TableCell>
                    <TableCell className="text-muted-foreground">
                      {formatRate(stat.failure_rate)}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          ) : (
            <p className="py-8 text-center text-muted-foreground">
              {t('detail.noStats')}
            </p>
          )}
        </CardContent>
      </Card>

      <ModelProviderForm
        open={formOpen}
        onOpenChange={setFormOpen}
        requestedModel={requestedModel}
        providers={providerNames}
        defaultPrices={{ input_price: model.input_price ?? null, output_price: model.output_price ?? null }}
        mapping={editingMapping}
        modelType={modelType}
        onSubmit={handleSubmit}
        loading={createMutation.isPending || updateMutation.isPending}
      />

      {supportsModelTest && (
        <ModelTestDialog
          open={testDialogOpen}
          onOpenChange={setTestDialogOpen}
          requestedModel={requestedModel}
        />
      )}

      <ModelMatchDialog
        open={matchDialogOpen}
        onOpenChange={setMatchDialogOpen}
        requestedModel={requestedModel}
      />

      <ProviderAvailabilityDialog
        open={availabilityDialogOpen}
        onOpenChange={setAvailabilityDialogOpen}
        mapping={availabilityMapping}
        onSubmit={handleAvailabilitySubmit}
        loading={updateMutation.isPending}
      />

      <ConfirmDialog
        open={deleteDialogOpen}
        onOpenChange={setDeleteDialogOpen}
        title={t('detail.deleteProviderConfigTitle')}
        description={t('detail.deleteProviderConfigDescription', {
          name: deletingMapping?.provider_name ?? '',
        })}
        confirmText={tCommon('delete')}
        onConfirm={handleConfirmDelete}
        destructive
        loading={deleteMutation.isPending}
      />

      <Dialog open={copyDialogOpen} onOpenChange={setCopyDialogOpen}>
        <DialogContent className="sm:max-w-[400px]">
          <DialogHeader>
            <DialogTitle>{t('actions.copyModel')}</DialogTitle>
            <DialogDescription>{t('detail.copyModelDescription')}</DialogDescription>
          </DialogHeader>
          <div className="space-y-2">
            <Label>{t('form.requestedModelLabel')}</Label>
            <Input
              value={copyName}
              onChange={(e) => setCopyName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') handleConfirmCopy();
              }}
              autoFocus
            />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setCopyDialogOpen(false)} disabled={copying}>
              {tCommon('cancel')}
            </Button>
            <Button onClick={handleConfirmCopy} disabled={copying || !copyName.trim()}>
              {copying ? t('actions.copying') : tCommon('save')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
