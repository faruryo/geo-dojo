'use client';

import { useEffect, useRef, useState } from 'react';
import {
  ComposableMap,
  useGeographies,
  Geography,
  createCoordinates,
} from '@vnedyalk0v/react19-simple-maps';
import type { Topology } from 'topojson-specification';
import { Plus, Minus, RotateCcw } from 'lucide-react';

import { useCanHover } from '@/lib/hooks/useCanHover';
import { calculateFocusTransform } from '@/lib/map/autofocus-bounds';
import { loadJapanTopology } from '@/lib/map/map-loaders';
import {
  JAPAN_PROJECTION_CENTER,
  JAPAN_PROJECTION_SCALE,
  JAPAN_VIEWBOX_HEIGHT,
  JAPAN_VIEWBOX_WIDTH,
} from '@/lib/map/japan-projection';
import { MapErrorPanel } from './map-error-panel';

/** マウスでのパン開始閾値（px） */
const PAN_SLOP_MOUSE_PX = 8;
/** タッチでのパン開始閾値。指の腹タップの微小ズレで didDrag にならないよう緩める */
const PAN_SLOP_TOUCH_PX = 16;
/** ドラッグ後に遅延 click が来ない端末向け。これを過ぎたら suppressNextClick を自動解除 */
const SUPPRESS_CLICK_AFTER_DRAG_MS = 300;

interface JapanMapProps {
  onPrefectureClick: (name: string) => void;
  highlightCorrect?: string | string[];
  highlightWrong?: string;
  selectedNames?: string[];
  isIncorrect?: boolean;
  qIdx?: number;
}

