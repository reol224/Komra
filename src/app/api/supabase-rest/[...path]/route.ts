import { NextRequest, NextResponse } from "next/server";
import { DEMO_DATA_ACCESS_AVAILABLE } from "@/lib/demoAccounts";

const SESSION_COOKIE = "komra_demo_session";
const MAX_BODY_BYTES = 10_000_000;
const allowedHeaders = [
  "accept",
  "content-type",
  "prefer",
  "range",
  "range-unit",
  "if-none-match",
];

async function forward(request: NextRequest): Promise<Response> {
  const token = request.cookies.get(SESSION_COOKIE)?.value;
  if (!token || !/^[A-Za-z0-9_-]{43}$/.test(token)) {
    return NextResponse.json({ error: "A valid demo session is required." }, { status: 401 });
  }
  if (!DEMO_DATA_ACCESS_AVAILABLE) {
    return NextResponse.json({ error: "Demo data access is temporarily unavailable." }, { status: 503 });
  }

  const prefix = "/api/supabase-rest/";
  const path = request.nextUrl.pathname.slice(prefix.length);
  if (!/^(?:[a-z][a-z0-9_]*|rpc\/[a-z][a-z0-9_]*)$/.test(path)) {
    return NextResponse.json({ error: "Invalid database resource." }, { status: 400 });
  }

  const length = Number(request.headers.get("content-length"));
  if (Number.isFinite(length) && length > MAX_BODY_BYTES) {
    return NextResponse.json({ error: "Request is too large." }, { status: 413 });
  }
  let body: ArrayBuffer | undefined;
  if (request.method !== "GET" && request.method !== "HEAD" && request.body) {
    const reader = request.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > MAX_BODY_BYTES) {
          await reader.cancel();
          return NextResponse.json({ error: "Request is too large." }, { status: 413 });
        }
        chunks.push(value);
      }
    } finally {
      reader.releaseLock();
    }
    body = new ArrayBuffer(size);
    const bytes = new Uint8Array(body);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
  }

  const headers = new Headers();
  for (const name of allowedHeaders) {
    const value = request.headers.get(name);
    if (value) headers.set(name, value);
  }
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!;
  headers.set("apikey", anonKey);
  headers.set("authorization", `Bearer ${anonKey}`);
  headers.set("x-komra-demo-session", token);
  const target = new URL(`/rest/v1/${path}`, process.env.NEXT_PUBLIC_SUPABASE_URL!);
  target.search = request.nextUrl.search;

  let upstream: Response;
  try {
    upstream = await fetch(target, {
      method: request.method,
      headers,
      body,
      cache: "no-store",
      signal: request.signal,
    });
  } catch (error) {
    console.error("Unable to reach the database for the demo session:", error);
    return NextResponse.json({ error: "Database unavailable." }, { status: 502 });
  }

  const responseHeaders = new Headers({ "cache-control": "no-store" });
  for (const name of ["content-type", "content-range", "range-unit", "preference-applied"]) {
    const value = upstream.headers.get(name);
    if (value) responseHeaders.set(name, value);
  }
  return new Response(upstream.body, {
    status: upstream.status,
    headers: responseHeaders,
  });
}

export const GET = forward;
export const HEAD = forward;
export const POST = forward;
export const PATCH = forward;
export const DELETE = forward;
