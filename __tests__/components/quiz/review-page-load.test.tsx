// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { queryKeys } from '@/lib/query-keys';
import type { DueReviewBatch } from '@/app/(app)/quiz/review/actions';
import type { SrsSnapshotEntry, SrsSnapshotKey } from '@/lib/quiz/srs/snapshot';
import type { DueReviewSummaryData } from '@/lib/db/queries/srs';
import type { Question } from '@/components/quiz/quiz-runner';
import type { QuestionSaveMeta, QuizResultEntry } from '@/lib/quiz/quiz-session-core';

(globalThis as unknown as Record<string, boolean>).IS_REACT_ACT_ENVIRONMENT = true;

const mockPush = vi.fn();
const mockReplace = vi.fn();
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: mockPush, replace: mockReplace }),
}));

const mockGetMunicipalityMaster = vi.fn();
vi.mock('@/app/(app)/quiz/municipality/actions', () => ({
  getMunicipalityMaster: () => mockGetMunicipalityMaster(),
}));

const mockGetDueReviewSummary = vi.fn<() => Promise<DueReviewSummaryData>>();
vi.mock('@/app/(app)/dashboard/actions', () => ({
  getDueReviewSummary: () => mockGetDueReviewSummary(),
}));

const mockGetDueReviewBatch = vi.fn<(opts?: { limit?: number }) => Promise<DueReviewBatch>>();
const mockGetSrsSnapshot = vi.fn<(keys: SrsSnapshotKey[]) => Promise<SrsSnapshotEntry[]>>();
vi.mock('@/app/(app)/quiz/review/actions', () => ({
  getDueReviewBatch: (opts?: { limit?: number }) => mockGetDueReviewBatch(opts),
  getSrsSnapshot: (keys: SrsSnapshotKey[]) => mockGetSrsSnapshot(keys),
}));

vi.mock('@/components/quiz/upcoming-review-mini', () => ({
  UpcomingReviewMini: () => <div data-testid="upcoming-mini" />,
}));

let lastQuizRunnerProps: {
  questions: Question[];
  onComplete: (results: QuizResultEntry[], saveMeta?: readonly QuestionSaveMeta[]) => void;
} | null = null;

vi.mock('@/components/quiz/quiz-runner', () => ({
  QuizRunner: (props: {
    questions: Question[];
    onComplete: (results: QuizResultEntry[], saveMeta?: readonly QuestionSaveMeta[]) => void;
  }) => {
    lastQuizRunnerProps = props;
    return <div data-testid="quiz-runner">Q1:{props.questions.length}</div>;
  },
}));

import ReviewPage from '@/app/(app)/quiz/review/page';
import { useDueReviewSummary } from '@/lib/hooks/useDueReviewSummary';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const MASTER_ROWS = [
  {
    code: '01202',
    name: '函館市',
    prefecture: '北海道',
    region: '北海道',
    difficulty: 'easy',
    kana: 'はこだてし',
    population: 250000,
  },
  {
    code: '01203',
    name: '小樽市',
    prefecture: '北海道',
    region: '北海道',
    difficulty: 'easy',
    kana: 'おたるし',
    population: 110000,
  },
];

const SAMPLE_BATCH: DueReviewBatch = {
  items: [
    {
      municipalityCode: '01202',
      municipalityName: '函館市',
      prefecture: '北海道',
      mode: 'B',
      interval: 1,
      dueDate: '2026-06-01T00:00:00.000Z',
      kana: 'はこだてし',
    },
  ],
  preSnapshot: [
    {
      municipalityCode: '01202',
      mode: 'B',
      record: {
        easeFactor: 2.5,
        repetition: 1,
        interval: 1,
        status: 'reviewing',
        dueDate: '2026-06-01T00:00:00.000Z',
        lastReviewedAt: '2026-05-31T01:00:00.000Z',
      },
      everWrong: true,
    },
  ],
};

const POST_SNAPSHOT: SrsSnapshotEntry[] = [
  {
    municipalityCode: '01202',
    mode: 'B',
    record: {
      easeFactor: 2.5,
      repetition: 2,
      interval: 6,
      status: 'reviewing',
      dueDate: '2026-06-07T00:00:00.000Z',
      lastReviewedAt: '2026-06-01T09:59:00.000Z',
    },
    everWrong: true,
  },
];

let host: HTMLDivElement;
let root: Root;
let queryClient: QueryClient;

