import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const state = vi.hoisted(() => ({ enabled: true }));
vi.mock("@/lib/demoAccounts", () => ({
  get DEMO_DATA_ACCESS_AVAILABLE() { return state.enabled; },
}));

import { GET, POST } from "@/app/api/supabase-rest/[...path]/route";

const token = "a".repeat(43);

beforeEach(() => { state.enabled = true; });
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("demo database proxy", () => {
  it("blocks demo data access while isolation is not verified", async () => {
    state.enabled = false;
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const response = await GET(new NextRequest("http://localhost/api/supabase-rest/endpoints", {
      headers: { cookie: `komra_demo_session=${token}` },
    }));
    expect(response.status).toBe(503);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("uses only the server-side cookie and anonymous database key for demo requests", async () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://db.example.test");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "public-key");
    const fetchMock = vi.fn().mockResolvedValue(
      new Response("[]", { headers: { "content-type": "application/json", "content-range": "0-0/1" } }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const response = await GET(new NextRequest(
      "http://localhost/api/supabase-rest/endpoints?select=id",
      { headers: {
        cookie: `komra_demo_session=${token}`,
        authorization: "Bearer attacker-supplied",
        "x-komra-demo-session": "attacker-supplied",
        "accept-profile": "private",
      } },
    ));

    expect(response.status).toBe(200);
    expect(response.headers.get("content-range")).toBe("0-0/1");
    const [url, options] = fetchMock.mock.calls[0];
    expect(String(url)).toBe("https://db.example.test/rest/v1/endpoints?select=id");
    expect(options.headers.get("authorization")).toBe("Bearer public-key");
    expect(options.headers.get("apikey")).toBe("public-key");
    expect(options.headers.get("x-komra-demo-session")).toBe(token);
    expect(options.headers.has("accept-profile")).toBe(false);
  });

  it("rejects requests without a valid demo cookie or with an invalid resource", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const withoutCookie = await GET(new NextRequest("http://localhost/api/supabase-rest/endpoints"));
    const invalidResource = await POST(new NextRequest(
      "http://localhost/api/supabase-rest/rpc/../../auth",
      { method: "POST", headers: { cookie: `komra_demo_session=${token}` } },
    ));
    expect(withoutCookie.status).toBe(401);
    expect(invalidResource.status).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("stops consuming an oversized streamed body without forwarding it", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const cancelled = vi.fn();
    let reads = 0;
    const stream = new ReadableStream({
      pull(controller) {
        reads++;
        controller.enqueue(new Uint8Array(5_000_001));
      },
      cancel: cancelled,
    }, { highWaterMark: 0 });
    const request = new NextRequest("http://localhost/api/supabase-rest/endpoints", {
      method: "POST",
      headers: { cookie: `komra_demo_session=${token}` },
      body: stream,
      duplex: "half",
    } as ConstructorParameters<typeof NextRequest>[1] & { duplex: "half" });

    const response = await POST(request);
    expect(response.status).toBe(413);
    expect(reads).toBe(2);
    expect(cancelled).toHaveBeenCalledOnce();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
