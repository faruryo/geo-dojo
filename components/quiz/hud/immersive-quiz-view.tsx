'use client';

import type { MapLoadErrorReason } from '@/lib/map/map-loaders';
import { locationLabel } from '@/lib/quiz/location-labels';
import { representativeDifficulty, type Municipality } from '@/lib/quiz/municipality-data';
import { resolveFeedbackItems } from '@/lib/quiz/municipality-population';
import { MapErrorPanel } from '@/components/map/map-error-panel';
import type {
  FeedbackState,
  ModeAQuestion,
  Question,
  SingleQuestion,
} from '../use-quiz-session';
// 定義元から直接取る。use-quiz-session 越しだと保存系の server action まで芋づるで付いてくる。
import { TIME_LIMIT_SEC } from '../use-quiz-timer';
import { ModeAView } from '../views/mode-a-view';
import { MunicipalityMapView } from '../views/municipality-map-view';
import { BottomHud, type BottomHudContent } from './bottom-hud';
import { ConfettiOverlay } from '../effects/confetti-overlay';
import { FloatingFeedbackCard } from './floating-feedback-card';
import { MapCountdownPulse } from './map-countdown-pulse';
import { QuestionIntro } from './question-intro';
import { TopHud, type HudTimer } from './top-hud';
import { useModeAShortcuts } from './use-mode-a-shortcuts';
import {
  introEmphasis,
  introRestoreMs,
  showsIntroOverlay,
  type QuestionIntro as QuestionIntroState,
} from './use-question-intro';

/**
 * 地図問題を含むセッションの出題画面。
 *
 * 地図コンテナを上下の帯のあいだに閉じ込めるのが要。こうすると Google のロゴが帯の
 * 直上に可視のまま残り、不正解後の自動フォーカスが読む矩形も自動的に帯の内側になる。
 * 高さを自前で計算すると、帯の高さが変わったときに両方が同時に壊れる。
 */

type QuizSessionValue = {
  readonly qIdx: number;
  readonly currentQuestion: Question | null;
  readonly feedback: FeedbackState;
  readonly modeDMapError: MapLoadErrorReason | null;
  readonly retryNonce: number;
  readonly selectedPrefectures: ReadonlySet<string>;
  readonly selectedChoice: string | null;
  readonly correctCodes: readonly string[];
  readonly wrongCodes: readonly string[];
  readonly timeLeft: number;
  readonly streak: number;
  readonly designatedCityMap: Map<string, number | null>;
  readonly handleSkip?: () => void;
  readonly handlePrefectureTap: (name: string) => void;
  readonly handleClearPrefectures: () => void;
  readonly handleModeASubmit: () => void;
  readonly handleChoice: (choice: string, mode: 'B' | 'C') => void;
  readonly handleDTap: (code: string, name: string) => void;
  readonly handleModeDMapError: (reason: MapLoadErrorReason) => void;
  readonly handleModeDMapRetry: () => void;
  readonly intro: QuestionIntroState;
};

/** 単問モードの識別子。 */
type SingleMode = 'B' | 'C' | 'D';

interface ImmersiveQuizViewProps {
  readonly questions: readonly Question[];
  readonly session: QuizSessionValue;
  readonly onAbort: () => void;
}

function submitLabel(remaining: number, canSubmit: boolean, feedback: FeedbackState): string {
  if (feedback !== 'idle') return '次へ...';
  if (canSubmit) return '解答する';
  return `あと ${remaining} か所`;
}

function modeAContent(question: ModeAQuestion): BottomHudContent {
  return { kind: 'prompt', title: question.name };
}

function singleTitle(question: SingleQuestion): string {
  const { municipality, mode } = question;
  if (mode === 'B') return municipality.name;
  if (mode === 'D') return locationLabel(municipality.code, municipality.name);
  return municipality.prefecture;
}

function singleContent(question: SingleQuestion): BottomHudContent {
  return {
    kind: 'prompt',
    title: singleTitle(question),
    subTitle: question.mode === 'D' ? `（${question.municipality.prefecture}）` : undefined,
  };
}

