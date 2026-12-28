import { db } from '@/lib/db';
import {
  srsRecords,
  municipalityQuizResults,
  type SrsRecord,
  type NewSrsRecord,
} from '@/lib/db/schema';
import { eq, and, inArray, sql } from 'drizzle-orm';
import { computeSrsUpdate } from './update';
import { alreadyAdvancedToday } from './scheduler';
import type { SrsStatus } from './types';

export interface UpsertSrsRecordInput {
  municipalityCode: string;
  municipalityName: string;
  prefecture: string;
  mode: string;
  isCorrect: boolean;
  answerTimeMs?: number;
}

type DbClient = typeof db | Parameters<Parameters<typeof db.transaction>[0]>[0];

function validateBatchInputs(inputs: UpsertSrsRecordInput[]): { mode: string; codes: string[] } {
  const mode = inputs[0].mode;
  const seenCodes = new Set<string>();
  for (const input of inputs) {
    if (input.mode !== mode) {
      throw new Error('Inconsistent modes in SRS batch');
    }
    if (seenCodes.has(input.municipalityCode)) {
      throw new Error('Duplicate municipalityCode in SRS batch');
    }
    seenCodes.add(input.municipalityCode);
  }
  return { mode, codes: Array.from(seenCodes) };
}

async function fetchEverWrongCodes(
  userId: string,
  mode: string,
  codes: string[],
  client: DbClient,
): Promise<Set<string>> {
  if (codes.length === 0) return new Set();
  const wrongRows = await (client as typeof db)
    .selectDistinct({ municipalityCode: municipalityQuizResults.municipalityCode })
    .from(municipalityQuizResults)
    .where(
      and(
        eq(municipalityQuizResults.userId, userId),
        eq(municipalityQuizResults.mode, mode),
        eq(municipalityQuizResults.isCorrect, false),
        inArray(municipalityQuizResults.municipalityCode, codes),
      ),
    );
  return new Set(wrongRows.map((row) => row.municipalityCode));
}

function buildSrsBatchPlan(
  userId: string,
  inputs: UpsertSrsRecordInput[],
  existingByCode: Map<string, SrsRecord>,
  everWrongCodes: Set<string>,
  now: Date,
): { skippedCodes: string[]; rowsToUpsert: NewSrsRecord[] } {
  const skippedCodes: string[] = [];
  const rowsToUpsert: NewSrsRecord[] = [];

  for (const input of inputs) {
    const existing = existingByCode.get(input.municipalityCode);
    const action = computeSrsUpdate(
      existing
        ? {
            easeFactor: existing.easeFactor,
            repetition: existing.repetition,
            interval: existing.interval,
            status: existing.status as SrsStatus,
            dueDate: existing.dueDate,
            lastReviewedAt: existing.lastReviewedAt,
          }
        : null,
      input.isCorrect,
      now,
      everWrongCodes.has(input.municipalityCode),
      input.answerTimeMs,
    );

    if (action.kind === 'skip') {
      skippedCodes.push(input.municipalityCode);
      continue;
    }

    rowsToUpsert.push({
      userId,
      municipalityCode: input.municipalityCode,
      municipalityName: input.municipalityName,
      prefecture: input.prefecture,
      mode: input.mode,
      easeFactor: action.easeFactor,
      repetition: action.repetition,
      interval: action.interval,
      dueDate: action.dueDate,
      lastReviewedAt: action.lastReviewedAt,
      status: action.status,
    });
  }

  return { skippedCodes, rowsToUpsert };
}

/**
 * 複数件の解答結果に基づく SRS（SM-2 間隔反復）レコードのバッチ更新処理。
 *
 * 設計方針:
 * - 既存レコード照会・誤答履歴照会・UPSERT をそれぞれ最大1クエリに集約する。
 * - 早期卒業判定（result.repetition >= 2）に影響する正解レコードのみ過去の誤答履歴（everWrong）を照会する。
 * - 同日ガードで更新しなかった municipalityCode 一覧を返す。
 */
export async function upsertSrsRecordsBatch(
  userId: string,
  inputs: UpsertSrsRecordInput[],
  client: DbClient = db,
  now: Date = new Date(),
): Promise<string[]> {
  if (inputs.length === 0) return [];

  const { mode, codes } = validateBatchInputs(inputs);

  const existingRows = await (client as typeof db)
    .select()
    .from(srsRecords)
    .where(
      and(
        eq(srsRecords.userId, userId),
        eq(srsRecords.mode, mode),
        inArray(srsRecords.municipalityCode, codes),
      ),
    );
  const existingByCode = new Map(existingRows.map((row) => [row.municipalityCode, row]));

  const codesNeedingEverWrong = inputs
    .filter((input) => {
      if (!input.isCorrect) return false;
      const existing = existingByCode.get(input.municipalityCode);
      return existing !== undefined && !alreadyAdvancedToday(existing, now) && existing.repetition >= 1;
    })
    .map((input) => input.municipalityCode);

  const everWrongCodes = await fetchEverWrongCodes(userId, mode, codesNeedingEverWrong, client);
  const { skippedCodes, rowsToUpsert } = buildSrsBatchPlan(
    userId,
    inputs,
    existingByCode,
    everWrongCodes,
    now,
  );

  if (rowsToUpsert.length > 0) {
    await (client as typeof db)
      .insert(srsRecords)
      .values(rowsToUpsert)
      .onConflictDoUpdate({
        target: [srsRecords.userId, srsRecords.municipalityCode, srsRecords.mode],
        set: {
          easeFactor: sql`excluded.ease_factor`,
          repetition: sql`excluded.repetition`,
          interval: sql`excluded.interval`,
          dueDate: sql`excluded.due_date`,
          lastReviewedAt: sql`excluded.last_reviewed_at`,
          status: sql`excluded.status`,
        },
      });
  }

  return skippedCodes;
}

/**
 * 解答結果に基づく SRS（SM-2 間隔反復）レコードの更新処理。
 *
 * 同日ガードで更新しなかった場合は 'skipped' を返す。復習完了画面は、回答前後のスナップショット差分だけでは
 * 別タブの更新と自分の更新を区別できないため、この戻り値で「同日回答済み」を判定する。
 */
export async function upsertSrsRecord(
  userId: string,
  input: UpsertSrsRecordInput,
  client: DbClient = db,
): Promise<'updated' | 'skipped'> {
  const skippedCodes = await upsertSrsRecordsBatch(userId, [input], client);
  return skippedCodes.length > 0 ? 'skipped' : 'updated';
}
