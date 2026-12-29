import { vi } from 'vitest';

export const TEST_USER_ID = 'user-123';

vi.mock('server-only', () => ({}));

vi.mock('@/lib/auth/current-user', () => ({
  requireUserId: () => Promise.resolve(TEST_USER_ID),
}));

vi.mock('@/lib/quiz/rate-limit', () => ({
  checkRateLimit: () => true,
}));