function correctChoiceOf(municipality: Municipality, mode: SingleMode): string {
  return mode === 'B' ? municipality.prefecture : municipality.name;
}

function emphasisOf(intro: QuestionIntroState, content: BottomHudContent) {
  return introEmphasis(intro, content.kind === 'prompt');
}

function restoreMsOf(intro: QuestionIntroState, content: BottomHudContent) {
  return introRestoreMs(intro, content.kind === 'prompt');
}

function IntroOverlay({
  intro,
  content,
}: Readonly<{ intro: QuestionIntroState; content: BottomHudContent }>) {
  if (!showsIntroOverlay(intro, content.kind === 'prompt') || content.kind !== 'prompt') return null;
  return (
    <QuestionIntro
      phase={intro.phase}
      transitionMs={intro.plan.transitionMs}
      title={content.title}
      subTitle={content.subTitle}
    />
  );
}

function Stage({ children }: Readonly<{ children: React.ReactNode }>) {
  return <div className="relative min-h-0 flex-1">{children}</div>;
}

function ModeAStageArea({
  question,
  session,
}: Readonly<{ question: ModeAQuestion; session: QuizSessionValue }>) {
  const {
    qIdx,
    feedback,
    selectedPrefectures,
    handlePrefectureTap,
    streak,
    designatedCityMap,
    handleSkip,
  } = session;
  return (
    <Stage>
      <ModeAView
        qIdx={qIdx}
        correctPrefectures={question.correctPrefectures}
        selectedPrefectures={selectedPrefectures}
        feedback={feedback}
        onPrefectureTap={handlePrefectureTap}
      />
      {feedback === 'correct' && streak === 5 && <ConfettiOverlay streak={streak} />}
      {feedback !== 'idle' && (
        <FloatingFeedbackCard
          isCorrect={feedback === 'correct'}
          streak={streak}
          difficulty={representativeDifficulty(question.instances)}
          items={resolveFeedbackItems({
            mode: 'A',
            instances: question.instances,
            designatedCityMap,
          })}
          onSkip={handleSkip}
        />
      )}
    </Stage>
  );
}

function ModeAStageAndHud({
  question,
  session,
  questionCount,
  onAbort,
}: Readonly<{
  question: ModeAQuestion;
  session: QuizSessionValue;
  questionCount: number;
  onAbort: () => void;
}>) {
  const {
    qIdx,
    feedback,
    selectedPrefectures,
    handleClearPrefectures,
    handleModeASubmit,
    intro,
  } = session;
  const remaining = question.correctPrefectures.size - selectedPrefectures.size;
  const canSubmit = remaining === 0 && feedback === 'idle';
  const content = modeAContent(question);

  useModeAShortcuts({
    enabled: true,
    canSubmit,
    feedback,
    onSubmit: handleModeASubmit,
    onClear: handleClearPrefectures,
  });

  return (
    <>
      <TopHud currentIndex={qIdx} totalQuestions={questionCount} onAbort={onAbort} />
      <ModeAStageArea question={question} session={session} />
      <IntroOverlay intro={intro} content={content} />
      <BottomHud
        content={content}
        mode="A"
        selectedCount={feedback === 'idle' ? selectedPrefectures.size : undefined}
        onRequestIntro={intro.requestIntro}
        onSkip={feedback !== 'idle' ? session.handleSkip : undefined}
        emphasis={emphasisOf(intro, content)}
        restoreMs={restoreMsOf(intro, content)}
        submit={{
          label: submitLabel(remaining, canSubmit, feedback),
          disabled: !canSubmit,
          onSubmit: handleModeASubmit,
          shortcutHint: 'Space',
        }}
      />
    </>
  );
}

