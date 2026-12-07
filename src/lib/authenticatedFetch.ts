import { supabase } from "@/lib/supabase";

export class AuthenticationRequiredError extends Error {}

export function isAuthenticationRequiredError(error: unknown): boolean {
  return error instanceof AuthenticationRequiredError ||
    (typeof error === "object" && error !== null &&
      (("name" in error && error.name === "AuthSessionMissingError") ||
       ("status" in error && (error.status === 401 || error.status === 403))));
}

export async function authenticatedFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const headers = new Headers(init?.headers);
  if (!window.localStorage.getItem("demo_user")) {
    const { data: { session }, error } = await supabase.auth.getSession();
    if (error) throw error;
    if (!session?.access_token) throw new AuthenticationRequiredError("Your session has expired. Sign in again.");
    headers.set("Authorization", `Bearer ${session.access_token}`);
  }
  return fetch(input, { ...init, headers, credentials: "same-origin" });
}