export function JapanMap({
  onPrefectureClick,
  highlightCorrect,
  highlightWrong,
  selectedNames,
  isIncorrect = false,
  qIdx,
}: JapanMapProps) {
  const [topology, setTopology] = useState<Topology | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [retryNonce, setRetryNonce] = useState(0);
  const [scale, setScale] = useState(1);
  const [translate, setTranslate] = useState({ x: 0, y: 0 });

  const containerRef = useRef<HTMLDivElement>(null);
  const dragState = useRef<{ startX: number; startY: number; tx: number; ty: number } | null>(null);
  // タッチ端末の2本指ピンチ用。touch-none でブラウザ標準ズームを殺しているので
  // PointerEvent を pointerId ごとに追跡して自前でピンチズーム/パンする（B009）
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const pinchState = useRef<{
    startDist: number;
    startScale: number;
    startMid: { x: number; y: number };
    startTranslate: { x: number; y: number };
  } | null>(null);
  const didDrag = useRef(false);
  const suppressNextClick = useRef(false);
  const suppressClickTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  function clearSuppressClickTimer() {
    if (suppressClickTimer.current !== null) {
      clearTimeout(suppressClickTimer.current);
      suppressClickTimer.current = null;
    }
  }

  function disarmSuppressNextClick() {
    suppressNextClick.current = false;
    clearSuppressClickTimer();
  }

  function armSuppressNextClick() {
    suppressNextClick.current = true;
    clearSuppressClickTimer();
    suppressClickTimer.current = setTimeout(() => {
      suppressNextClick.current = false;
      suppressClickTimer.current = null;
    }, SUPPRESS_CLICK_AFTER_DRAG_MS);
  }

  useEffect(() => {
    let cancelled = false;
    setLoadError(false);
    void loadJapanTopology()
      .then((data) => {
        if (!cancelled) setTopology(data);
      })
      .catch((err: unknown) => {
        console.error('JapanMap load error:', err);
        if (!cancelled) setLoadError(true);
      });
    return () => {
      cancelled = true;
    };
  }, [retryNonce]);

  // ── Autofocus to correct + wrong prefectures on incorrect feedback (B006) ──
  useEffect(() => {
    if (!isIncorrect || !topology || !containerRef.current) return;
    let correctArr: string[] = [];
    if (Array.isArray(highlightCorrect)) {
      correctArr = highlightCorrect;
    } else if (highlightCorrect) {
      correctArr = [highlightCorrect];
    }
    const targets = Array.from(new Set([...correctArr, ...(selectedNames ?? [])]));
    if (targets.length === 0) return;

    const rect = containerRef.current.getBoundingClientRect();
    const { scale: targetScale, translate: targetTranslate } = calculateFocusTransform({
      targetNames: targets,
      topology,
      containerWidth: rect.width || 375,
      containerHeight: rect.height || 500,
    });

    setScale(targetScale);
    setTranslate(targetTranslate);
  }, [isIncorrect, topology, highlightCorrect, selectedNames]);

  const prevQIdxRef = useRef<number | undefined>(qIdx);

  // ── Reset map framing on qIdx change for a new question (FR-03.2) ──
  useEffect(() => {
    if (prevQIdxRef.current !== undefined && prevQIdxRef.current !== qIdx && !isIncorrect) {
      setScale(1);
      setTranslate({ x: 0, y: 0 });
    }
    prevQIdxRef.current = qIdx;
  }, [qIdx, isIncorrect]);

  function midpointOf(points: { x: number; y: number }[]) {
    const [p1, p2] = points;
    return { x: (p1.x + p2.x) / 2, y: (p1.y + p2.y) / 2 };
  }

  // 現在のポインタ位置と表示状態を基準にピンチ追跡を開始/再開する。
  // 指の本数が増減したら毎回呼び直し、基準ズレによる表示ジャンプを防ぐ
  function startPinch() {
    const pts = [...pointers.current.values()];
    pinchState.current = {
      startDist: Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y),
      startScale: scale,
      startMid: midpointOf(pts),
      startTranslate: translate,
    };
  }

  function handlePointerDown(e: React.PointerEvent) {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.current.size >= 2) {
      startPinch();
      dragState.current = null;
      didDrag.current = true; // ピンチ中〜直後の click で誤選択させない
    } else {
      dragState.current = { startX: e.clientX, startY: e.clientY, tx: translate.x, ty: translate.y };
      didDrag.current = false;
    }
  }

  function handlePointerMove(e: React.PointerEvent) {
    if (!pointers.current.has(e.pointerId)) return;
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });

    if (pinchState.current && pointers.current.size >= 2) {
      const ps = pinchState.current;
      const pts = [...pointers.current.values()];
      const dist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
      const rect = containerRef.current?.getBoundingClientRect();
      if (dist === 0 || ps.startDist === 0 || !rect) return;

      const newScale = Math.min(8, Math.max(1, ps.startScale * (dist / ps.startDist)));
      // transformOrigin が中央固定なので、指の中点を不動点に保つよう translate を補正する。
      // 画面座標: screen = center + translate + scale * (content - center) より
      //   t1 = (mid1 - c) - (s1 / s0) * ((mid0 - c) - t0)
      const ratio = newScale / ps.startScale;
      const c = { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
      const mid = midpointOf(pts);
      setScale(newScale);
      setTranslate({
        x: mid.x - c.x - ratio * (ps.startMid.x - c.x - ps.startTranslate.x),
        y: mid.y - c.y - ratio * (ps.startMid.y - c.y - ps.startTranslate.y),
      });
      return;
    }

    if (!dragState.current) return;
    const dx = e.clientX - dragState.current.startX;
    const dy = e.clientY - dragState.current.startY;
    const slop = e.pointerType === 'touch' ? PAN_SLOP_TOUCH_PX : PAN_SLOP_MOUSE_PX;
    if (Math.abs(dx) > slop || Math.abs(dy) > slop) {
      didDrag.current = true;
      setTranslate({ x: dragState.current.tx + dx, y: dragState.current.ty + dy });
    }
  }

  function handlePointerUp(e: React.PointerEvent) {
    // タッチは up の後に leave も届くため、未追跡ポインタの重複処理を弾く
    if (!pointers.current.delete(e.pointerId)) return;
    if (pointers.current.size >= 2) {
      // 3本→2本などに減ってもピンチ継続（基準を再設定して飛びを防ぐ）
      startPinch();
    } else if (pointers.current.size === 1) {
      pinchState.current = null;
      // ピンチから片指に戻ったらドラッグパンとして継続（基準を再設定して飛びを防ぐ）
      const [p] = [...pointers.current.values()];
      dragState.current = { startX: p.x, startY: p.y, tx: translate.x, ty: translate.y };
    } else {
      pinchState.current = null;
      dragState.current = null;
      // 遅れて届く click を1回抑止。非ドラッグのタップ完了時は stale な抑止を解除する。
      if (didDrag.current) {
        armSuppressNextClick();
      } else if (suppressNextClick.current) {
        disarmSuppressNextClick();
      }
    }
  }

  // タッチは pointerdown 時の暗黙キャプチャで領域外でも up/cancel が届くが、
  // マウスはキャプチャなし（click の retarget を避けるため）なので leave で後始末する
  function handlePointerLeave(e: React.PointerEvent) {
    if (e.pointerType === 'mouse') handlePointerUp(e);
  }

  // Native wheel listener with { passive: false } — React's onWheel is passive
  // by default and silently ignores preventDefault(), letting the page scroll.
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    function onWheel(e: WheelEvent) {
      e.preventDefault();
      setScale((s) => Math.min(8, Math.max(1, s * (e.deltaY < 0 ? 1.15 : 0.87))));
    }
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [topology]);

  useEffect(() => () => clearSuppressClickTimer(), []);

  function zoomIn()  { setScale((s) => Math.min(8, s * 2)); }
  function zoomOut() { setScale((s) => Math.max(1, s / 2)); }
  function reset()   { setScale(1); setTranslate({ x: 0, y: 0 }); }

  if (loadError) {
    return (
      <MapErrorPanel
        reason="transient"
        onRetry={() => {
          setLoadError(false);
          setRetryNonce((n) => n + 1);
        }}
      />
    );
  }

  if (!topology) {
    return <div className="w-full h-full bg-muted animate-pulse" />;
  }

  return (
    <div className="japan-map relative w-full h-full overflow-hidden">
      <div
        ref={containerRef}
        className="w-full h-full cursor-grab active:cursor-grabbing touch-none"
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        onPointerLeave={handlePointerLeave}
      >
        <div
          className="w-full h-full"
          style={{
            transform: `translate(${translate.x}px, ${translate.y}px) scale(${scale})`,
            transformOrigin: 'center center',
            transition: dragState.current || pinchState.current ? 'none' : 'transform 0.5s ease-out',
          }}
        >
          <ComposableMap
            projection="geoMercator"
            projectionConfig={{
              center: createCoordinates(JAPAN_PROJECTION_CENTER[0], JAPAN_PROJECTION_CENTER[1]),
              scale: JAPAN_PROJECTION_SCALE,
            }}
            width={JAPAN_VIEWBOX_WIDTH}
            height={JAPAN_VIEWBOX_HEIGHT}
            className="w-full h-full"
          >
            <PrefectureGeographies
              topology={topology}
              highlightCorrect={highlightCorrect}
              highlightWrong={highlightWrong}
              selectedNames={selectedNames}
              isIncorrect={isIncorrect}
              onPrefectureClick={(name) => {
                if (didDrag.current || suppressNextClick.current) {
                  disarmSuppressNextClick();
                  return;
                }
                onPrefectureClick(name);
              }}
            />
          </ComposableMap>
        </div>
      </div>

      {/* ズームコントロール */}
      <div className="absolute right-2 top-1/2 flex -translate-y-1/2 flex-col gap-1">
        {[{ fn: zoomIn, icon: <Plus size={16} />, label: 'ズームイン' },
          { fn: zoomOut, icon: <Minus size={16} />, label: 'ズームアウト' },
          { fn: reset, icon: <RotateCcw size={14} />, label: 'リセット' }].map(({ fn, icon, label }) => (
          <button
            key={label}
            onClick={fn}
            className="w-11 h-11 rounded-lg bg-background/80 border border-border flex items-center justify-center hover:bg-background transition-colors"
            aria-label={label}
          >
            {icon}
          </button>
        ))}
      </div>
    </div>
  );
}

