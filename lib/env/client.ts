export interface ClientEnv {
  NEXT_PUBLIC_SUPABASE_URL: string;
  NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: string;
}

export interface ClientEnvInput {
  NEXT_PUBLIC_SUPABASE_URL: string | undefined;
  NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: string | undefined;
}

function requireClientEnvValue(name: keyof ClientEnv, value: string | undefined): string {
  const trimmed = value?.trim();
  if (!trimmed) {
    throw new Error(
      `Missing required environment variable: ${name}. Check .env.local against .env.example.`,
    );
  }
  return trimmed;
}

export function parseClientEnv(input: ClientEnvInput): ClientEnv {
  return {
    NEXT_PUBLIC_SUPABASE_URL: requireClientEnvValue(
      'NEXT_PUBLIC_SUPABASE_URL',
      input.NEXT_PUBLIC_SUPABASE_URL,
    ),
    NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: requireClientEnvValue(
      'NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY',
      input.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
    ),
  };
}

export function getClientEnv(): ClientEnv {
  // Use static property access so Next.js inlines NEXT_PUBLIC_* into browser bundles.
  return parseClientEnv({
    NEXT_PUBLIC_SUPABASE_URL: process.env.NEXT_PUBLIC_SUPABASE_URL,
    NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
  });
}
