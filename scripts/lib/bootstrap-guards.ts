export interface SyncCliOptions {
  readonly fromSnapshot: boolean;
  readonly overwriteSeedNames: boolean;
  readonly writeSnapshot: boolean;
}

export interface CleanupCliOptions {
  readonly execute: boolean;
  readonly allowRemote: boolean;
}

export function parseSyncArgs(argv: readonly string[]): SyncCliOptions {
  const fromSnapshot = argv.includes('--from-snapshot');
  const overwriteSeedNames = argv.includes('--overwrite-seed-names');
  const keepSeedNames = argv.includes('--keep-seed-names');
  const writeSnapshot = argv.includes('--write-snapshot');

  if (overwriteSeedNames && keepSeedNames) {
    throw new Error('Cannot combine --overwrite-seed-names and --keep-seed-names');
  }
  if (fromSnapshot && overwriteSeedNames) {
    throw new Error('Cannot combine --from-snapshot and --overwrite-seed-names');
  }

  return {
    fromSnapshot,
    overwriteSeedNames,
    writeSnapshot,
  };
}

export function parseCleanupArgs(argv: readonly string[]): CleanupCliOptions {
  return {
    execute: argv.includes('--execute'),
    allowRemote: argv.includes('--allow-remote'),
  };
}

export function isLocalDatabaseUrl(databaseUrl: string): boolean {
  try {
    const parsed = new URL(databaseUrl);
    return parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1';
  } catch {
    return false;
  }
}

export function assertCleanupAllowed(
  databaseUrl: string,
  options: CleanupCliOptions,
): void {
  if (!options.execute) return;
  if (isLocalDatabaseUrl(databaseUrl) || options.allowRemote) return;

  let host = '<invalid-url>';
  try {
    host = new URL(databaseUrl).hostname || host;
  } catch {
    // Keep fallback host label for malformed URLs.
  }
  throw new Error(
    `Refusing to execute DELETE against non-local database host "${host}". Pass --allow-remote to confirm.`,
  );
}

export function chunkArray<T>(items: readonly T[], size: number): T[][] {
  if (!Number.isInteger(size) || size <= 0) {
    throw new Error(`Batch size must be a positive integer (received ${size})`);
  }
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size));
  }
  return chunks;
}