async function flushMicrotasks() {
  for (let i = 0; i < 4; i++) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

beforeEach(() => {
  vi.clearAllMocks();
  lastQuizRunnerProps = null;
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  queryClient.clear();
});

function renderPage() {
  act(() => {
    root.render(
      <QueryClientProvider client={queryClient}>
        <ReviewPage />
      </QueryClientProvider>,
    );
  });
}

describe('ReviewPage 読み込み最適化と summary 遅延', () => {
  it('コールドキャッシュ訪問時: master と getDueReviewBatch を並列開始し、getSrsSnapshot/getDueReviewSummary は呼ばずに Q1 を描画する', async () => {
    const masterDeferred = deferred<typeof MASTER_ROWS>();
    const batchDeferred = deferred<DueReviewBatch>();
    mockGetMunicipalityMaster.mockReturnValue(masterDeferred.promise);
    mockGetDueReviewBatch.mockReturnValue(batchDeferred.promise);

    renderPage();
    await flushMicrotasks();

    // master が未解決の時点で getDueReviewBatch も既に開始されている（並列 1 ステップ）
    expect(mockGetMunicipalityMaster).toHaveBeenCalledTimes(1);
    expect(mockGetDueReviewBatch).toHaveBeenCalledTimes(1);
    expect(mockGetDueReviewBatch).toHaveBeenCalledWith({ limit: 20 });
    expect(mockGetSrsSnapshot).not.toHaveBeenCalled();
    expect(mockGetDueReviewSummary).not.toHaveBeenCalled();
    expect(host.querySelector('[data-testid="quiz-runner"]')).toBeNull();

    // batch が先に返っても master 待ちのまま
    batchDeferred.resolve(SAMPLE_BATCH);
    await flushMicrotasks();
    expect(host.querySelector('[data-testid="quiz-runner"]')).toBeNull();

    // master が返ると getSrsSnapshot を呼ばずに即 Q1 を描画
    masterDeferred.resolve(MASTER_ROWS);
    await flushMicrotasks();

    expect(host.querySelector('[data-testid="quiz-runner"]')?.textContent).toBe('Q1:1');
    expect(mockGetSrsSnapshot).not.toHaveBeenCalled();
    expect(mockGetDueReviewSummary).not.toHaveBeenCalled();
  });

  it('ウォームキャッシュ訪問・結果画面・続けて復習する: 1 ホップで開始し、result 時のみ getDueReviewSummary を 1 回呼ぶ', async () => {
    queryClient.setQueryData(queryKeys.municipality.master(), MASTER_ROWS);
    mockGetDueReviewBatch.mockResolvedValue(SAMPLE_BATCH);
    mockGetSrsSnapshot.mockResolvedValue(POST_SNAPSHOT);
    mockGetDueReviewSummary.mockResolvedValue({
      dueCount: 5,
      reviewingCount: 10,
      graduatedCount: 2,
      nextDueAt: null,
    });
    const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries');

    renderPage();
    await flushMicrotasks();

    // ウォームキャッシュ: master も snapshot も summary も呼ばず getDueReviewBatch のみ 1 回
    expect(mockGetMunicipalityMaster).not.toHaveBeenCalled();
    expect(mockGetDueReviewBatch).toHaveBeenCalledTimes(1);
    expect(mockGetSrsSnapshot).not.toHaveBeenCalled();
    expect(mockGetDueReviewSummary).not.toHaveBeenCalled();
    expect(host.querySelector('[data-testid="quiz-runner"]')).not.toBeNull();

    // バッチ完了 → dashboard.all invalidate → result 画面で summary & post snapshot 取得
    await act(async () => {
      lastQuizRunnerProps?.onComplete(
        [{ name: '函館市', prefecture: '北海道', correct: true }],
        [
          {
            questionIndex: 0,
            persisted: true,
            mode: 'B',
            isCorrect: true,
            codes: ['01202'],
            srsSkippedCodes: [],
          },
        ],
      );
    });
    await flushMicrotasks();

    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: queryKeys.dashboard.all });
    expect(mockGetDueReviewSummary).toHaveBeenCalledTimes(1);
    expect(mockGetSrsSnapshot).toHaveBeenCalledTimes(1);

    const continueBtn = [...host.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('続けて復習する'),
    );
    expect(continueBtn?.textContent).toBe('続けて復習する（残り5件）');

    // 「続けて復習する」クリック → getDueReviewBatch のみ 1 回追加（summary/snapshot は増えない）
    act(() => {
      continueBtn?.click();
    });
    await flushMicrotasks();

    expect(mockGetDueReviewBatch).toHaveBeenCalledTimes(2);
    expect(mockGetMunicipalityMaster).not.toHaveBeenCalled();
    expect(mockGetSrsSnapshot).toHaveBeenCalledTimes(1);
    expect(mockGetDueReviewSummary).toHaveBeenCalledTimes(1);
    expect(host.querySelector('[data-testid="quiz-runner"]')).not.toBeNull();
  });

  it('useDueReviewSummary は引数なしで呼ぶと既定で enabled=true として動く（ReviewCard 後方互換）', async () => {
    mockGetDueReviewSummary.mockResolvedValue({
      dueCount: 3,
      reviewingCount: 3,
      graduatedCount: 0,
      nextDueAt: null,
    });

    function Probe() {
      const { data } = useDueReviewSummary();
      return <div data-testid="probe">{data?.dueCount ?? 'loading'}</div>;
    }

    act(() => {
      root.render(
        <QueryClientProvider client={queryClient}>
          <Probe />
        </QueryClientProvider>,
      );
    });
    await flushMicrotasks();

    expect(mockGetDueReviewSummary).toHaveBeenCalledTimes(1);
    expect(host.querySelector('[data-testid="probe"]')?.textContent).toBe('3');
  });
});
