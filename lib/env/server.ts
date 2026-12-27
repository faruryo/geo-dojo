import 'server-only';

export interface ServerEnv {
  DATABASE_URL: string;
  NEXT_PUBLIC_SUPABASE_URL: string;
  NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: string;
}

export function parseServerEnv(
  env: Readonly<Record<string, string | undefined>>,
): ServerEnv {
  const databaseUrl = env.DATABASE_URL?.trim();
  const supabaseUrl = env.NEXT_PUBLIC_SUPABASE_URL?.trim();
  const supabasePublishableKey = env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY?.trim();

  if (!databaseUrl || !supabaseUrl || !supabasePublishableKey) {
    const missing: string[] = [];
    if (!databaseUrl) missing.push('DATABASE_URL');
    if (!supabaseUrl) missing.push('NEXT_PUBLIC_SUPABASE_URL');
    if (!supabasePublishableKey) missing.push('NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY');

    throw new Error(
      `Missing required server environment variable(s): ${missing.join(', ')}. Check .env.local against .env.example.`,
    );
  }

  return {
    DATABASE_URL: databaseUrl,
    NEXT_PUBLIC_SUPABASE_URL: supabaseUrl,
    NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: supabasePublishableKey,
  };
}

export function getServerEnv(): ServerEnv {
  return parseServerEnv(process.env);
}

export function validateServerEnv(): void {
  getServerEnv();
}
