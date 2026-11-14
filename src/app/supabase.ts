// Supabase クライアントのシングルトン（cookmaker と同じ）。
// このモジュールは api.ts からのみ import する
// （domtest はフェイク Api を注入するため、ここに依存しない）。
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

let client: SupabaseClient | null = null;

export function getSupabase(): SupabaseClient {
  if (client) return client;
  const env = (import.meta as unknown as { env?: Record<string, string | undefined> }).env;
  const url = env?.PUBLIC_SUPABASE_URL;
  const key = env?.PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !key) {
    throw new Error(
      "PUBLIC_SUPABASE_URL / PUBLIC_SUPABASE_ANON_KEY が未設定です。.env を用意してください（.env.example 参照）",
    );
  }
  // ログイン機能は持たない（Supabase Auth は使わない）。端末に認証トークンを書かせない
  client = createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
  return client;
}
