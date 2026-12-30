import { describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));

import type { db } from '@/lib/db';
import type { NewSrsRecord, SrsRecord } from '@/lib/db/schema';
import {
  upsertSrsRecord,
  upsertSrsRecordsBatch,
  type UpsertSrsRecordInput,
} from '@/lib/quiz/srs/record-service';

type DbClient = typeof db;

interface MockDbOptions {
  existingRows?: SrsRecord[];
  everWrongCodes?: string[];
}

function createMockDb(options: MockDbOptions = {}) {
  const existingRows = options.existingRows ?? [];
  const everWrongRows = (options.everWrongCodes ?? []).map((municipalityCode) => ({
    municipalityCode,
  }));

  const selectCalls = vi.fn();
  const selectDistinctCalls = vi.fn();
  const insertCalls = vi.fn<(rows: NewSrsRecord[]) => void>();
  const onConflictCalls = vi.fn();

  const client = {
    select: () => {
      selectCalls();
      return {
        from: () => ({
          where: () => Promise.resolve(existingRows),
        }),
      };
    },
    selectDistinct: () => {
      selectDistinctCalls();
      return {
        from: () => ({
          where: () => Promise.resolve(everWrongRows),
        }),
      };
    },
    insert: () => ({
      values: (rows: NewSrsRecord[]) => {
        insertCalls(rows);
        return {
          onConflictDoUpdate: (config: unknown) => {
            onConflictCalls(config);
            return Promise.resolve();
          },
        };
      },
    }),
  };

  return {
    client: client as unknown as DbClient,
    selectCalls,
    selectDistinctCalls,
    insertCalls,
    onConflictCalls,
  };
}

function makeExisting(overrides: Partial<SrsRecord> = {}): SrsRecord {
  return {
    id: 'srs-1',
    userId: 'user-1',
    municipalityCode: '01202',
    municipalityName: '池田町',
    prefecture: '北海道',
    mode: 'A',
    easeFactor: 2.5,
    repetition: 1,
    interval: 1,
    dueDate: new Date('2026-05-01T00:00:00Z'),
    lastReviewedAt: new Date('2026-04-30T00:00:00Z'),
    status: 'reviewing',
    createdAt: new Date('2026-04-29T00:00:00Z'),
    ...overrides,
  };
}

function makeModeABatch(count: number, isCorrect = true): UpsertSrsRecordInput[] {
  return Array.from({ length: count }, (_, idx) => ({
    municipalityCode: String(10001 + idx),
    municipalityName: '池田町',
    prefecture: `県${idx + 1}`,
    mode: 'A',
    isCorrect,
  }));
}

const NOW = new Date('2026-05-02T03:00:00Z'); // 2026-05-02 12:00 JST