function SingleStage({
  question,
  session,
  isMap,
  onAbort,
}: Readonly<{
  question: SingleQuestion;
  session: QuizSessionValue;
  isMap: boolean;
  onAbort: () => void;
}>) {
  const {
    qIdx,
    feedback,
    modeDMapError,
    retryNonce,
    correctCodes,
    wrongCodes,
    handleDTap,
    handleModeDMapError,
    handleModeDMapRetry,
  } = session;
  if (!isMap) return null;
  if (modeDMapError !== null) {
    return (
      <MapErrorPanel
        reason={modeDMapError}
        onRetry={modeDMapError === 'transient' ? handleModeDMapRetry : undefined}
        onReturnToSetup={onAbort}
        modeCHref={modeDMapError === 'fatal' ? '/quiz/municipality/c' : undefined}
      />
    );
  }
  return (
    <MunicipalityMapView
      key={retryNonce}
      prefecture={question.municipality.prefecture}
      qIdx={qIdx}
      correctCodes={correctCodes}
      wrongCodes={wrongCodes}
      feedback={feedback}
      onMunicipalityClick={handleDTap}
      onLoadError={handleModeDMapError}
    />
  );
}

function SingleStageArea({
  question,
  session,
  isMap,
  onAbort,
}: Readonly<{
  question: SingleQuestion;
  session: QuizSessionValue;
  isMap: boolean;
  onAbort: () => void;
}>) {
  const { feedback, modeDMapError, timeLeft, streak, designatedCityMap, handleSkip } = session;
  return (
    <Stage>
      <SingleStage question={question} session={session} isMap={isMap} onAbort={onAbort} />
      {isMap && modeDMapError === null && (
        <MapCountdownPulse secondsLeft={timeLeft} feedback={feedback} />
      )}
      {feedback === 'correct' && streak === 5 && <ConfettiOverlay streak={streak} />}
      {feedback !== 'idle' && (
        <FloatingFeedbackCard
          isCorrect={feedback === 'correct'}
          streak={streak}
          difficulty={question.municipality.difficulty}
          items={resolveFeedbackItems({
            mode: question.mode,
            municipality: question.municipality,
            designatedCityMap,
          })}
          onSkip={handleSkip}
        />
      )}
    </Stage>
  );
}

function SingleStageAndHud({
  question,
  session,
  questionCount,
  onAbort,
}: Readonly<{
  question: SingleQuestion;
  session: QuizSessionValue;
  questionCount: number;
  onAbort: () => void;
}>) {
  const { qIdx, feedback, modeDMapError, timeLeft, selectedChoice, handleChoice, intro } = session;
  const content = singleContent(question);
  const isMap = question.mode === 'D';
  const timer: HudTimer | undefined = isMap
    ? {
        kind: 'countdown',
        secondsLeft: timeLeft,
        totalSeconds: TIME_LIMIT_SEC,
        paused: modeDMapError !== null,
      }
    : undefined;

  return (
    <>
      <TopHud
        currentIndex={qIdx}
        totalQuestions={questionCount}
        onAbort={onAbort}
        timer={timer}
      />
      <SingleStageArea
        question={question}
        session={session}
        isMap={isMap}
        onAbort={onAbort}
      />
      <IntroOverlay intro={intro} content={content} />
      <BottomHud
        content={content}
        mode="BCD"
        onRequestIntro={intro.requestIntro}
        onSkip={feedback !== 'idle' ? session.handleSkip : undefined}
        emphasis={emphasisOf(intro, content)}
        restoreMs={restoreMsOf(intro, content)}
        choices={
          isMap
            ? undefined
            : {
                items: question.choices,
                selected: selectedChoice,
                correct: correctChoiceOf(question.municipality, question.mode),
                feedback,
                onSelect: (c) => handleChoice(c, question.mode === 'B' ? 'B' : 'C'),
              }
        }
      />
    </>
  );
}

export function ImmersiveQuizView({
  questions,
  session,
  onAbort,
}: Readonly<ImmersiveQuizViewProps>) {
  const { currentQuestion } = session;
  if (!currentQuestion) return null;

  return (
    <div className="fixed inset-0 z-40 flex flex-col bg-[#111111]">
      {currentQuestion.kind === 'A' ? (
        <ModeAStageAndHud
          question={currentQuestion}
          session={session}
          questionCount={questions.length}
          onAbort={onAbort}
        />
      ) : (
        <SingleStageAndHud
          question={currentQuestion}
          session={session}
          questionCount={questions.length}
          onAbort={onAbort}
        />
      )}
    </div>
  );
}
