import { vi } from 'vitest';

export type Condition =
  | { op: 'eq'; col: unknown; val: unknown }
  | { op: 'in'; col: unknown; vals: unknown[] }
  | { op: 'and'; parts: Condition[] };

export function partsOf(cond: Condition | undefined): Condition[] {
  return cond?.op === 'and' ? cond.parts : [];
}

export const mockRequireUserId = vi.fn<() => Promise<string>>();

vi.mock('server-only', () => ({}));

vi.mock('@/lib/auth/current-user', () => ({
  requireUserId: () => mockRequireUserId(),
}));

vi.mock('drizzle-orm', async (importOriginal) => ({
  ...(await importOriginal<typeof import('drizzle-orm')>()),
  eq: (col: unknown, val: unknown): Condition => ({ op: 'eq', col, val }),
  inArray: (col: unknown, vals: unknown[]): Condition => ({ op: 'in', col, vals }),
  and: (...parts: Condition[]): Condition => ({ op: 'and', parts }),
}));