describe('upsertSrsRecordsBatch', () => {
  it('空配列のときはクエリを一切発行せず空配列を返す', async () => {
    const mock = createMockDb();
    const skipped = await upsertSrsRecordsBatch('user-1', [], mock.client, NOW);

    expect(skipped).toEqual([]);
    expect(mock.selectCalls).not.toHaveBeenCalled();
    expect(mock.selectDistinctCalls).not.toHaveBeenCalled();
    expect(mock.insertCalls).not.toHaveBeenCalled();
  });

  it('Mode A 10件の新規レコードを SELECT 1回 + INSERT 1回で保存し everWrong 照会をスキップする', async () => {
    const mock = createMockDb({ existingRows: [] });
    const inputs = makeModeABatch(10, true);

    const skipped = await upsertSrsRecordsBatch('user-1', inputs, mock.client, NOW);

    expect(skipped).toEqual([]);
    expect(mock.selectCalls).toHaveBeenCalledTimes(1);
    expect(mock.selectDistinctCalls).not.toHaveBeenCalled();
    expect(mock.insertCalls).toHaveBeenCalledTimes(1);
    expect(mock.onConflictCalls).toHaveBeenCalledTimes(1);

    const insertedRows = mock.insertCalls.mock.calls[0][0];
    expect(insertedRows).toHaveLength(10);
    expect(insertedRows.every((row) => row.repetition === 1 && row.status === 'reviewing')).toBe(true);
  });

  it('同日スキップと更新が混在するバッチではスキップ対象を返し更新対象のみ UPSERT する', async () => {
    const inputs = makeModeABatch(10, true);
    const sameDayReviewed = new Date('2026-05-02T01:00:00Z'); // 同日 JST
    const tomorrowDue = new Date('2026-05-03T01:00:00Z'); // 明日 JST

    // 0, 1 は同日スキップ、2 は repetition=1 (everWrong 必要)、残りは新規
    const existingRows = [
      makeExisting({
        municipalityCode: inputs[0].municipalityCode,
        repetition: 2,
        lastReviewedAt: sameDayReviewed,
        dueDate: tomorrowDue,
      }),
      makeExisting({
        municipalityCode: inputs[1].municipalityCode,
        repetition: 1,
        lastReviewedAt: sameDayReviewed,
        dueDate: tomorrowDue,
      }),
      makeExisting({
        municipalityCode: inputs[2].municipalityCode,
        repetition: 1,
        lastReviewedAt: new Date('2026-05-01T00:00:00Z'),
        dueDate: new Date('2026-05-02T00:00:00Z'),
      }),
    ];

    const mock = createMockDb({ existingRows, everWrongCodes: [] });
    const skipped = await upsertSrsRecordsBatch('user-1', inputs, mock.client, NOW);

    expect(skipped).toEqual([inputs[0].municipalityCode, inputs[1].municipalityCode]);
    expect(mock.selectCalls).toHaveBeenCalledTimes(1);
    expect(mock.selectDistinctCalls).toHaveBeenCalledTimes(1);
    expect(mock.insertCalls).toHaveBeenCalledTimes(1);

    const insertedRows = mock.insertCalls.mock.calls[0][0];
    expect(insertedRows).toHaveLength(8);
    expect(insertedRows.map((r) => r.municipalityCode)).not.toContain(inputs[0].municipalityCode);
    expect(insertedRows.map((r) => r.municipalityCode)).not.toContain(inputs[1].municipalityCode);

    const graduatedRow = insertedRows.find((r) => r.municipalityCode === inputs[2].municipalityCode);
    expect(graduatedRow?.repetition).toBe(2);
    expect(graduatedRow?.status).toBe('graduated');
  });

  it('全件が同日スキップの場合は everWrong 照会も INSERT も発行しない', async () => {
    const inputs = makeModeABatch(3, true);
    const existingRows = inputs.map((input) =>
      makeExisting({
        municipalityCode: input.municipalityCode,
        repetition: 2,
        lastReviewedAt: new Date('2026-05-02T01:00:00Z'),
        dueDate: new Date('2026-05-03T01:00:00Z'),
      }),
    );

    const mock = createMockDb({ existingRows });
    const skipped = await upsertSrsRecordsBatch('user-1', inputs, mock.client, NOW);

    expect(skipped).toEqual(inputs.map((i) => i.municipalityCode));
    expect(mock.selectCalls).toHaveBeenCalledTimes(1);
    expect(mock.selectDistinctCalls).not.toHaveBeenCalled();
    expect(mock.insertCalls).not.toHaveBeenCalled();
  });

  it('不正解・新規・repetition===0・同日スキップのみの場合は everWrong クエリを発行しない', async () => {
    const inputs: UpsertSrsRecordInput[] = [
      { municipalityCode: '10001', municipalityName: '池田町', prefecture: '県1', mode: 'A', isCorrect: false },
      { municipalityCode: '10002', municipalityName: '池田町', prefecture: '県2', mode: 'A', isCorrect: true },
      { municipalityCode: '10003', municipalityName: '池田町', prefecture: '県3', mode: 'A', isCorrect: true },
      { municipalityCode: '10004', municipalityName: '池田町', prefecture: '県4', mode: 'A', isCorrect: true },
    ];
    const existingRows = [
      // 10001: repetition=2 だが不正解
      makeExisting({ municipalityCode: '10001', repetition: 2 }),
      // 10002: 新規 (existing なし)
      // 10003: repetition=0 で正解 -> newRep=1 < 2
      makeExisting({ municipalityCode: '10003', repetition: 0 }),
      // 10004: repetition=2 だが同日スキップ
      makeExisting({
        municipalityCode: '10004',
        repetition: 2,
        lastReviewedAt: new Date('2026-05-02T01:00:00Z'),
        dueDate: new Date('2026-05-03T01:00:00Z'),
      }),
    ];

    const mock = createMockDb({ existingRows });
    const skipped = await upsertSrsRecordsBatch('user-1', inputs, mock.client, NOW);

    expect(skipped).toEqual(['10004']);
    expect(mock.selectCalls).toHaveBeenCalledTimes(1);
    expect(mock.selectDistinctCalls).not.toHaveBeenCalled();
    expect(mock.insertCalls).toHaveBeenCalledTimes(1);
    expect(mock.insertCalls.mock.calls[0][0]).toHaveLength(3);
  });

  it('existing.repetition >= 1 の正解では everWrong の有無に応じて早期卒業を正しく判定する', async () => {
    const inputs = makeModeABatch(2, true);
    const existingRows = [
      makeExisting({ municipalityCode: inputs[0].municipalityCode, repetition: 1 }),
      makeExisting({ municipalityCode: inputs[1].municipalityCode, repetition: 1 }),
    ];

    // inputs[0] は過去に誤答なし -> 早期卒業、inputs[1] は過去に誤答あり -> reviewing 維持
    const mock = createMockDb({
      existingRows,
      everWrongCodes: [inputs[1].municipalityCode],
    });

    const skipped = await upsertSrsRecordsBatch('user-1', inputs, mock.client, NOW);

    expect(skipped).toEqual([]);
    expect(mock.selectDistinctCalls).toHaveBeenCalledTimes(1);

    const insertedRows = mock.insertCalls.mock.calls[0][0];
    const row0 = insertedRows.find((r) => r.municipalityCode === inputs[0].municipalityCode);
    const row1 = insertedRows.find((r) => r.municipalityCode === inputs[1].municipalityCode);
    expect(row0?.status).toBe('graduated');
    expect(row1?.status).toBe('reviewing');
  });

  it('重複する municipalityCode を含むバッチはエラーにする', async () => {
    const mock = createMockDb();
    const item = makeModeABatch(1, true)[0];

    await expect(
      upsertSrsRecordsBatch('user-1', [item, { ...item }], mock.client, NOW),
    ).rejects.toThrow('Duplicate municipalityCode in SRS batch');
    expect(mock.selectCalls).not.toHaveBeenCalled();
  });

  it('異なる mode が混在するバッチはエラーにする', async () => {
    const mock = createMockDb();
    const inputs: UpsertSrsRecordInput[] = [
      { municipalityCode: '10001', municipalityName: '函館市', prefecture: '北海道', mode: 'A', isCorrect: true },
      { municipalityCode: '10002', municipalityName: '函館市', prefecture: '北海道', mode: 'B', isCorrect: true },
    ];

    await expect(
      upsertSrsRecordsBatch('user-1', inputs, mock.client, NOW),
    ).rejects.toThrow('Inconsistent modes in SRS batch');
    expect(mock.selectCalls).not.toHaveBeenCalled();
  });
});

describe('upsertSrsRecord', () => {
  it('単件呼び出しでも新規レコードでは everWrong 照会をスキップして updated を返す', async () => {
    const mock = createMockDb({ existingRows: [] });
    const result = await upsertSrsRecord(
      'user-1',
      {
        municipalityCode: '01202',
        municipalityName: '函館市',
        prefecture: '北海道',
        mode: 'B',
        isCorrect: true,
      },
      mock.client,
    );

    expect(result).toBe('updated');
    expect(mock.selectCalls).toHaveBeenCalledTimes(1);
    expect(mock.selectDistinctCalls).not.toHaveBeenCalled();
    expect(mock.insertCalls).toHaveBeenCalledTimes(1);
  });
});
