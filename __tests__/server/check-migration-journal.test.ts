import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { validateMigrationJournal } from '@/scripts/check-migration-journal.mjs';

const MIGRATIONS_DIR = path.resolve(
  __dirname,
  '..',
  '..',
  'supabase',
  'migrations',
);

interface JournalEntry {
  idx: number;
  when: number;
  tag: string;
}

function readRepoJournal(): JournalEntry[] {
  const raw = readFileSync(
    path.join(MIGRATIONS_DIR, 'meta', '_journal.json'),
    'utf8',
  );
  return (JSON.parse(raw) as { entries: JournalEntry[] }).entries;
}

describe('check-migration-journal.mjs', () => {
  it('passes on the current repository journal including the grandfathered 0003 pair', () => {
    const entries = readRepoJournal();
    const sqlFiles = readdirSync(MIGRATIONS_DIR).filter((file) =>
      file.endsWith('.sql'),
    );
    expect(validateMigrationJournal(entries, sqlFiles)).toEqual([]);
  });

  it('rejects a new duplicate numeric prefix', () => {
    const entries: JournalEntry[] = [
      { idx: 0, when: 1000, tag: '0000_init' },
      { idx: 1, when: 2000, tag: '0001_first' },
      { idx: 2, when: 3000, tag: '0001_second' },
    ];
    const errors = validateMigrationJournal(entries, [
      '0000_init.sql',
      '0001_first.sql',
      '0001_second.sql',
    ]);
    expect(errors.some((e) => e.includes('Duplicate numeric migration prefix "0001"'))).toBe(true);
  });

  it('rejects a third 0003_* entry beyond the grandfathered pair', () => {
    const entries: JournalEntry[] = [
      { idx: 0, when: 1000, tag: '0003_cleanup_same_name_history' },
      { idx: 1, when: 2000, tag: '0003_lowly_lady_vermin' },
      { idx: 2, when: 3000, tag: '0003_new_extra' },
    ];
    const errors = validateMigrationJournal(entries, [
      '0003_cleanup_same_name_history.sql',
      '0003_lowly_lady_vermin.sql',
      '0003_new_extra.sql',
    ]);
    expect(errors.some((e) => e.includes('Duplicate numeric migration prefix "0003"'))).toBe(true);
  });

  it('rejects out-of-order when timestamps', () => {
    const entries: JournalEntry[] = [
      { idx: 0, when: 2000, tag: '0000_init' },
      { idx: 1, when: 1999, tag: '0001_out_of_order' },
    ];
    const errors = validateMigrationJournal(entries, [
      '0000_init.sql',
      '0001_out_of_order.sql',
    ]);
    expect(errors.some((e) => e.includes('non-monotonic when'))).toBe(true);
  });

  it('rejects missing .sql file for a journal entry', () => {
    const entries: JournalEntry[] = [
      { idx: 0, when: 1000, tag: '0000_init' },
      { idx: 1, when: 2000, tag: '0001_missing' },
    ];
    const errors = validateMigrationJournal(entries, ['0000_init.sql']);
    expect(errors.some((e) => e.includes('0001_missing.sql'))).toBe(true);
  });

  it('rejects unregistered .sql file not in journal', () => {
    const entries: JournalEntry[] = [{ idx: 0, when: 1000, tag: '0000_init' }];
    const errors = validateMigrationJournal(entries, [
      '0000_init.sql',
      '0001_unregistered.sql',
    ]);
    expect(errors.some((e) => e.includes('0001_unregistered.sql'))).toBe(true);
  });

  it('rejects non-sequential idx', () => {
    const entries: JournalEntry[] = [
      { idx: 0, when: 1000, tag: '0000_init' },
      { idx: 2, when: 2000, tag: '0001_gap' },
    ];
    const errors = validateMigrationJournal(entries, [
      '0000_init.sql',
      '0001_gap.sql',
    ]);
    expect(errors.some((e) => e.includes('expected sequential idx=1'))).toBe(true);
  });
});
