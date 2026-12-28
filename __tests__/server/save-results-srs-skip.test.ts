import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));

vi.mock('@/lib/auth/current-user', () => ({
  requireUserId: () => Promise.resolve('user-123'),
}));

vi.mock('@/lib/quiz/rate-limit', () => ({
  checkRateLimit: () => true,
}));

const mockUpsertBatch = vi.fn<
  (
    userId: string,
    inputs: Array<{ municipalityCode: string }>,
    client: unknown,
    now?: Date,
  ) => Promise<string[]>
>();
vi.mock('@/lib/quiz/srs/record-service', () => ({
  upsertSrsRecord: vi.fn(),
  upsertSrsRecordsBatch: (
    userId: string,
    inputs: Array<{ municipalityCode: string }>,
    client: unknown,
    now?: Date,
  ) => mockUpsertBatch(userId, inputs, client, now),
}));

const masterLookup = { limit: () => Promise.resolve([{ code: '01202' }]) };
const selectChain = { from: () => ({ where: () => masterLookup }) };
const insertChain = { values: () => Promise.resolve() };
const tx = { insert: () => insertChain };

vi.mock('@/lib/db', () => ({
  db: {
    select: () => selectChain,
    transaction: <T>(cb: (client: unknown) => Promise<T>) => cb(tx),
  },
}));

import { saveMunicipalityQuizResults } from '@/app/(app)/quiz/municipality/actions';

const input = {
  municipalityCode: '01202',
  municipalityName: '函館市',
  prefecture: '北海道',
  mode: 'B' as const,
  isCorrect: true,
};

describe('saveMunicipalityQuizResults — 同日ガードのスキップ報告', () => {
  beforeEach(() => {
    mockUpsertBatch.mockReset();
  });

  it('SRS 更新が同日ガードでスキップされたコードを srsSkippedCodes で返す', async () => {
    mockUpsertBatch.mockResolvedValueOnce(['01202']);
    await expect(saveMunicipalityQuizResults([input])).resolves.toEqual({
      quizPersisted: true,
      srsPersisted: true,
      srsSkippedCodes: ['01202'],
    });
    expect(mockUpsertBatch).toHaveBeenCalledTimes(1);
    expect(mockUpsertBatch).toHaveBeenCalledWith('user-123', [input], tx, expect.any(Date));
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
