import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const GRANDFATHERED_DUPLICATE_PREFIXES = new Map([
  [
    '0003',
    new Set(['0003_cleanup_same_name_history', '0003_lowly_lady_vermin']),
  ],
]);

const NUMERIC_PREFIX_RE = /^(\d+)_/;

const validateEntrySequence = (entries) => {
  const errors = [];
  const seenTags = new Set();
  let previous;

  for (const [i, entry] of entries.entries()) {
    if (!Number.isInteger(entry.idx) || entry.idx !== i) {
      errors.push(
        `Entry at position ${i} (${String(entry.tag)}) has idx=${String(entry.idx)}; expected sequential idx=${i}.`,
      );
    }
    if (!Number.isSafeInteger(entry.when)) {
      errors.push(
        `Entry "${String(entry.tag)}" has invalid non-integer when timestamp: ${String(entry.when)}.`,
      );
    } else if (previous !== undefined && entry.when <= previous.when) {
      errors.push(
        `Entry "${String(entry.tag)}" has non-monotonic when=${entry.when} <= previous "${previous.tag}" when=${previous.when}.`,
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
};

const validateDuplicatePrefixes = (entries) => {
  const errors = [];
  const tagsByPrefix = new Map();

  for (const entry of entries) {
    if (typeof entry.tag !== 'string') continue;
    const match = NUMERIC_PREFIX_RE.exec(entry.tag);
    if (!match) continue;
    const prefix = match[1];
    const list = tagsByPrefix.get(prefix) ?? [];
    list.push(entry.tag);
    tagsByPrefix.set(prefix, list);
  }

  for (const [prefix, tags] of tagsByPrefix.entries()) {
    if (tags.length <= 1) continue;
    const allowed = GRANDFATHERED_DUPLICATE_PREFIXES.get(prefix);
    const isGrandfathered =
      allowed !== undefined &&
      tags.length <= allowed.size &&
      tags.every((tag) => allowed.has(tag));

    if (!isGrandfathered) {
      errors.push(
        `Duplicate numeric migration prefix "${prefix}" in journal tags: ${tags.join(', ')}.`,
      );
    }
  }

  return errors;
};

const validateSqlFileParity = (entries, sqlFiles) => {
  const errors = [];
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
};

/**
 * @param {Array<{ idx: number; when: number; tag: string }>} entries
 * @param {string[]} sqlFiles
 * @returns {string[]}
 */
export const validateMigrationJournal = (entries, sqlFiles) => {
  if (!Array.isArray(entries) || entries.length === 0) {
    return ['Journal entries must not be empty.'];
  }

  return [
    ...validateEntrySequence(entries),
    ...validateDuplicatePrefixes(entries),
    ...validateSqlFileParity(entries, sqlFiles),
  ];
};

const isJournalEntry = (value) =>
  typeof value === 'object' &&
  value !== null &&
  typeof value.idx === 'number' &&
  typeof value.when === 'number' &&
  typeof value.tag === 'string';

const parseJournalEntries = (rawJson) => {
  const parsed = JSON.parse(rawJson);
  if (typeof parsed !== 'object' || parsed === null) {
    throw new Error('meta/_journal.json must be a JSON object.');
  }
  if (!Array.isArray(parsed.entries)) {
    throw new Error('meta/_journal.json must contain an "entries" array.');
  }
  const invalidIndex = parsed.entries.findIndex((item) => !isJournalEntry(item));
  if (invalidIndex !== -1) {
    throw new Error(
      `meta/_journal.json entry at position ${invalidIndex} is missing numeric idx/when or string tag.`,
    );
  }
  return parsed.entries;
};

const runCli = () => {
  const rawJournal = readFileSync(
    'supabase/migrations/meta/_journal.json',
    'utf8',
  );
  const entries = parseJournalEntries(rawJournal);
  const sqlFiles = readdirSync('supabase/migrations').filter((file) =>
    file.endsWith('.sql'),
  );
  const errors = validateMigrationJournal(entries, sqlFiles);

  if (errors.length > 0) {
    console.error('Migration journal check failed:');
    for (const error of errors) {
      console.error(`- ${error}`);
    }
    process.exitCode = 1;
    return;
  }

  console.log(
    `Migration journal check passed (${entries.length} monotonic entries matching ${sqlFiles.length} SQL files).`,
  );
};

const currentFile = fileURLToPath(import.meta.url);
const invokedFile = process.argv[1] ? path.resolve(process.argv[1]) : '';
if (invokedFile === currentFile) {
  runCli();
}
