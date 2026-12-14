'use client';

import Link from 'next/link';
import { MapPinOff, RefreshCw } from 'lucide-react';
import type { MapLoadErrorReason } from '@/lib/map/map-loaders';

interface MapErrorPanelProps {
  readonly reason: MapLoadErrorReason;
  readonly onRetry?: () => void;
  readonly onReturnToSetup?: () => void;
  readonly modeCHref?: string;
}

function panelCopy(reason: MapLoadErrorReason): { heading: string; description: string } {
  if (reason === 'fatal') {
    return {
      heading: '地図を表示できません',
      description:
        '地図サービスを利用できないため、このセッションでは地図を表示できません。設定に戻るか、4択のモードCで遊べます。',
    };
  }
  return {
    heading: '地図の読み込みに失敗しました',
    description:
      '一時的な通信エラーの可能性があります。再試行して地図を読み込んでください。',
  };
}

function TransientActions({
  onRetry,
  onReturnToSetup,
}: Readonly<{
  onRetry?: () => void;
  onReturnToSetup?: () => void;
}>) {
  return (
    <div className="flex w-full flex-col gap-3">
      {onRetry && (
        <button
          type="button"
          onClick={onRetry}
          className="flex w-full items-center justify-center gap-2 rounded-lg bg-[#10b981] px-5 py-2.5 text-sm font-semibold text-[#052e16] transition-colors hover:bg-[#34d399] active:scale-[0.98]"
        >
          <RefreshCw size={16} aria-hidden />
          <span>再試行</span>
        </button>
      )}
      {onReturnToSetup && (
        <button
          type="button"
          onClick={onReturnToSetup}
          className="w-full rounded-lg border border-white/20 px-4 py-2.5 text-sm font-semibold text-[#fafafa] transition-colors hover:bg-white/10 active:scale-[0.98]"
        >
          設定に戻る
        </button>
      )}
    </div>
  );
}

function FatalActions({
  onReturnToSetup,
  modeCHref,
}: Readonly<{
  onReturnToSetup?: () => void;
  modeCHref?: string;
}>) {
  return (
    <div className="grid w-full grid-cols-1 gap-3 sm:grid-cols-2">
      {onReturnToSetup && (
        <button
          type="button"
          onClick={onReturnToSetup}
          className="rounded-lg border border-white/20 px-4 py-2.5 text-sm font-semibold text-[#fafafa] transition-colors hover:bg-white/10 active:scale-[0.98]"
        >
          設定に戻る
        </button>
      )}
      {modeCHref && (
        <Link
          href={modeCHref}
          className="flex items-center justify-center rounded-lg bg-[#10b981] px-4 py-2.5 text-sm font-semibold text-[#052e16] transition-colors hover:bg-[#34d399] active:scale-[0.98]"
        >
          モードCで遊ぶ
        </Link>
      )}
    </div>
  );
}

export function MapErrorPanel({
  reason,
  onRetry,
  onReturnToSetup,
  modeCHref,
}: Readonly<MapErrorPanelProps>) {
  const { heading, description } = panelCopy(reason);

  return (
    <div
      role="alert"
      className="flex h-full w-full items-center justify-center bg-[#111111] px-6 py-4"
    >
      <div className="flex w-full max-w-[480px] flex-col items-center rounded-xl border border-white/15 bg-[#1b1b1f] p-6 text-center sm:p-8">
        <div className="mb-4 flex items-center justify-center text-[#fafafa]/70" aria-hidden>
          <MapPinOff size={44} strokeWidth={1.5} />
        </div>
        <h2 className="mb-2 text-base font-semibold text-[#fafafa] sm:text-lg">{heading}</h2>
        <p className="mb-6 text-xs leading-relaxed text-[#fafafa]/80 sm:text-sm">{description}</p>
        {reason === 'fatal' ? (
          <FatalActions onReturnToSetup={onReturnToSetup} modeCHref={modeCHref} />
        ) : (
          <TransientActions onRetry={onRetry} onReturnToSetup={onReturnToSetup} />
        )}
      </div>
    </div>
  );
}
