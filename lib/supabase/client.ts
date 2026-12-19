import { createBrowserClient } from '@supabase/ssr';
import type { SupabaseClient } from '@supabase/supabase-js';
import { getClientEnv } from '@/lib/env/client';

// ブラウザ用クライアント（lazy シングルトン）
let _client: SupabaseClient | null = null;

export const supabase = new Proxy({} as SupabaseClient, {
  get(_, prop) {
    if (!_client) {
      const env = getClientEnv();
      _client = createBrowserClient(
        env.NEXT_PUBLIC_SUPABASE_URL,
        env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
      );
    }
    return Reflect.get(_client, prop, _client);
  },
});
