import { config } from 'dotenv';
import type { Config } from 'drizzle-kit';

config({ path: '.env.local', quiet: true });

const databaseUrl = process.env.DATABASE_URL?.trim();
if (!databaseUrl) {
  throw new Error(
    'Missing required environment variable: DATABASE_URL. Set it in .env.local or your shell environment before running drizzle-kit.',
  );
}

export default {
  schema: './lib/db/schema.ts',
  out: './supabase/migrations',
  dialect: 'postgresql',
  dbCredentials: {
    url: databaseUrl,
  },
} satisfies Config;
