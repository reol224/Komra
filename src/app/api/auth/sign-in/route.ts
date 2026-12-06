import { createClient } from "@supabase/supabase-js";
import { NextRequest, NextResponse } from "next/server";
import { recordFailedSignIn } from "@/lib/failedSignInAudit";
import { supabaseAdmin } from "@/lib/serverOrganization";

const headers = { "Cache-Control": "no-store" };

export async function POST(request: NextRequest) {
  const maxBytes = 8192;
  const declaredLength = Number(request.headers.get("content-length"));
  if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
    return NextResponse.json({ error: "Sign-in request is too large." }, { status: 413, headers });
  }
  if (!request.body) {
    return NextResponse.json({ error: "Invalid sign-in request." }, { status: 400, headers });
  }
  const reader = request.body.getReader();
  const decoder = new TextDecoder();
  let raw = "";
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) {
        await reader.cancel();
        return NextResponse.json({ error: "Sign-in request is too large." }, { status: 413, headers });
      }
      raw += decoder.decode(value, { stream: true });
    }
    raw += decoder.decode();
  } finally {
    reader.releaseLock();
  }
  let credentials: unknown;
  try {
    credentials = JSON.parse(raw);
  } catch {
    return NextResponse.json({ error: "Invalid sign-in request." }, { status: 400, headers });
  }
  if (
    !credentials || typeof credentials !== "object" || Array.isArray(credentials) ||
    !("email" in credentials) || typeof credentials.email !== "string" ||
    credentials.email.trim().length < 1 || credentials.email.length > 320 ||
    !("password" in credentials) || typeof credentials.password !== "string" ||
    credentials.password.length > 1024
  ) {
    return NextResponse.json({ error: "Invalid sign-in request." }, { status: 400, headers });
  }

  const client = createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    { auth: { autoRefreshToken: false, persistSession: false } },
  );
  let authResult;
  try {
    authResult = await client.auth.signInWithPassword({
      email: credentials.email,
      password: credentials.password,
    });
  } catch (error) {
    console.error("Authentication service failed:", error);
    return NextResponse.json({ error: "Unable to sign in right now." }, { status: 503, headers });
  }
  const { data, error } = authResult;
  if (error) {
    if (error.status !== 400 && error.status !== 401) {
      console.error("Authentication service failed:", error);
      return NextResponse.json({ error: "Unable to sign in right now." }, { status: 503, headers });
    }
    try {
      await recordFailedSignIn(supabaseAdmin, credentials.email);
    } catch (auditError) {
      console.error("Unable to record failed sign-in:", auditError);
      return NextResponse.json({ error: "Unable to sign in right now." }, { status: 503, headers });
    }
    return NextResponse.json({ error: "Invalid login credentials." }, { status: 401, headers });
  }
  if (!data.user || !data.session) {
    console.error("Authentication service returned no session.");
    return NextResponse.json({ error: "Unable to sign in right now." }, { status: 503, headers });
  }
  return NextResponse.json({
    access_token: data.session.access_token,
    refresh_token: data.session.refresh_token,
  }, { headers });
}
