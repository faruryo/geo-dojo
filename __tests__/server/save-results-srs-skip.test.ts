import { beforeEach, describe, expect, it, vi } from 'vitest';
import { TEST_USER_ID } from './save-results-test-mocks';

interface UpsertInput {
  municipalityCode: string;
  municipalityName: string;
  prefecture: string;
  mode: string;
  isCorrect: boolean;
}

const mockUpsert = vi.fn<(userId: string, input: UpsertInput) => Promise<'updated' | 'skipped'>>();
const mockUpsertBatch = vi.fn<
  (userId: string, inputs: UpsertInput[], client: unknown, now?: Date) => Promise<string[]>
>();

vi.mock('@/lib/quiz/srs/record-service', () => ({
  upsertSrsRecord: (userId: string, input: UpsertInput) => mockUpsert(userId, input),
  upsertSrsRecordsBatch: (
    userId: string,
    inputs: UpsertInput[],
    client: unknown,
    now?: Date,
  ) => mockUpsertBatch(userId, inputs, client, now),
}));

interface MasterRow {
  code: string;
  name: string;
  prefecture: string;
  isEligible: boolean;
}

const HAKODATE: MasterRow = { code: '01202', name: '函館市', prefecture: '北海道', isEligible: true };
const DATE_HOKKAIDO: MasterRow = { code: '01233', name: '伊達市', prefecture: '北海道', isEligible: true };
const DATE_FUKUSHIMA: MasterRow = { code: '07213', name: '伊達市', prefecture: '福島県', isEligible: true };
const ALL_MASTER_ROWS: MasterRow[] = [HAKODATE, DATE_HOKKAIDO, DATE_FUKUSHIMA];

let currentMasterLookupRows: MasterRow[] = [HAKODATE];

const mockTxInsertValues = vi.fn<(values: unknown) => Promise<void>>(() => Promise.resolve());
const mockDbInsertValues = vi.fn<(values: unknown) => Promise<void>>(() => Promise.resolve());

const tx = { insert: () => ({ values: mockTxInsertValues }) };

vi.mock('@/lib/db', () => ({
  db: {
    select: () => ({
      from: () => {
        const whereResult = Object.assign(Promise.resolve(currentMasterLookupRows), {
          limit: () => Promise.resolve(currentMasterLookupRows.slice(0, 1)),
        });
        return Object.assign(Promise.resolve(ALL_MASTER_ROWS), {
          where: () => whereResult,
        });
      },
    }),
    insert: () => ({ values: mockDbInsertValues }),
    transaction: <T>(cb: (client: unknown) => Promise<T>) => cb(tx),
  },
}));

import {
  saveMunicipalityQuizResult,
  saveMunicipalityQuizResults,
} from '@/app/(app)/quiz/municipality/actions';

const input = {
  municipalityCode: '01202',
  municipalityName: '函館市',
  prefecture: '北海道',
  mode: 'B' as const,
  isCorrect: true,
};

function resetMocks() {
  currentMasterLookupRows = [HAKODATE];
  mockUpsert.mockReset();
  mockUpsertBatch.mockReset();
  mockTxInsertValues.mockClear();
  mockDbInsertValues.mockClear();
}

function expectBatchCanonicalPersistence(expectedRows: Array<Record<string, unknown>>) {
  const matchers = expectedRows.map((row) => expect.objectContaining(row));
  expect(mockTxInsertValues).toHaveBeenCalledTimes(1);
  expect(mockTxInsertValues).toHaveBeenCalledWith(matchers);
  expect(mockUpsertBatch).toHaveBeenCalledTimes(1);
  expect(mockUpsertBatch).toHaveBeenCalledWith(TEST_USER_ID, matchers, tx, expect.any(Date));
}

function expectSingleCanonicalPersistence(expectedRow: Record<string, unknown>) {
  expect(mockDbInsertValues).toHaveBeenCalledTimes(1);
  expect(mockDbInsertValues).toHaveBeenCalledWith(expect.objectContaining(expectedRow));
  expect(mockUpsert).toHaveBeenCalledTimes(1);
  expect(mockUpsert).toHaveBeenCalledWith(TEST_USER_ID, expect.objectContaining(expectedRow));
}

describe('saveMunicipalityQuizResults — 同日ガードのスキップ報告', () => {
  beforeEach(resetMocks);

  it('SRS 更新が同日ガードでスキップされたコードを srsSkippedCodes で返す', async () => {
    mockUpsertBatch.mockResolvedValueOnce(['01202']);
    await expect(saveMunicipalityQuizResults([input])).resolves.toEqual({
      quizPersisted: true,
      srsPersisted: true,
      srsSkippedCodes: ['01202'],
    });
    expect(mockUpsertBatch).toHaveBeenCalledTimes(1);
    expect(mockUpsertBatch).toHaveBeenCalledWith(TEST_USER_ID, [input], tx, expect.any(Date));
  });

  it('SRS を更新したコードは srsSkippedCodes に含めない', async () => {
    mockUpsertBatch.mockResolvedValueOnce([]);
    await expect(saveMunicipalityQuizResults([input])).resolves.toEqual({
      quizPersisted: true,
      srsPersisted: true,
      srsSkippedCodes: [],
    });
    expect(mockUpsertBatch).toHaveBeenCalledTimes(1);
  });
});

