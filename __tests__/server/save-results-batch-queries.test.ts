import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));

vi.mock('@/lib/auth/current-user', () => ({
  requireUserId: () => Promise.resolve('user-123'),
}));

vi.mock('@/lib/quiz/rate-limit', () => ({
  checkRateLimit: () => true,
}));

import type { SrsRecord } from '@/lib/db/schema';

interface MasterRow {
  code: string;
  name: string;
  prefecture: string;
  isEligible: boolean;
}

const mockState = {
  masterRows: [] as MasterRow[],
  existingSrsRows: [] as SrsRecord[],
  everWrongCodes: [] as string[],
  outerQueryCount: 0,
  txQueryCount: 0,
};

function resolveEverWrongRows() {
  return Promise.resolve(
    mockState.everWrongCodes.map((municipalityCode) => ({ municipalityCode })),
  );
}

function createTxClient() {
  return {
    select: () => {
      mockState.txQueryCount += 1;
      return {
        from: () => ({
          where: () => Promise.resolve(mockState.existingSrsRows),
        }),
      };
    },
    selectDistinct: () => {
      mockState.txQueryCount += 1;
      return {
        from: () => ({
          where: resolveEverWrongRows,
        }),
      };
    },
    insert: () => ({
      values: () => {
        mockState.txQueryCount += 1;
        const result = Promise.resolve();
        return Object.assign(result, {
          onConflictDoUpdate: () => Promise.resolve(),
        });
      },
    }),
  };
}

vi.mock('@/lib/db', () => ({
  db: {
    select: () => {
      mockState.outerQueryCount += 1;
      return {
        from: () => ({
          where: () => Promise.resolve(mockState.masterRows),
        }),
      };
    },
    transaction: <T>(cb: (client: ReturnType<typeof createTxClient>) => Promise<T>) =>
      cb(createTxClient()),
  },
}));

import {
  saveMunicipalityQuizResults,
  type SaveMunicipalityQuizResultInput,
} from '@/app/(app)/quiz/municipality/actions';

function makeModeAInputs(count: number, name = '池田町'): SaveMunicipalityQuizResultInput[] {
  return Array.from({ length: count }, (_, idx) => ({
    municipalityCode: String(10001 + idx),
    municipalityName: name,
    prefecture: `県${idx + 1}`,
    mode: 'A' as const,
    isCorrect: true,
  }));
}

function makeMasterRows(inputs: SaveMunicipalityQuizResultInput[], isEligible = true): MasterRow[] {
  return inputs.map((item) => ({
    code: item.municipalityCode,
    name: item.municipalityName,
    prefecture: item.prefecture,
    isEligible,
  }));
}

function makeExistingSrs(
  input: SaveMunicipalityQuizResultInput,
  overrides: Partial<SrsRecord> = {},
): SrsRecord {
  return {
    id: `srs-${input.municipalityCode}`,
    userId: 'user-123',
    municipalityCode: input.municipalityCode,
    municipalityName: input.municipalityName,
    prefecture: input.prefecture,
    mode: input.mode,
    easeFactor: 2.5,
    repetition: 1,
    interval: 1,
    dueDate: new Date('2020-01-01T00:00:00Z'),
    lastReviewedAt: new Date('2019-12-31T00:00:00Z'),
    status: 'reviewing',
    createdAt: new Date('2019-12-30T00:00:00Z'),
    ...overrides,
  };
}

