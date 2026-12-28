'use client';

import React, { useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter, DialogDescription,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { copyModel } from '@/lib/api/models';
import { getApiErrorMessage } from '@/lib/api/error';

interface CopyModelDialogProps {
  source: string;
  onClose: () => void;
  onCopied: (newName: string) => void;
}

export function CopyModelDialog({ source, onClose, onCopied }: CopyModelDialogProps) {
  const t = useTranslations('models');
  const tCommon = useTranslations('common');
  const queryClient = useQueryClient();
  const [name, setName] = useState(`${source}_copy`);
  const [copying, setCopying] = useState(false);
  const submitting = useRef(false);
  const newName = name.trim();
  const invalid = !newName || newName === source || Array.from(newName).length > 100;

  const confirm = async () => {
    if (invalid || submitting.current) return;
    submitting.current = true;
    setCopying(true);
    try {
      const result = await copyModel(source, newName);
      if (!result.success) throw new Error(t('detail.copyFailed'));
    } catch (error) {
      toast.error(getApiErrorMessage(error, t('detail.copyFailed')));
      submitting.current = false;
      setCopying(false);
      return;
    }
    toast.success(t('detail.copySuccess', { name: newName }));
    void queryClient.invalidateQueries({ queryKey: ['models', 'list'], refetchType: 'none' });
    void queryClient.invalidateQueries({ queryKey: ['models', 'alias-targets'] });
    void queryClient.invalidateQueries({ queryKey: ['model-providers'] });
    // A previously deleted model may have used this name within the cache lifetime.
    const params = { requested_model: newName };
    for (const key of [['detail', newName], ['match', newName], ['stats', params], ['provider-stats', params]]) {
      queryClient.removeQueries({ queryKey: ['models', ...key], exact: true });
    }
    onCopied(newName);
    onClose();
  };

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !submitting.current) onClose(); }}>
      <DialogContent className="sm:max-w-[400px]">
        <DialogHeader>
          <DialogTitle>{t('actions.copyModel')}</DialogTitle>
          <DialogDescription>{t('detail.copyModelDescription')}</DialogDescription>
        </DialogHeader>
        <div className="space-y-2">
          <Label htmlFor="copy-model-name">{t('form.requestedModelLabel')}</Label>
          <Input
            id="copy-model-name"
            value={name}
            disabled={copying}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.nativeEvent.isComposing) void confirm();
            }}
            autoFocus
          />
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={copying}>
            {tCommon('cancel')}
          </Button>
          <Button onClick={confirm} disabled={copying || invalid}>
            {copying ? t('actions.copying') : tCommon('save')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
