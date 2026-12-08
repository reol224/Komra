import type { SupabaseClient } from "@supabase/supabase-js";

export async function recordFailedSignIn(client: SupabaseClient, email: string): Promise<void> {
  const { error } = await client.rpc("record_failed_signin", { p_email: email });
  if (error) throw new Error(`Unable to record failed sign-in: ${error.message}`);
}
