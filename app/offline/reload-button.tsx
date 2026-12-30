'use client';

import { RefreshCw } from 'lucide-react';
import { Button } from '@/components/ui/button';

export function OfflineReloadButton() {
  return (
    <Button
      type="button"
      className="w-full min-h-[44px] gap-2"
      onClick={() => window.location.reload()}
    >
      <RefreshCw className="size-4" aria-hidden="true" />
      <span>再読み込み</span>
    </Button>
  );
}
