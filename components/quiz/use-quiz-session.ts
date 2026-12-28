'use client';

import { useCallback, useMemo } from 'react';
import type { MapLoadErrorReason } from '@/lib/map/map-loaders';
import type { Municipality } from '@/lib/quiz/municipality-data';
import { buildDesignatedCityPopulationMap } from '@/lib/quiz/municipality-population';
import { useQuizState, type FeedbackState, type QuizCompleteHandler } from './use-quiz-state';
import { useQuizTimer } from './use-quiz-timer';
import { useQuizActions } from './use-quiz-actions';
import { usePrefersReducedMotion } from '@/lib/hooks/usePrefersReducedMotion';
import { useQuestionIntro } from './hud/use-question-intro';

export type { FeedbackState, QuizCompleteHandler };

export interface ModeAQuestion {
  kind: 'A';
  name: string;
  instances: Municipality[];
  correctPrefectures: Set<string>;
}

export interface SingleQuestion {
  kind: 'BCD';
  mode: 'B' | 'C' | 'D';
  municipality: Municipality;
  choices: string[];
}

export type Question = ModeAQuestion | SingleQuestion;

export interface UseQuizSessionProps {
  readonly questions: readonly Question[];
  readonly allMunicipalities: readonly Municipality[];
  readonly onComplete: QuizCompleteHandler;
}

function useModeDErrorHandlers(
  setModeDMapError: React.Dispatch<React.SetStateAction<MapLoadErrorReason | null>>,
  setRetryNonce: React.Dispatch<React.SetStateAction<number>>,
) {
  const handleModeDMapError = useCallback(
    (reason: MapLoadErrorReason) => {
      setModeDMapError((prev) => (prev === 'fatal' ? 'fatal' : reason));
    },
    [setModeDMapError],
  );

  const handleModeDMapRetry = useCallback(() => {
    setModeDMapError(null);
    setRetryNonce((n) => n + 1);
  }, [setModeDMapError, setRetryNonce]);

  return { handleModeDMapError, handleModeDMapRetry };
}

export function useQuizSession({
  questions,
  allMunicipalities,
  onComplete,
}: Readonly<UseQuizSessionProps>) {
  const state = useQuizState(questions.length, onComplete);
  const currentQuestion = state.qIdx < questions.length ? questions.at(state.qIdx) ?? null : null;

  const designatedCityMap = useMemo(
    () => buildDesignatedCityPopulationMap(allMunicipalities),
    [allMunicipalities],
  );

  const actions = useQuizActions({ currentQuestion, allMunicipalities, state });
  const { setSelectedPrefectures, setModeDMapError, setRetryNonce, feedback } = state;
  const { handleTimeout, isTapGuarded } = actions;
  const streak = state.currentStreak;

  const handlePrefectureTap = useCallback((name: string) => {
    if (feedback !== 'idle' || isTapGuarded()) return;
    setSelectedPrefectures((prev) => {
      const next = new Set(prev);
      if (next.has(name)) next.delete(name);
      else next.add(name);
      return next;
    });
  }, [feedback, isTapGuarded, setSelectedPrefectures]);

  const handleClearPrefectures = useCallback(() => {
    if (feedback !== 'idle' || isTapGuarded()) return;
    setSelectedPrefectures(new Set());
  }, [feedback, isTapGuarded, setSelectedPrefectures]);

  const { handleModeDMapError, handleModeDMapRetry } = useModeDErrorHandlers(
    setModeDMapError,
    setRetryNonce,
  );

  const handleTimeoutCallback = useCallback(() => { void handleTimeout(); }, [handleTimeout]);

  const reducedMotion = usePrefersReducedMotion();
  const intro = useQuestionIntro(state.qIdx, reducedMotion);

  const { timeLeft } = useQuizTimer({
    currentQuestion,
    feedback: state.feedback,
    modeDMapError: state.modeDMapError,
    qIdx: state.qIdx,
    onTimeout: handleTimeoutCallback,
    // 導入表示が終わるまで持ち時間を減らさない。解答時間の起点は state 側にあり、
    // ここでは触らない。
    armed: intro.settled,
  });

  return {
    ...actions,
    ...state,
    currentQuestion,
    timeLeft,
    intro,
    streak,
    designatedCityMap,
    handlePrefectureTap,
    handleClearPrefectures,
    handleModeDMapError,
    handleModeDMapRetry,
  };
}
