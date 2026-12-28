import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';

vi.mock('server-only', () => ({}));

const mockRequireUserId = vi.fn<() => Promise<string>>();
vi.mock('@/lib/auth/current-user', () => ({
  requireUserId: () => mockRequireUserId(),
}));

type Condition =
  | { op: 'eq'; col: unknown; val: unknown }
  | { op: 'in'; col: unknown; vals: unknown[] }
  | { op: 'and'; parts: Condition[] };

vi.mock('drizzle-orm', async (importOriginal) => ({
  ...(await importOriginal<typeof import('drizzle-orm')>()),
  eq: (col: unknown, val: unknown): Condition => ({ op: 'eq', col, val }),
  inArray: (col: unknown, vals: unknown[]): Condition => ({ op: 'in', col, vals }),
  and: (...parts: Condition[]): Condition => ({ op: 'and', parts }),
}));

const mockDueLimit = vi.fn<(limit: number) => Promise<unknown[]>>();
const mockSiblingWhere = vi.fn<(cond: Condition) => Promise<unknown[]>>();
const mockWrongWhere = vi.fn<(cond: Condition) => Promise<unknown[]>>();
const mockSelect = vi.fn();
const mockSelectDistinct = vi.fn();

import { municipalityMaster, municipalityQuizResults, srsRecords } from '@/lib/db/schema';

function createSrsDueChain() {
  const limitFn = (limit: number) => mockDueLimit(limit);
  const orderByFn = () => ({ limit: limitFn });
  const whereFn = () => ({ orderBy: orderByFn });
  return { leftJoin: () => ({ where: whereFn }) };
}

function createMasterSiblingChain() {
  const whereFn = (cond: Condition) => mockSiblingWhere(cond);
  return { leftJoin: () => ({ where: whereFn }) };
}

function selectFrom(table: unknown) {
  if (table === srsRecords) return createSrsDueChain();
  if (table === municipalityMaster) return createMasterSiblingChain();
  throw new Error('Unexpected table in select().from()');
}

function selectDistinctFrom() {
  return { where: (cond: Condition) => mockWrongWhere(cond) };
}

vi.mock('@/lib/db', () => ({
  db: {
    select: (...args: unknown[]) => {
      mockSelect(...args);
      return { from: selectFrom };
    },
    selectDistinct: (...args: unknown[]) => {
      mockSelectDistinct(...args);
      return { from: selectDistinctFrom };
    },
  },
}));

import { getDueReviewBatch } from '@/app/(app)/quiz/review/actions';
import { buildReviewQuestions } from '@/lib/quiz/review-questions';
import { buildReviewOutcome } from '@/lib/quiz/srs/outcome';
import type { Municipality } from '@/lib/quiz/municipality-data';

function partsOf(cond: Condition | undefined): Condition[] {
  return cond?.op === 'and' ? cond.parts : [];
}

let errorSpy: MockInstance<typeof console.error>;
beforeEach(() => {
  vi.clearAllMocks();
  mockRequireUserId.mockResolvedValue('user-123');
  mockDueLimit.mockResolvedValue([]);
  mockSiblingWhere.mockResolvedValue([]);
  mockWrongWhere.mockResolvedValue([]);
  errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  errorSpy.mockRestore();
});

