'use client';

import { useSyncExternalStore } from 'react';
import { WifiOff } from 'lucide-react';

function subscribeConnectivity(onStoreChange: () => void): () => void {
  window.addEventListener('online', onStoreChange);
  window.addEventListener('offline', onStoreChange);
  return () => {
    window.removeEventListener('online', onStoreChange);
    window.removeEventListener('offline', onStoreChange);
  };
}

function getClientOnlineSnapshot(): boolean {
  return typeof navigator === 'undefined' ? true : navigator.onLine;
}

function getServerOnlineSnapshot(): boolean {
  return true;
}

export function OfflineBanner() {
  const isOnline = useSyncExternalStore(
    subscribeConnectivity,
    getClientOnlineSnapshot,
    getServerOnlineSnapshot,
  );

  if (isOnline) {
    return null;
  }

  return (
    <div
      role="status"
      aria-live="polite"
      className="fixed top-0 left-0 right-0 z-40 bg-amber-500/10 border-b border-amber-500/30 backdrop-blur-sm"
    >
      <div className="max-w-md mx-auto px-4 min-h-[40px] flex items-center justify-center gap-2">
        <WifiOff className="size-4 shrink-0 text-amber-400" aria-hidden="true" />
        <p className="text-xs font-medium text-amber-300 truncate">
          オフラインです。通信が復帰すると自動で再開します
        </p>
      </div>
    </div>
  );
}
