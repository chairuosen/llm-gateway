/**
 * Model Detail Page
 * Displays model mapping details and provider configurations
 */

'use client';

import React, { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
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
import { ArrowLeft, Plus, Pencil, Trash2, RefreshCw, Copy as CopyIcon } from 'lucide-react';
import {
  BillingDisplay,
  ModelProviderForm,
  ModelMatchDialog,
  ModelTestDialog,
} from '@/components/models';
import { ConfirmDialog, LoadingSpinner, ErrorState } from '@/components/common';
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
  useProviders,
  useCreateModel,
  useCreateModelProvider,
  useUpdateModelProvider,
  useDeleteModelProvider,
} from '@/lib/hooks';
import { resetCircuitBreaker, getCircuitBreakerStates, resetMappingCircuitBreaker, openMappingCircuitBreaker, CircuitBreakerState } from '@/lib/api';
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
import { GripVertical } from 'lucide-react';
import { bulkReorderProviders } from '@/lib/api';

function protocolLabel(
  protocol: ProtocolType,
  configs: ReturnType<typeof useProviderProtocolConfigs>['configs']
) {
  return getProviderProtocolLabel(protocol, configs);
}

function roundUpTo4Decimals(value: number) {
  const factor = 10000;
  return Math.round((value + Number.EPSILON) * factor) / factor;
}

function formatUsdCeil4(value: number | null | undefined) {
  if (value === null || value === undefined) return '-';
  const num = Number(value);
  if (Number.isNaN(num)) return '-';
  return `$${roundUpTo4Decimals(num).toFixed(4)}`;
}

function formatPrice(value: number | null | undefined) {
  return formatUsdCeil4(value);
}

