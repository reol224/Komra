import { createClient } from "@supabase/supabase-js";

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL!;
const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!;

async function fetchWithDemoSession(
  input: RequestInfo | URL,
  init?: RequestInit,
): Promise<Response> {
  const request = new Request(input, init);
  const url = new URL(request.url);
  const supabaseOrigin = new URL(supabaseUrl).origin;
  if (
    typeof window !== "undefined" &&
    window.localStorage.getItem("demo_user") &&
    url.origin === supabaseOrigin &&
    url.pathname.startsWith("/rest/v1/")
  ) {
    const path = url.pathname.slice("/rest/v1/".length);
    const body =
      request.method === "GET" || request.method === "HEAD"
        ? undefined
        : await request.arrayBuffer();
    return fetch(`/api/supabase-rest/${path}${url.search}`, {
      method: request.method,
      headers: request.headers,
      body,
      signal: request.signal,
      credentials: "same-origin",
    });
  }
  return fetch(request);
}

export const supabase = createClient(supabaseUrl, supabaseAnonKey, {
  global: { fetch: fetchWithDemoSession },
});
