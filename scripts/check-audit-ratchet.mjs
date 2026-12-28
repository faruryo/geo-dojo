import { spawnSync } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const BASELINE_VERSION = 1;
const BASELINE_REL_PATH = 'quality/audit-ratchet-baseline.json';
const TRACKED_SEVERITIES = new Set(['high', 'critical']);

const toKey = ({ id, moduleName }) => `${id}\0${moduleName}`;

/**
 * @typedef {{ id: string; moduleName: string; severity: string; title: string }} AuditAdvisory
 */

/**
 * @param {unknown} auditReport
 * @returns {AuditAdvisory[]}
 */
export const extractHighCriticalAdvisories = (auditReport) => {
  const rawAdvisories =
    typeof auditReport === 'object' && auditReport !== null && 'advisories' in auditReport
      ? auditReport.advisories
      : undefined;
  if (typeof rawAdvisories !== 'object' || rawAdvisories === null) {
    return [];
  }

  const seen = new Map();
  for (const [key, advisory] of Object.entries(rawAdvisories)) {
    if (typeof advisory !== 'object' || advisory === null) continue;
    const severity =
      typeof advisory.severity === 'string'
        ? advisory.severity.toLowerCase()
        : '';
    if (!TRACKED_SEVERITIES.has(severity)) continue;

    const id = String(advisory.github_advisory_id ?? advisory.id ?? key);
    const moduleName = String(advisory.module_name ?? 'unknown');
    const title = String(advisory.title ?? '');
    const entry = { id, moduleName, severity, title };
    seen.set(toKey(entry), entry);
  }

  return [...seen.values()].sort(
    (left, right) =>
      left.id.localeCompare(right.id) ||
      left.moduleName.localeCompare(right.moduleName),
  );
};

/**
 * @param {AuditAdvisory[]} current
 * @param {AuditAdvisory[]} baselineAdvisories
 * @returns {{ newAdvisories: AuditAdvisory[]; resolvedAdvisories: AuditAdvisory[] }}
 */
export const compareAuditInventory = (current, baselineAdvisories) => {
  const allowedKeys = new Set(baselineAdvisories.map(toKey));
  const currentKeys = new Set(current.map(toKey));

  return {
    newAdvisories: current.filter((entry) => !allowedKeys.has(toKey(entry))),
    resolvedAdvisories: baselineAdvisories.filter(
      (entry) => !currentKeys.has(toKey(entry)),
    ),
  };
};

const runPnpmAudit = () => {
  const auditArgs = ['audit', '--prod', '--audit-level=high', '--json'];
  const npmExecPath = process.env.npm_execpath;
  const isPnpmExec =
    typeof npmExecPath === 'string' &&
    path.basename(npmExecPath).toLowerCase().includes('pnpm');

  const command = isPnpmExec ? process.execPath : '/usr/bin/env';
  const args = isPnpmExec ? [npmExecPath, ...auditArgs] : ['pnpm', ...auditArgs];

  const result = spawnSync(command, args, {
    encoding: 'utf8',
    maxBuffer: 10 * 1024 * 1024,
  });

  if (result.error) {
    throw new Error(`Failed to execute pnpm audit: ${result.error.message}`);
  }

  const stdout = result.stdout?.trim() ?? '';
  if (stdout === '') {
    const stderr = result.stderr?.trim() ?? 'empty output';
    throw new Error(`pnpm audit returned no JSON output: ${stderr}`);
  }

  let parsed;
  try {
    parsed = JSON.parse(stdout);
  } catch (error) {
    throw new Error(
      `Failed to parse pnpm audit JSON output: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  if (parsed?.error) {
    throw new Error(
      `pnpm audit reported an error: ${JSON.stringify(parsed.error)}`,
    );
  }

  return parsed;
};

const saveBaseline = async (advisories) => {
  await mkdir('quality', { recursive: true });
  await writeFile(
    'quality/audit-ratchet-baseline.json',
    `${JSON.stringify({ version: BASELINE_VERSION, advisories }, null, 2)}\n`,
    'utf8',
  );
  console.log(
    `Updated ${BASELINE_REL_PATH} with ${advisories.length} high/critical advisory entries.`,
  );
};

const loadBaseline = async () => {
  let baseline;
  try {
    baseline = JSON.parse(
      await readFile('quality/audit-ratchet-baseline.json', 'utf8'),
    );
  } catch (error) {
    console.error(
      `Cannot read ${BASELINE_REL_PATH}. Run pnpm audit:ratchet:update first.`,
    );
    console.error(error);
    process.exitCode = 1;
    return null;
  }

  if (
    baseline.version !== BASELINE_VERSION ||
    !Array.isArray(baseline.advisories)
  ) {
    console.error(
      `Unsupported audit ratchet baseline format in ${BASELINE_REL_PATH}.`,
    );
    process.exitCode = 1;
    return null;
  }

  return baseline;
};

const runCli = async () => {
  const writeBaseline = process.argv.includes('--write');
  const report = runPnpmAudit();
  const advisories = extractHighCriticalAdvisories(report);

  if (writeBaseline) {
    await saveBaseline(advisories);
    return;
  }

  const baseline = await loadBaseline();
  if (baseline === null) return;

  const { newAdvisories, resolvedAdvisories } = compareAuditInventory(
    advisories,
    baseline.advisories,
  );

  if (newAdvisories.length > 0) {
    console.error(
      'Audit ratchet failed; new high or critical production advisories found:',
    );
    for (const entry of newAdvisories) {
      console.error(
        `- [${entry.severity}] ${entry.id} (${entry.moduleName}): ${entry.title}`,
      );
    }
    process.exitCode = 1;
    return;
  }

  if (resolvedAdvisories.length > 0) {
    console.log(
      `Audit debt decreased by ${resolvedAdvisories.length} advisories. Run pnpm audit:ratchet:update to lock in the lower baseline.`,
    );
  }

  console.log(
    `Audit ratchet passed (${advisories.length} baseline high/critical advisories, 0 new).`,
  );
};

const currentFile = fileURLToPath(import.meta.url);
const invokedFile = process.argv[1] ? path.resolve(process.argv[1]) : '';
if (invokedFile === currentFile) {
  await runCli();
}