function resolvePrefectureFills(isCorrect: boolean, isWrong: boolean, isSelected: boolean) {
  if (isCorrect) return { base: '#4a7c59', hover: '#4a7c59' };
  if (isWrong) return { base: '#ef4444', hover: '#ef4444' };
  if (isSelected) return { base: '#3b82f6', hover: '#60a5fa' };
  return { base: '#2a2a2a', hover: '#3a3a3a' };
}

// Geographies 1.2.1 は children が変わるたびに内部のコンポーネント型を作り直す。
// タイマーなどの親更新でタップ対象が消えないよう、同じ hook で直接描画する。
function PrefectureGeographies({
  topology, highlightCorrect, highlightWrong, selectedNames, isIncorrect, onPrefectureClick,
}: Pick<JapanMapProps, 'highlightCorrect' | 'highlightWrong' | 'selectedNames' | 'isIncorrect' | 'onPrefectureClick'> & {
  topology: Topology;
}) {
  const { geographies } = useGeographies({ geography: topology });
  const canHover = useCanHover();
  const correctSet = new Set(
    Array.isArray(highlightCorrect) ? highlightCorrect : highlightCorrect ? [highlightCorrect] : [],
  );
  const selectedSet = new Set(selectedNames ?? []);
  return (
    <g className="rsm-geographies">
      {geographies.map((geo) => {
        const name = (geo.properties as { nam_ja: string }).nam_ja;
        const isCorrect = correctSet.has(name);
        const isWrong = name === highlightWrong;
        const isSelected = selectedSet.has(name);
        const { base, hover } = resolvePrefectureFills(isCorrect, isWrong, isSelected);
        const defaultStyle = {
          fill: base,
          stroke: '#444',
          strokeWidth: 0.5,
          outline: 'none',
          cursor: 'pointer',
        };
        const hoverStyle = {
          fill: hover,
          stroke: '#555',
          strokeWidth: 0.5,
          outline: 'none',
          cursor: 'pointer',
        };
        const pressedStyle = { fill: '#2d5a3d', outline: 'none', cursor: 'pointer' };
        return (
          <Geography
            key={name || geo.rsmKey}
            geography={geo}
            tabIndex={-1}
            onClick={() => onPrefectureClick(name)}
            className={isCorrect && !isIncorrect ? 'motion-safe:animate-pulse' : undefined}
            style={{
              default: defaultStyle,
              hover: canHover ? hoverStyle : defaultStyle,
              pressed: canHover ? pressedStyle : defaultStyle,
            }}
          />
        );
      })}
    </g>
  );
}
