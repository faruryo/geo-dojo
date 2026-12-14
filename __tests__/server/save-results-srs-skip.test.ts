import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));

vi.mock('@/lib/auth/current-user', () => ({
  requireUserId: () => Promise.resolve('user-123'),
}));

vi.mock('@/lib/quiz/rate-limit', () => ({
  checkRateLimit: () => true,
}));

const mockUpsert = vi.fn<
  (
    userId: string,
    input: {
      municipalityCode: string;
      municipalityName: string;
      prefecture: string;
      mode: string;
      isCorrect: boolean;
    },
  ) => Promise<'updated' | 'skipped'>
>();
vi.mock('@/lib/quiz/srs/record-service', () => ({
  upsertSrsRecord: (
    userId: string,
    input: {
      municipalityCode: string;
      municipalityName: string;
      prefecture: string;
      mode: string;
      isCorrect: boolean;
    },
  ) => mockUpsert(userId, input),
}));

interface MasterRow {
  code: string;
  name: string;
  prefecture: string;
}

const HAKODATE: MasterRow = { code: '01202', name: '函館市', prefecture: '北海道' };
const DATE_HOKKAIDO: MasterRow = { code: '01233', name: '伊達市', prefecture: '北海道' };
const DATE_FUKUSHIMA: MasterRow = { code: '07213', name: '伊達市', prefecture: '福島県' };
const ALL_MASTER_ROWS: MasterRow[] = [HAKODATE, DATE_HOKKAIDO, DATE_FUKUSHIMA];

let currentMasterLookupRows: MasterRow[] = [HAKODATE];
let currentExpectedPrefectureRows: Array<{ prefecture: string }> = [{ prefecture: '北海道' }];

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
    selectDistinct: () => ({
      from: () => ({
        where: () => Promise.resolve(currentExpectedPrefectureRows),
      }),
    }),
    insert: () => ({ values: mockDbInsertValues }),
    transaction: (cb: (client: unknown) => Promise<void>) => cb(tx),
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

describe('saveMunicipalityQuizResults — 同日ガードのスキップ報告', () => {
  beforeEach(() => {
    currentMasterLookupRows = [HAKODATE];
    currentExpectedPrefectureRows = [{ prefecture: '北海道' }];
    mockUpsert.mockReset();
    mockTxInsertValues.mockClear();
    mockDbInsertValues.mockClear();
  });

  it('SRS 更新が同日ガードでスキップされたコードを srsSkippedCodes で返す', async () => {
    mockUpsert.mockResolvedValueOnce('skipped');
    await expect(saveMunicipalityQuizResults([input])).resolves.toEqual({
      quizPersisted: true,
      srsPersisted: true,
      srsSkippedCodes: ['01202'],
    });
  });

  it('SRS を更新したコードは srsSkippedCodes に含めない', async () => {
    mockUpsert.mockResolvedValueOnce('updated');
    await expect(saveMunicipalityQuizResults([input])).resolves.toEqual({
      quizPersisted: true,
      srsPersisted: true,
      srsSkippedCodes: [],
    });
  });
});

describe('saveMunicipalityQuizResults / saveMunicipalityQuizResult — マスタ正準化', () => {
  beforeEach(() => {
    currentMasterLookupRows = [HAKODATE];
    currentExpectedPrefectureRows = [{ prefecture: '北海道' }];
    mockUpsert.mockReset();
    mockUpsert.mockResolvedValue('updated');
    mockTxInsertValues.mockClear();
    mockDbInsertValues.mockClear();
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

      expect(mockTxInsertValues).toHaveBeenCalledTimes(1);
      const insertedRows = mockTxInsertValues.mock.calls[0][0] as Array<Record<string, unknown>>;
      expect(insertedRows).toHaveLength(1);
      expect(insertedRows[0]).toMatchObject({
        municipalityCode: '01202',
        municipalityName: '函館市',
        prefecture: '北海道',
        mode,
        isCorrect: true,
      });

      expect(mockUpsert).toHaveBeenCalledTimes(1);
      expect(mockUpsert.mock.calls[0][1]).toMatchObject({
        municipalityCode: '01202',
        municipalityName: '函館市',
        prefecture: '北海道',
        mode,
        isCorrect: true,
      });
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

      expect(mockDbInsertValues).toHaveBeenCalledTimes(1);
      expect(mockDbInsertValues.mock.calls[0][0]).toMatchObject({
        municipalityCode: '01202',
        municipalityName: '函館市',
        prefecture: '北海道',
        mode,
        isCorrect: false,
      });

      expect(mockUpsert).toHaveBeenCalledTimes(1);
      expect(mockUpsert.mock.calls[0][1]).toMatchObject({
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

    expect(mockTxInsertValues).toHaveBeenCalledTimes(1);
    const insertedRows = mockTxInsertValues.mock.calls[0][0] as Array<Record<string, unknown>>;
    expect(insertedRows).toHaveLength(1);
    expect(insertedRows[0]).toMatchObject({
      municipalityCode: '01202',
      municipalityName: '函館市',
      prefecture: '北海道',
      mode: 'A',
      isCorrect: false,
    });

    expect(mockUpsert).toHaveBeenCalledTimes(1);
    expect(mockUpsert.mock.calls[0][1]).toMatchObject({
      municipalityCode: '01202',
      municipalityName: '函館市',
      prefecture: '北海道',
      mode: 'A',
      isCorrect: false,
    });
  });

  it('saveMunicipalityQuizResults (Mode A 複数県の同名市) で各コードに対応するマスタの都道府県を保持して保存する', async () => {
    currentMasterLookupRows = [DATE_HOKKAIDO, DATE_FUKUSHIMA];
    currentExpectedPrefectureRows = [{ prefecture: '北海道' }, { prefecture: '福島県' }];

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

    expect(mockTxInsertValues).toHaveBeenCalledTimes(1);
    const insertedRows = mockTxInsertValues.mock.calls[0][0] as Array<Record<string, unknown>>;
    expect(insertedRows).toHaveLength(2);
    expect(insertedRows[0]).toMatchObject({
      municipalityCode: '01233',
      municipalityName: '伊達市',
      prefecture: '北海道',
    });
    expect(insertedRows[1]).toMatchObject({
      municipalityCode: '07213',
      municipalityName: '伊達市',
      prefecture: '福島県',
    });

    expect(mockUpsert).toHaveBeenCalledTimes(2);
    expect(mockUpsert.mock.calls[0][1]).toMatchObject({
      municipalityCode: '01233',
      municipalityName: '伊達市',
      prefecture: '北海道',
    });
    expect(mockUpsert.mock.calls[1][1]).toMatchObject({
      municipalityCode: '07213',
      municipalityName: '伊達市',
      prefecture: '福島県',
    });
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
    expect(mockUpsert).not.toHaveBeenCalled();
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