describe('getDueReviewBatch Server Action', () => {
  it('due が 0 件のときは追加クエリを走らせず空配列を返す', async () => {
    const batch = await getDueReviewBatch({ limit: 20 });

    expect(batch).toEqual({ items: [], preSnapshot: [] });
    expect(mockRequireUserId).toHaveBeenCalledTimes(1);
    expect(mockSelect).toHaveBeenCalledTimes(1);
    expect(mockSelectDistinct).not.toHaveBeenCalled();
  });

  it('Mode B/C/D のみのバッチでは 2 クエリ（due 取得 + 誤答歴）で items と preSnapshot を返す', async () => {
    mockDueLimit.mockResolvedValueOnce([
      {
        municipalityCode: '01202',
        municipalityName: '函館市',
        prefecture: '北海道',
        mode: 'B',
        easeFactor: 2.5,
        repetition: 1,
        interval: 1,
        status: 'reviewing',
        dueDate: new Date('2026-06-01T00:00:00Z'),
        lastReviewedAt: new Date('2026-05-31T01:00:00Z'),
        kana: 'はこだてし',
        masterName: '函館市',
      },
    ]);
    mockWrongWhere.mockResolvedValueOnce([{ municipalityCode: '01202', mode: 'B' }]);

    const batch = await getDueReviewBatch({ limit: 15 });

    expect(mockRequireUserId).toHaveBeenCalledTimes(1);
    expect(mockDueLimit).toHaveBeenCalledWith(15);
    expect(mockSelect).toHaveBeenCalledTimes(1);
    expect(mockSelectDistinct).toHaveBeenCalledTimes(1);
    expect(mockSiblingWhere).not.toHaveBeenCalled();

    expect(batch.items).toEqual([
      {
        municipalityCode: '01202',
        municipalityName: '函館市',
        prefecture: '北海道',
        mode: 'B',
        interval: 1,
        dueDate: '2026-06-01T00:00:00.000Z',
        kana: 'はこだてし',
      },
    ]);
    expect(batch.preSnapshot).toEqual([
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
    ]);
  });

  it('Mode A の同名複数県アイテムは他県コードのスナップショットと誤答歴も含め、buildReviewOutcome が従来どおり動く', async () => {
    // 伊達市（北海道のみ due、福島県は未登録レコードだが過去に誤答歴あり）
    mockDueLimit.mockResolvedValueOnce([
      {
        municipalityCode: '01233',
        municipalityName: '伊達市',
        prefecture: '北海道',
        mode: 'A',
        easeFactor: 2.5,
        repetition: 1,
        interval: 1,
        status: 'reviewing',
        dueDate: new Date('2026-06-01T00:00:00Z'),
        lastReviewedAt: new Date('2026-05-31T01:00:00Z'),
        kana: 'だてし',
        masterName: '伊達市',
      },
    ]);
    mockSiblingWhere.mockResolvedValueOnce([
      {
        municipalityCode: '01233',
        easeFactor: 2.5,
        repetition: 1,
        interval: 1,
        status: 'reviewing',
        dueDate: new Date('2026-06-01T00:00:00Z'),
        lastReviewedAt: new Date('2026-05-31T01:00:00Z'),
      },
      {
        municipalityCode: '07213',
        easeFactor: null,
        repetition: null,
        interval: null,
        status: null,
        dueDate: null,
        lastReviewedAt: null,
      },
    ]);
    mockWrongWhere.mockResolvedValueOnce([{ municipalityCode: '07213', mode: 'A' }]);

    const batch = await getDueReviewBatch();

    // due + sibling + wrong = 3 SQL queries inside getDueReviewBatch
    expect(mockSelect).toHaveBeenCalledTimes(2);
    expect(mockSelectDistinct).toHaveBeenCalledTimes(1);

    expect(mockSiblingWhere).toHaveBeenCalledWith({
      op: 'in',
      col: municipalityMaster.name,
      vals: ['伊達市'],
    });
    const wrongParts = partsOf(mockWrongWhere.mock.calls[0]?.[0]);
    expect(wrongParts).toContainEqual({ op: 'eq', col: municipalityQuizResults.userId, val: 'user-123' });
    expect(wrongParts).toContainEqual({ op: 'eq', col: municipalityQuizResults.isCorrect, val: false });
    expect(wrongParts).toContainEqual({
      op: 'in',
      col: municipalityQuizResults.municipalityCode,
      vals: ['01233', '07213'],
    });

    expect(batch.preSnapshot).toEqual([
      {
        municipalityCode: '01233',
        mode: 'A',
        record: {
          easeFactor: 2.5,
          repetition: 1,
          interval: 1,
          status: 'reviewing',
          dueDate: '2026-06-01T00:00:00.000Z',
          lastReviewedAt: '2026-05-31T01:00:00.000Z',
        },
        everWrong: false,
      },
      {
        municipalityCode: '07213',
        mode: 'A',
        record: null,
        everWrong: true,
      },
    ]);

    // buildReviewQuestions + buildReviewOutcome で unavailable にならず両県分の成果が出ることを検証
    const allMunicipalities: Municipality[] = [
      { code: '01233', name: '伊達市', prefecture: '北海道', region: '北海道', difficulty: 'medium' },
      { code: '07213', name: '伊達市', prefecture: '福島県', region: '東北', difficulty: 'medium' },
    ];
    const qs = buildReviewQuestions(batch.items, allMunicipalities);
    const outcome = buildReviewOutcome({
      questions: qs,
      results: [{ name: '伊達市', prefecture: '北海道・福島県', correct: true }],
      meta: [
        {
          questionIndex: 0,
          persisted: true,
          mode: 'A',
          isCorrect: true,
          codes: ['01233', '07213'],
          srsSkippedCodes: [],
        },
      ],
      pre: batch.preSnapshot,
      post: [
        {
          municipalityCode: '01233',
          mode: 'A',
          record: {
            easeFactor: 2.6,
            repetition: 2,
            interval: 6,
            status: 'graduated',
            dueDate: '2026-06-07T00:00:00.000Z',
            lastReviewedAt: '2026-06-01T09:59:00.000Z',
          },
          everWrong: false,
        },
        {
          municipalityCode: '07213',
          mode: 'A',
          record: {
            easeFactor: 2.5,
            repetition: 1,
            interval: 1,
            status: 'reviewing',
            dueDate: '2026-06-02T00:00:00.000Z',
            lastReviewedAt: '2026-06-01T09:59:00.000Z',
          },
          everWrong: true,
        },
      ],
      now: new Date('2026-06-01T10:00:00Z'),
    });

    expect(outcome).not.toBeNull();
    expect(outcome?.summary).toEqual({ graduated: 0, continuing: 1, saveFailed: 0 });
    expect(outcome?.questions[0]?.rows.map((r) => ({ code: r.code, label: r.label }))).toEqual([
      { code: '01233', label: { kind: 'graduated' } },
      { code: '07213', label: { kind: 'scheduled', daysUntil: 1 } },
    ]);
  });

  it('未認証なら DB に触れずに reject する', async () => {
    mockRequireUserId.mockRejectedValueOnce(new Error('Unauthorized'));
    await expect(getDueReviewBatch()).rejects.toThrow('Unauthorized');
    expect(mockSelect).not.toHaveBeenCalled();
  });

  it('DB 失敗時は理由をログしてから再 throw する', async () => {
    mockDueLimit.mockRejectedValueOnce(new Error('db timeout'));
    await expect(getDueReviewBatch({ limit: 20 })).rejects.toThrow('db timeout');
    expect(errorSpy).toHaveBeenCalledWith(
      '[getDueReviewBatch] failed',
      expect.objectContaining({ limit: 20, error: 'Error: db timeout' }),
    );
  });
});