function formatRate(value: number | null | undefined) {
  if (value === null || value === undefined) return '-';
  return `${(value * 100).toFixed(1)}%`;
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
  const [cbResetting, setCbResetting] = useState(false);
  const [cbStates, setCbStates] = useState<Record<string, CircuitBreakerState>>({});
  const [cbTogglingId, setCbTogglingId] = useState<number | null>(null);
  const [statusTogglingId, setStatusTogglingId] = useState<number | null>(null);
  const cbPollRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const [orderedProviders, setOrderedProviders] = useState<ModelMappingProvider[]>([]);

  const sensors = useSensors(
    useSensor(PointerSensor),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  const fetchCbStates = useCallback(async () => {
    try {
      const states = await getCircuitBreakerStates();
      setCbStates(states);
    } catch {
      // silent fail – CB states are best-effort
    }
  }, []);

  useEffect(() => {
    fetchCbStates();
    cbPollRef.current = setInterval(fetchCbStates, 15000);
    return () => { if (cbPollRef.current) clearInterval(cbPollRef.current); };
  }, [fetchCbStates]);

  const handleResetCircuitBreaker = async () => {
    setCbResetting(true);
    try {
      await resetCircuitBreaker();
      toast.success(t('detail.circuitBreakerReset'));
      await fetchCbStates();
    } catch {
      toast.error(t('detail.circuitBreakerResetFailed'));
    } finally {
      setCbResetting(false);
    }
  };

  const handleToggleMappingCb = async (mappingId: number, currentStatus: string) => {
    setCbTogglingId(mappingId);
    try {
      if (currentStatus === 'CLOSED') {
        await openMappingCircuitBreaker(mappingId);
      } else {
        await resetMappingCircuitBreaker(mappingId);
      }
      await fetchCbStates();
    } catch {
      toast.error(t('detail.circuitBreakerResetFailed'));
    } finally {
      setCbTogglingId(null);
    }
  };

  const handleToggleStatus = async (mapping: ModelMappingProvider) => {
    setStatusTogglingId(mapping.id);
    try {
      await updateMutation.mutateAsync({ id: mapping.id, data: { is_active: !mapping.is_active } });
      refetch();
    } catch {
      // Errors are surfaced via mutation onError toast
    } finally {
      setStatusTogglingId(null);
    }
  };

  const { data: model, isLoading, isError, refetch } = useModel(requestedModel);
  const { data: modelStatsData } = useModelStats({ requested_model: requestedModel });
  const { data: providerStatsData } = useModelProviderStats({ requested_model: requestedModel });
  const { data: providersData } = useProviders();
  const { configs: protocolConfigs } = useProviderProtocolConfigs();
  const providersById = useMemo(() => {
    const entries = providersData?.items?.map((p) => [p.id, p] as const) ?? [];
    return new Map(entries);
  }, [providersData?.items]);

  const createMutation = useCreateModelProvider();
  const updateMutation = useUpdateModelProvider();
  const deleteMutation = useDeleteModelProvider();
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

  const handleDeleteMapping = (mapping: ModelMappingProvider) => {
    setDeletingMapping(mapping);
    setDeleteDialogOpen(true);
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
              priority: provider.priority,
              weight: provider.weight,
              is_active: provider.is_active,
            });
          } catch {
            // Best effort: continue copying other providers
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
  const supportsBilling = modelType === 'chat' || modelType === 'embedding' || modelType === 'images';
  const modelStats = modelStatsData?.find((stat) => stat.requested_model === requestedModel);
  const providerStats = providerStatsData ?? [];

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
            <Button
              variant="ghost"
              size="sm"
              onClick={handleResetCircuitBreaker}
              disabled={cbResetting}
              title={t('detail.circuitBreakerResetTooltip')}
              className="text-muted-foreground hover:text-foreground"
            >
              <RefreshCw className={`mr-1.5 h-3.5 w-3.5 ${cbResetting ? 'animate-spin' : ''}`} suppressHydrationWarning />
              {t('detail.resetCircuitBreaker')}
            </Button>
            {modelType === 'chat' && (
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
                  <TableHead>{t('detail.rules')}</TableHead>
                  <TableHead>{t('detail.status')}</TableHead>
                  <TableHead>{t('detail.circuitBreaker')}</TableHead>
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
                        <div className="flex items-center gap-2">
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
                            cachedOutputPrice={mapping.cached_output_price}
                          />
                        </TableCell>
                      )}
                      <TableCell>{mapping.priority}</TableCell>
                      <TableCell>{mapping.weight}</TableCell>
                      <TableCell>
                        {mapping.provider_rules ? (
                          <Badge variant="outline" className="text-blue-600">
                            {t('detail.configured')}
                          </Badge>
                        ) : (
                          <span className="text-muted-foreground">-</span>
                        )}
                      </TableCell>
                      <TableCell>
                        <TooltipProvider>
                          <Tooltip>
                            <TooltipTrigger asChild>
                              <button
                                className="cursor-pointer"
                                disabled={statusTogglingId === mapping.id}
                                onClick={() => handleToggleStatus(mapping)}
                                title={t('detail.toggleStatusTooltip')}
                              >
                                <Badge className={`${mappingStatus.className} ${statusTogglingId === mapping.id ? 'opacity-50' : 'hover:opacity-80'}`}>
                                  {mappingStatus.text}
                                </Badge>
                              </button>
                            </TooltipTrigger>
                            <TooltipContent>
                              {isProviderDisabledWhileMappingActive
                                ? t('detail.providerDisabledTooltip')
                                : t('detail.toggleStatusTooltip')}
                            </TooltipContent>
                          </Tooltip>
                        </TooltipProvider>
                      </TableCell>
                      <TableCell>
                        {(() => {
                          const cbKey = `mapping:${mapping.id}`;
                          const cbState = cbStates[cbKey];
                          const status = cbState?.status ?? 'CLOSED';
                          const isOpen = status === 'OPEN';
                          const isHalfOpen = status === 'HALF_OPEN';
                          const isClosed = status === 'CLOSED';
                          const isToggling = cbTogglingId === mapping.id;
                          const badgeClass = isClosed
                            ? 'border-transparent bg-green-500/15 text-green-700 dark:text-green-400'
                            : isOpen
                            ? 'border-transparent bg-red-500/15 text-red-700 dark:text-red-300'
                            : 'border-transparent bg-amber-500/15 text-amber-700 dark:text-amber-300';
                          const label = isClosed
                            ? t('detail.cbClosed')
                            : isHalfOpen
                            ? t('detail.cbHalfOpen')
                            : t('detail.cbOpen');
                          const tooltip = isClosed
                            ? t('detail.cbClosedTooltip')
                            : t('detail.cbResetTooltip', { failures: cbState?.consecutive_failures ?? 0 });
                          return (
                            <TooltipProvider>
                              <Tooltip>
                                <TooltipTrigger asChild>
                                  <button
                                    className="cursor-pointer"
                                    disabled={isToggling}
                                    onClick={() => handleToggleMappingCb(mapping.id, status)}
                                  >
                                    <Badge className={`text-xs ${isToggling ? 'opacity-50' : 'hover:opacity-80'} ${badgeClass}`}>
                                      {label}
                                      {isOpen && cbState?.opened_seconds_ago != null && (
                                        <span className="ml-1 opacity-70">{Math.floor(cbState.opened_seconds_ago)}s</span>
                                      )}
                                    </Badge>
                                  </button>
                                </TooltipTrigger>
                                <TooltipContent>{tooltip}</TooltipContent>
                              </Tooltip>
                            </TooltipProvider>
                          );
                        })()}
                      </TableCell>
                      <TableCell className="text-right">
                        <div className="flex justify-end gap-2">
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
        providers={providersData?.items || []}
        defaultPrices={{ input_price: model.input_price ?? null, output_price: model.output_price ?? null }}
        mapping={editingMapping}
        modelType={modelType}
        onSubmit={handleSubmit}
        loading={createMutation.isPending || updateMutation.isPending}
      />

      {modelType === 'chat' && (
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