describe('saveMunicipalityQuizResults / saveMunicipalityQuizResult — マスタ正準化', () => {
  beforeEach(() => {
    resetMocks();
    mockUpsert.mockResolvedValue('updated');
    mockUpsertBatch.mockResolvedValue([]);
  });

  it.each(['B', 'C', 'D'] as const)(
    'saveMunicipalityQuizResults (Mode %s) で改ざんされた名前・都道府県をマスタ値に置換して保存する',
    async (mode) => {
      await saveMunicipalityQuizResults([
        {
          municipalityCode: '01202',
          municipalityName: 'ARBITRARY_MARKER_NAME',
          prefecture: 'ARBITRARY_MARKER_PREF',
          mode,
          isCorrect: true,
        },
      ]);

      expectBatchCanonicalPersistence([
        {
          municipalityCode: '01202',
          municipalityName: '函館市',
          prefecture: '北海道',
          mode,
          isCorrect: true,
        },
      ]);
    },
  );

  it.each(['B', 'C', 'D'] as const)(
    'saveMunicipalityQuizResult (Mode %s) で改ざんされた名前・都道府県をマスタ値に置換して保存する',
    async (mode) => {
      await saveMunicipalityQuizResult({
        municipalityCode: '01202',
        municipalityName: 'ARBITRARY_MARKER_NAME',
        prefecture: 'ARBITRARY_MARKER_PREF',
        mode,
        isCorrect: false,
      });

      expectSingleCanonicalPersistence({
        municipalityCode: '01202',
        municipalityName: '函館市',
        prefecture: '北海道',
        mode,
        isCorrect: false,
      });
    },
  );

  it('saveMunicipalityQuizResults (Mode A 単県) で改ざんされた都道府県をマスタ値に置換して保存する', async () => {
    await saveMunicipalityQuizResults([
      {
        municipalityCode: '01202',
        municipalityName: '函館市',
        prefecture: 'ARBITRARY_MARKER_PREF',
        mode: 'A',
        isCorrect: false,
      },
    ]);

    expectBatchCanonicalPersistence([
      {
        municipalityCode: '01202',
        municipalityName: '函館市',
        prefecture: '北海道',
        mode: 'A',
        isCorrect: false,
      },
    ]);
  });

  it('saveMunicipalityQuizResults (Mode A 複数県の同名市) で各コードに対応するマスタの都道府県を保持して保存する', async () => {
    currentMasterLookupRows = [DATE_HOKKAIDO, DATE_FUKUSHIMA];

    await saveMunicipalityQuizResults([
      {
        municipalityCode: '01233',
        municipalityName: '伊達市',
        prefecture: 'ARBITRARY_MARKER_PREF_1',
        mode: 'A',
        isCorrect: true,
      },
      {
        municipalityCode: '07213',
        municipalityName: '伊達市',
        prefecture: 'ARBITRARY_MARKER_PREF_2',
        mode: 'A',
        isCorrect: true,
      },
    ]);

    expectBatchCanonicalPersistence([
      { municipalityCode: '01233', municipalityName: '伊達市', prefecture: '北海道' },
      { municipalityCode: '07213', municipalityName: '伊達市', prefecture: '福島県' },
    ]);
  });

  it('saveMunicipalityQuizResults (Mode A) でマスタ名と不一致の municipalityName は引き続き拒否する', async () => {
    await expect(
      saveMunicipalityQuizResults([
        {
          municipalityCode: '01202',
          municipalityName: 'ARBITRARY_MARKER_NAME',
          prefecture: '北海道',
          mode: 'A',
          isCorrect: false,
        },
      ]),
    ).rejects.toThrow('Input municipalityName does not match master canonical name');

    expect(mockTxInsertValues).not.toHaveBeenCalled();
    expect(mockUpsertBatch).not.toHaveBeenCalled();
  });

  it('saveMunicipalityQuizResult でマスタにないコードは拒否し保存しない', async () => {
    await expect(
      saveMunicipalityQuizResult({
        municipalityCode: '99999',
        municipalityName: '架空市',
        prefecture: '架空県',
        mode: 'B',
        isCorrect: true,
      }),
    ).rejects.toThrow('Invalid municipality code');

    expect(mockDbInsertValues).not.toHaveBeenCalled();
    expect(mockUpsert).not.toHaveBeenCalled();
  });
});