describe('saveMunicipalityQuizResults — Mode A クエリ数と検証の回帰テスト', () => {
  beforeEach(() => {
    mockState.masterRows = [];
    mockState.existingSrsRows = [];
    mockState.everWrongCodes = [];
    mockState.outerQueryCount = 0;
    mockState.txQueryCount = 0;
  });

  it('10県の Mode A 保存で everWrong 照会が必要な場合も合計5クエリ（tx内4クエリ）以下で完了する', async () => {
    const inputs = makeModeAInputs(10);
    mockState.masterRows = makeMasterRows(inputs);
    mockState.existingSrsRows = inputs.map((i) => makeExistingSrs(i, { repetition: 1 }));
    mockState.everWrongCodes = [inputs[0].municipalityCode];

    const res = await saveMunicipalityQuizResults(inputs);

    expect(res).toEqual({ quizPersisted: true, srsPersisted: true, srsSkippedCodes: [] });
    expect(mockState.outerQueryCount).toBe(1);
    expect(mockState.txQueryCount).toBe(4);
    expect(mockState.outerQueryCount + mockState.txQueryCount).toBe(5);
  });

  it('10県の Mode A 新規レコード保存では合計4クエリ（tx内3クエリ）で完了する', async () => {
    const inputs = makeModeAInputs(10);
    mockState.masterRows = makeMasterRows(inputs);
    mockState.existingSrsRows = [];

    const res = await saveMunicipalityQuizResults(inputs);

    expect(res).toEqual({ quizPersisted: true, srsPersisted: true, srsSkippedCodes: [] });
    expect(mockState.outerQueryCount).toBe(1);
    expect(mockState.txQueryCount).toBe(3);
    expect(mockState.outerQueryCount + mockState.txQueryCount).toBe(4);
  });

  it('10県の Mode A 全件同日スキップ時は合計3クエリ（tx内2クエリ）で完了する', async () => {
    const inputs = makeModeAInputs(10);
    const now = new Date();
    const futureDue = new Date(now.getTime() + 48 * 60 * 60 * 1000);
    mockState.masterRows = makeMasterRows(inputs);
    mockState.existingSrsRows = inputs.map((i) =>
      makeExistingSrs(i, {
        repetition: 2,
        lastReviewedAt: now,
        dueDate: futureDue,
      }),
    );

    const res = await saveMunicipalityQuizResults(inputs);

    expect(res).toEqual({
      quizPersisted: true,
      srsPersisted: true,
      srsSkippedCodes: inputs.map((i) => i.municipalityCode),
    });
    expect(mockState.outerQueryCount).toBe(1);
    expect(mockState.txQueryCount).toBe(2);
    expect(mockState.outerQueryCount + mockState.txQueryCount).toBe(3);
  });

  it('results[0].municipalityName がマスタの正式名と不一致なら expectedPrefectures 判定前にエラーになる', async () => {
    const inputs = makeModeAInputs(2, '偽名町');
    mockState.masterRows = [
      { code: inputs[0].municipalityCode, name: '池田町', prefecture: '県1', isEligible: true },
      { code: inputs[1].municipalityCode, name: '池田町', prefecture: '県2', isEligible: true },
    ];

    await expect(saveMunicipalityQuizResults(inputs)).rejects.toThrow(
      'Input municipalityName does not match master canonical name',
    );
    expect(mockState.outerQueryCount).toBe(1);
    expect(mockState.txQueryCount).toBe(0);
  });

  it('対象外マスタ行（東京23区や県名同名市など isEligible=false）を含むコードは拒否する', async () => {
    const inputs = makeModeAInputs(1, '千代田区');
    mockState.masterRows = [
      { code: inputs[0].municipalityCode, name: '千代田区', prefecture: '東京都', isEligible: false },
    ];

    await expect(saveMunicipalityQuizResults(inputs)).rejects.toThrow(
      'Mode A batch must contain one representative code for each eligible prefecture',
    );
    expect(mockState.outerQueryCount).toBe(1);
    expect(mockState.txQueryCount).toBe(0);
  });

  it('対象県が不足している Mode A バッチは拒否する', async () => {
    const inputs = makeModeAInputs(1, '池田町');
    mockState.masterRows = [
      { code: inputs[0].municipalityCode, name: '池田町', prefecture: '北海道', isEligible: true },
      { code: '99999', name: '池田町', prefecture: '福井県', isEligible: true },
    ];

    await expect(saveMunicipalityQuizResults(inputs)).rejects.toThrow(
      'Mode A batch must contain one representative code for each eligible prefecture',
    );
    expect(mockState.outerQueryCount).toBe(1);
    expect(mockState.txQueryCount).toBe(0);
  });
});
