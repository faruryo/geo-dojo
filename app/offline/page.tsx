import type { Metadata } from 'next';
import Link from 'next/link';
import { WifiOff } from 'lucide-react';
import { Card } from '@/components/ui/card';
import { OfflineReloadButton } from './reload-button';

export const metadata: Metadata = {
  title: 'オフライン — GeoDojo',
};

function OfflineEmblem() {
  return (
    <div className="relative mb-6 flex items-center justify-center">
      <div className="w-16 h-16 rounded-full bg-secondary/70 border border-border flex items-center justify-center relative overflow-hidden">
        <svg
          aria-hidden="true"
          className="w-9 h-9 text-foreground/85"
          fill="none"
          viewBox="0 0 48 48"
        >
          <path
            d="M32.5 9.5C34.2 10.2 35.8 11.8 35.2 13.5C34.6 15.2 32.5 15.8 31.2 17.2C29.8 18.6 29.5 20.5 28.1 22.1C26.7 23.7 24.8 24.5 23.2 26.2C21.6 27.9 19.5 28.4 17.8 29.8C16.1 31.2 14.5 33.1 12.8 33.8C11.5 34.3 10.2 33.5 10.5 32.1C10.8 30.7 12.4 29.4 13.8 28.1C15.2 26.8 16.5 25.2 18.2 24.1C19.9 23.0 21.8 21.8 23.2 20.2C24.6 18.6 25.5 16.5 27.1 14.8C28.7 13.1 30.8 8.8 32.5 9.5Z"
            fill="currentColor"
            opacity="0.9"
          />
          <path
            d="M18.5 31.5C19.6 31.2 20.8 32.1 20.4 33.2C20.0 34.3 18.2 35.1 17.1 34.8C16.0 34.5 17.4 31.8 18.5 31.5Z"
            fill="currentColor"
            opacity="0.75"
          />
          <path
            d="M35.5 6.5C36.8 6.8 37.5 8.1 36.8 9.2C36.1 10.3 34.5 9.8 34.1 8.6C33.7 7.4 34.2 6.2 35.5 6.5Z"
            fill="currentColor"
            opacity="0.75"
          />
        </svg>
        <span className="absolute bottom-0 w-4 h-1 rounded-t-full bg-amber-500" />
      </div>
      <div className="absolute -bottom-1 -right-1 w-6 h-6 rounded-full bg-muted border border-border flex items-center justify-center">
        <WifiOff className="size-3.5 text-muted-foreground" aria-hidden="true" />
      </div>
    </div>
  );
}

export default function OfflinePage() {
  return (
    <main className="min-h-dvh flex items-center justify-center px-5 pt-14 pb-8">
      <Card className="w-full max-w-[350px] p-6 gap-0 flex flex-col items-center text-center">
        <OfflineEmblem />
        <p className="text-xs font-medium text-muted-foreground mb-1">GeoDojo</p>
        <h1 className="text-[22px] leading-7 font-semibold tracking-tight text-foreground mb-2">
          オフラインです
        </h1>
        <p className="text-sm leading-5 text-muted-foreground mb-6">
          インターネット接続を確認してから、もう一度お試しください。
        </p>
        <OfflineReloadButton />
        <Link
          href="/"
          className="mt-2 min-h-[44px] px-4 inline-flex items-center justify-center text-sm font-medium text-muted-foreground hover:text-foreground transition-colors rounded-lg"
        >
          ホームに戻る
        </Link>
      </Card>
    </main>
  );
}
