// @vitest-environment happy-dom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ImmersiveQuizView } from '@/components/quiz/hud/immersive-quiz-view';
import { nextModeDMapErrorOnAdvance, useQuizState } from '@/components/quiz/use-quiz-state';
import type { SingleQuestion } from '@/components/quiz/use-quiz-session';
import { resolveIntroPlan } from '@/lib/quiz/hud-metrics';
import type { MapLoadErrorReason } from '@/lib/map/map-loaders';
import type { Municipality } from '@/lib/quiz/municipality-data';

(globalThis as unknown as Record<string, boolean>).IS_REACT_ACT_ENVIRONMENT = true;

let mapMountCount = 0;
let latestOnLoadError: ((reason: MapLoadErrorReason) => void) | null = null;

vi.mock('@/components/quiz/views/municipality-map-view', () => ({
  MunicipalityMapView: ({ onLoadError }: { onLoadError: (reason: MapLoadErrorReason) => void }) => {
    React.useEffect(() => {
      mapMountCount += 1;
      latestOnLoadError = onLoadError;
    }, [onLoadError]);
    return <div data-testid="stage-map-d" />;
  },
}));

function makeWard(code: string, name: string): Municipality {
  return {
    code,
    name,
    prefecture: '北海道',
    region: '北海道',
    lat: 43,
    lng: 141,
    population: 200000,
    difficulty: 'easy',
    kana: 'さっぽろし',
  } as Municipality;
}

const modeDQuestions: readonly SingleQuestion[] = [
  {
    kind: 'BCD',
    mode: 'D',
    municipality: makeWard('01101', '札幌市'),
    choices: ['札幌市', '旭川市', '函館市', '小樽市'],
  },
  {
    kind: 'BCD',
    mode: 'D',
    municipality: makeWard('01102', '札幌市'),
    choices: ['札幌市', '旭川市', '函館市', '小樽市'],
  },
];

describe('nextModeDMapErrorOnAdvance', () => {
  it('resets transient errors and latches fatal errors across questions', () => {
    expect(nextModeDMapErrorOnAdvance(null)).toBeNull();
    expect(nextModeDMapErrorOnAdvance('transient')).toBeNull();
    expect(nextModeDMapErrorOnAdvance('fatal')).toBe('fatal');
  });
});

describe('Mode D error recovery in ImmersiveQuizView + useQuizState', () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    mapMountCount = 0;
    latestOnLoadError = null;
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
  });

  it('recovers from transient error on retry without calling handleChoice(mode="C")', () => {
    const handleChoice = vi.fn();
    const onAbort = vi.fn();

    function Harness() {
      const state = useQuizState(modeDQuestions.length, vi.fn());
      const currentQuestion = modeDQuestions[state.qIdx] ?? null;
      const handleModeDMapError = React.useCallback(
        (reason: MapLoadErrorReason) => {
          state.setModeDMapError((prev) => (prev === 'fatal' ? 'fatal' : reason));
        },
        [state],
      );
      const handleModeDMapRetry = React.useCallback(() => {
        state.setModeDMapError(null);
        state.setRetryNonce((n) => n + 1);
      }, [state]);

      return (
        <ImmersiveQuizView
          questions={modeDQuestions}
          onAbort={onAbort}
          session={{
            ...state,
            currentQuestion,
            timeLeft: 30,
            streak: 0,
            designatedCityMap: new Map(),
            handlePrefectureTap: vi.fn(),
            handleClearPrefectures: vi.fn(),
            handleModeASubmit: vi.fn(),
            handleChoice,
            handleDTap: vi.fn(),
            handleModeDMapError,
            handleModeDMapRetry,
            intro: {
              phase: 'steady',
              plan: resolveIntroPlan(false),
              settled: true,
              requestIntro: vi.fn(),
            },
          }}
        />
      );
    }

    act(() => {
      root.render(<Harness />);
    });
    expect(mapMountCount).toBe(1);

    act(() => {
      latestOnLoadError?.('transient');
    });

    expect(host.querySelector('[data-testid="stage-map-d"]')).toBeNull();
    expect(host.textContent).toContain('地図の読み込みに失敗しました');
    expect(handleChoice).not.toHaveBeenCalled();

    const retryBtn = [...host.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('再試行'),
    );
    expect(retryBtn).toBeDefined();

    act(() => {
      retryBtn?.click();
    });

    expect(host.querySelector('[data-testid="stage-map-d"]')).not.toBeNull();
    expect(mapMountCount).toBe(2);
    expect(handleChoice).not.toHaveBeenCalled();
  });

  it('latches fatal error across advanceQuestion without remounting MunicipalityMapView', () => {
    let triggerAdvance: (() => void) | null = null;
    const handleChoice = vi.fn();

    function Harness() {
      const state = useQuizState(modeDQuestions.length, vi.fn());
      triggerAdvance = () => state.advanceQuestion([]);
      const currentQuestion = modeDQuestions[state.qIdx] ?? null;

      return (
        <ImmersiveQuizView
          questions={modeDQuestions}
          onAbort={vi.fn()}
          session={{
            ...state,
            currentQuestion,
            timeLeft: 30,
            streak: 0,
            designatedCityMap: new Map(),
            handlePrefectureTap: vi.fn(),
            handleClearPrefectures: vi.fn(),
            handleModeASubmit: vi.fn(),
            handleChoice,
            handleDTap: vi.fn(),
            handleModeDMapError: (reason) =>
              state.setModeDMapError((prev) => (prev === 'fatal' ? 'fatal' : reason)),
            handleModeDMapRetry: () => {
              state.setModeDMapError(null);
              state.setRetryNonce((n) => n + 1);
            },
            intro: {
              phase: 'steady',
              plan: resolveIntroPlan(false),
              settled: true,
              requestIntro: vi.fn(),
            },
          }}
        />
      );
    }

    act(() => {
      root.render(<Harness />);
    });
    expect(mapMountCount).toBe(1);

    act(() => {
      latestOnLoadError?.('fatal');
    });
    expect(host.textContent).toContain('地図を表示できません');
    expect(host.querySelector('[data-testid="stage-map-d"]')).toBeNull();

    // Advancing to question 2 must keep fatal latched and NOT remount MunicipalityMapView
    act(() => {
      triggerAdvance?.();
    });

    expect(mapMountCount).toBe(1);
    expect(host.querySelector('[data-testid="stage-map-d"]')).toBeNull();
    expect(host.textContent).toContain('地図を表示できません');
    expect(host.querySelector('header')?.textContent).toContain('2 / 2');
    expect(handleChoice).not.toHaveBeenCalled();
  });
});
