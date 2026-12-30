import * as fs from 'fs';
import * as path from 'path';
import { describe, expect, it } from 'vitest';
import { isUnassignedMunicipality } from '@/lib/map/municipality-filter';
import {
  assertCleanupAllowed,
  chunkArray,
  isLocalDatabaseUrl,
  parseCleanupArgs,
  parseSyncArgs,
} from '@/scripts/lib/bootstrap-guards';

const ROOT = path.resolve(__dirname, '..', '..');

describe('parseSyncArgs', () => {
  it('defaults to preserving seed names and live e-Stat mode', () => {
    expect(parseSyncArgs([])).toEqual({
      fromSnapshot: false,
      overwriteSeedNames: false,
      writeSnapshot: false,
    });
  });

  it('enables offline snapshot mode with --from-snapshot', () => {
    expect(parseSyncArgs(['--from-snapshot'])).toEqual({
      fromSnapshot: true,
      overwriteSeedNames: false,
      writeSnapshot: false,
    });
  });

  it('requires explicit --overwrite-seed-names to overwrite municipalities.json', () => {
    expect(parseSyncArgs(['--overwrite-seed-names'])).toEqual({
      fromSnapshot: false,
      overwriteSeedNames: true,
      writeSnapshot: false,
    });
  });

  it('accepts legacy --keep-seed-names as a safe no-op', () => {
    expect(parseSyncArgs(['--keep-seed-names'])).toEqual({
      fromSnapshot: false,
      overwriteSeedNames: false,
      writeSnapshot: false,
    });
  });

  it('rejects conflicting flags', () => {
    expect(() => parseSyncArgs(['--overwrite-seed-names', '--keep-seed-names'])).toThrow(
      /Cannot combine/,
    );
    expect(() => parseSyncArgs(['--from-snapshot', '--overwrite-seed-names'])).toThrow(
      /Cannot combine/,
    );
  });
});

describe('cleanup-master guards', () => {
  it('defaults to dry-run preview without --execute', () => {
    expect(parseCleanupArgs([])).toEqual({ execute: false, allowRemote: false });
    expect(() =>
      assertCleanupAllowed('postgresql://user:pass@prod.supabase.co:5432/postgres', {
        execute: false,
        allowRemote: false,
      }),
    ).not.toThrow();
  });

  it('detects local vs remote database URLs', () => {
    expect(isLocalDatabaseUrl('postgresql://postgres:postgres@localhost:54322/postgres')).toBe(true);
    expect(isLocalDatabaseUrl('postgresql://postgres:postgres@127.0.0.1:54322/postgres')).toBe(true);
    expect(isLocalDatabaseUrl('postgresql://user:pass@db.example.supabase.co:5432/postgres')).toBe(
      false,
    );
    expect(isLocalDatabaseUrl('not-a-url')).toBe(false);
  });

  it('blocks --execute on non-local databases unless --allow-remote is passed', () => {
    const remoteUrl = 'postgresql://user:pass@db.example.supabase.co:5432/postgres';
    expect(() =>
      assertCleanupAllowed(remoteUrl, { execute: true, allowRemote: false }),
    ).toThrow(/--allow-remote/);

    expect(() =>
      assertCleanupAllowed(remoteUrl, { execute: true, allowRemote: true }),
    ).not.toThrow();

    expect(() =>
      assertCleanupAllowed('postgresql://postgres:postgres@127.0.0.1:54322/postgres', {
        execute: true,
        allowRemote: false,
      }),
    ).not.toThrow();
  });
});

describe('chunkArray', () => {
  it('splits arrays into bounded chunks', () => {
    expect(chunkArray([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]]);
    expect(chunkArray([], 200)).toEqual([]);
  });

  it('rejects non-positive chunk sizes', () => {
    expect(() => chunkArray([1], 0)).toThrow(/positive integer/);
    expect(() => chunkArray([1], -5)).toThrow(/positive integer/);
  });
});

describe('checked-in municipality seed parity', () => {
  it('keeps public/municipalities.json, offline master snapshot, and kana seed aligned at 1,898 clean entries', () => {
    const publicSeeds = JSON.parse(
      fs.readFileSync(path.join(ROOT, 'public', 'municipalities.json'), 'utf-8'),
    ) as Array<{ code: string; name: string; prefecture: string; region: string }>;
    const masterSnapshot = JSON.parse(
      fs.readFileSync(path.join(ROOT, 'scripts', 'data', 'municipality-master-seed.json'), 'utf-8'),
    ) as Array<{
      code: string;
      name: string;
      prefecture: string;
      region: string;
      population: number | null;
      populationYear: number | null;
      difficulty: string;
    }>;
    const kanaSeed = JSON.parse(
      fs.readFileSync(path.join(ROOT, 'scripts', 'data', 'municipality-kana-seed.json'), 'utf-8'),
    ) as Record<string, string>;

    expect(publicSeeds).toHaveLength(1898);
    expect(masterSnapshot).toHaveLength(1898);
    expect(Object.keys(kanaSeed)).toHaveLength(1898);

    expect(publicSeeds.filter((s) => isUnassignedMunicipality(s.code, s.name))).toEqual([]);
    expect(masterSnapshot.filter((s) => isUnassignedMunicipality(s.code, s.name))).toEqual([]);

    const validDifficulties = new Set(['easy', 'medium', 'hard', 'expert']);
    for (const row of masterSnapshot) {
      expect(validDifficulties.has(row.difficulty)).toBe(true);
    }

    const publicCodes = publicSeeds.map((s) => s.code);
    const snapshotCodes = masterSnapshot.map((s) => s.code);
    const kanaCodes = Object.keys(kanaSeed).sort((a, b) => a.localeCompare(b));

    expect(snapshotCodes).toEqual(publicCodes);
    expect(kanaCodes).toEqual(publicCodes);
  });
});
