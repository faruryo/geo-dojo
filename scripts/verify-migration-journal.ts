import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

export interface JournalEntry {
  idx: number;
  when: number;
  tag: string;
}

interface JournalDocument {
  entries?: unknown;
}

function validateEntrySequence(entries: JournalEntry[]): string[] {
  const errors: string[] = [];
  const seenTags = new Set<string>();
  let previous: JournalEntry | undefined;

  for (const [i, entry] of entries.entries()) {
    if (!Number.isInteger(entry.idx) || entry.idx !== i) {
      errors.push(
        `Entry at position ${i} (${entry.tag}) has idx=${entry.idx}; expected sequential idx=${i}.`,
      );
    }
    if (!Number.isSafeInteger(entry.when)) {
      errors.push(
        `Entry "${entry.tag}" has invalid non-integer when timestamp: ${String(entry.when)}.`,
      );
    } else if (previous !== undefined && entry.when <= previous.when) {
      errors.push(
        `Entry "${entry.tag}" has non-monotonic when=${entry.when} <= previous "${previous.tag}" when=${previous.when}.`,
      );
    }
    if (typeof entry.tag !== 'string' || entry.tag.trim() === '') {
      errors.push(`Entry at position ${i} has an empty or invalid tag.`);
    } else if (seenTags.has(entry.tag)) {
      errors.push(`Duplicate journal tag "${entry.tag}".`);
    } else {
      seenTags.add(entry.tag);
    }
    previous = entry;
  }

  return errors;
}

function validateSqlFileParity(
  entries: JournalEntry[],
  sqlFiles: string[],
): string[] {
  const errors: string[] = [];
  const journalTags = new Set(entries.map((entry) => entry.tag));
  const fileTags = new Set(
    sqlFiles
      .filter((file) => file.endsWith('.sql'))
      .map((file) => file.slice(0, -'.sql'.length)),
  );

  for (const tag of [...fileTags].sort((a, b) => a.localeCompare(b))) {
    if (!journalTags.has(tag)) {
      errors.push(
        `SQL migration "${tag}.sql" is missing from meta/_journal.json.`,
      );
    }
  }

  for (const tag of [...journalTags].sort((a, b) => a.localeCompare(b))) {
    if (!fileTags.has(tag)) {
      errors.push(
        `Journal entry "${tag}" has no matching "${tag}.sql" file in supabase/migrations.`,
      );
    }
  }

  return errors;
}

export function validateMigrationJournal(
  entries: JournalEntry[],
  sqlFiles: string[],
): string[] {
  if (entries.length === 0) {
    return ['Journal entries must not be empty.'];
  }

  return [
    ...validateEntrySequence(entries),
    ...validateSqlFileParity(entries, sqlFiles),
  ];
}

function isJournalEntry(value: unknown): value is JournalEntry {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.idx === 'number' &&
    typeof candidate.when === 'number' &&
    typeof candidate.tag === 'string'
  );
}

function parseJournalEntries(rawJson: string): JournalEntry[] {
  const parsed: unknown = JSON.parse(rawJson);
  if (typeof parsed !== 'object' || parsed === null) {
    throw new Error('meta/_journal.json must be a JSON object.');
  }
  const doc = parsed as JournalDocument;
  if (!Array.isArray(doc.entries)) {
    throw new Error('meta/_journal.json must contain an "entries" array.');
  }
  const invalidIndex = doc.entries.findIndex((item) => !isJournalEntry(item));
  if (invalidIndex !== -1) {
    throw new Error(
      `meta/_journal.json entry at position ${invalidIndex} is missing numeric idx/when or string tag.`,
    );
  }
  return doc.entries;
}

function runCli(): void {
  const rawJournal = readFileSync(
    'supabase/migrations/meta/_journal.json',
    'utf-8',
  );
  const entries = parseJournalEntries(rawJournal);
  const sqlFiles = readdirSync('supabase/migrations').filter((file) =>
    file.endsWith('.sql'),
  );
  const errors = validateMigrationJournal(entries, sqlFiles);

  if (errors.length > 0) {
    console.error('Migration journal verification failed:');
    for (const error of errors) {
      console.error(`- ${error}`);
    }
    process.exitCode = 1;
    return;
  }

  console.log(
    `Migration journal verified (${entries.length} monotonic entries matching ${sqlFiles.length} SQL files).`,
  );
}

const currentFile = fileURLToPath(import.meta.url);
const invokedFile = process.argv[1] ? path.resolve(process.argv[1]) : '';
if (invokedFile === currentFile) {
  runCli();
}
