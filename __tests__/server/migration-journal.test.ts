import { describe, it, expect } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import {
  validateMigrationJournal,
  type JournalEntry,
} from '@/scripts/verify-migration-journal';

/**
 * 回帰防止: supabase/migrations の SQL はすべて drizzle の journal に載っていること。
 *
 * `drizzle-kit migrate`（本番 CI の migrate.yml）は meta/_journal.json に載った
 * migration しか適用しない。一方 `supabase db reset` はフォルダ内の SQL を名前順に
 * 全部適用するので、journal 漏れはローカルでは気付けない。実際
 * `0003_cleanup_same_name_history` と `0004_add_answer_time_ms` が journal に無く、
 * 新規 DB を drizzle-kit migrate で作ると answer_time_ms 列が欠けて推薦取得が失敗した。
 *
 * drizzle は「DB に記録された最後の created_at より when が大きい migration」だけを
 * 適用するため、when は tag の並びどおり単調増加である必要がある。
 */
const MIGRATIONS_DIR = path.resolve(__dirname, '..', '..', 'supabase', 'migrations');

function readJournal(): JournalEntry[] {
  const raw = fs.readFileSync(path.join(MIGRATIONS_DIR, 'meta', '_journal.json'), 'utf-8');
  return (JSON.parse(raw) as { entries: JournalEntry[] }).entries;
}

describe('migration journal', () => {
  const entries = readJournal();
  const sqlFiles = fs.readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql'));

  it('フォルダ内の SQL と journal の tag が過不足なく一致する', () => {
    const files = sqlFiles
      .map((f) => f.replace(/\.sql$/, ''))
      .sort((a, b) => a.localeCompare(b));
    expect(entries.map((e) => e.tag).sort((a, b) => a.localeCompare(b))).toEqual(files);
  });

  it('idx は 0 からの連番で、when は単調増加する', () => {
    entries.forEach((e, i) => {
      expect(e.idx).toBe(i);
      if (i > 0) expect(e.when).toBeGreaterThan(entries[i - 1].when);
    });
  });

  it('実リポジトリの journal と SQL ファイルが validateMigrationJournal を通過する', () => {
    expect(validateMigrationJournal(entries, sqlFiles)).toEqual([]);
  });
});

describe('validateMigrationJournal', () => {
  it('単調増加する idx / when と一致する SQL ファイルならエラーなし', () => {
    const entries: JournalEntry[] = [
      { idx: 0, when: 1000, tag: '0000_init' },
      { idx: 1, when: 2000, tag: '0001_next' },
    ];
    expect(
      validateMigrationJournal(entries, ['0000_init.sql', '0001_next.sql']),
    ).toEqual([]);
  });

  it('backdated な when タイムスタンプを検出する', () => {
    const entries: JournalEntry[] = [
      { idx: 0, when: 2000, tag: '0000_init' },
      { idx: 1, when: 1500, tag: '0001_backdated' },
    ];
    const errors = validateMigrationJournal(entries, [
      '0000_init.sql',
      '0001_backdated.sql',
    ]);
    expect(errors.some((e) => e.includes('non-monotonic when'))).toBe(true);
  });

  it('同一の when タイムスタンプ（非厳密単調増加）を検出する', () => {
    const entries: JournalEntry[] = [
      { idx: 0, when: 2000, tag: '0000_init' },
      { idx: 1, when: 2000, tag: '0001_same_when' },
    ];
    const errors = validateMigrationJournal(entries, [
      '0000_init.sql',
      '0001_same_when.sql',
    ]);
    expect(errors.some((e) => e.includes('non-monotonic when'))).toBe(true);
  });

  it('連番でない idx を検出する', () => {
    const entries: JournalEntry[] = [
      { idx: 0, when: 1000, tag: '0000_init' },
      { idx: 2, when: 2000, tag: '0001_skipped_idx' },
    ];
    const errors = validateMigrationJournal(entries, [
      '0000_init.sql',
      '0001_skipped_idx.sql',
    ]);
    expect(errors.some((e) => e.includes('expected sequential idx=1'))).toBe(true);
  });

  it('journal 未登録の SQL ファイルを検出する', () => {
    const entries: JournalEntry[] = [
      { idx: 0, when: 1000, tag: '0000_init' },
    ];
    const errors = validateMigrationJournal(entries, [
      '0000_init.sql',
      '0001_unregistered.sql',
    ]);
    expect(errors.some((e) => e.includes('0001_unregistered.sql'))).toBe(true);
  });

  it('SQL ファイルが存在しない journal エントリを検出する', () => {
    const entries: JournalEntry[] = [
      { idx: 0, when: 1000, tag: '0000_init' },
      { idx: 1, when: 2000, tag: '0001_missing_sql' },
    ];
    const errors = validateMigrationJournal(entries, ['0000_init.sql']);
    expect(errors.some((e) => e.includes('0001_missing_sql'))).toBe(true);
  });

  it('重複する tag を検出する', () => {
    const entries: JournalEntry[] = [
      { idx: 0, when: 1000, tag: '0000_init' },
      { idx: 1, when: 2000, tag: '0000_init' },
    ];
    const errors = validateMigrationJournal(entries, ['0000_init.sql']);
    expect(errors.some((e) => e.includes('Duplicate journal tag'))).toBe(true);
  });

  it('空の journal を検出する', () => {
    const errors = validateMigrationJournal([], []);
    expect(errors).toEqual(['Journal entries must not be empty.']);
  });
});
