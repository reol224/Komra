import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({ signIn: vi.fn(), rpc: vi.fn() }));
vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({ auth: { signInWithPassword: mocks.signIn } }),
}));
vi.mock("@/lib/serverOrganization", () => ({ supabaseAdmin: { rpc: mocks.rpc } }));
import { POST } from "@/app/api/auth/sign-in/route";

function request() {
  return new NextRequest("http://localhost/api/auth/sign-in", {
    method: "POST",
    body: JSON.stringify({ email: "person@example.test", password: "example" }),
  });
}

describe("server sign-in", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.rpc.mockResolvedValue({ error: null });
  });

  it("returns tokens without caching after successful authentication", async () => {
    mocks.signIn.mockResolvedValue({
      data: { user: { id: "user" }, session: { access_token: "access", refresh_token: "refresh" } },
      error: null,
    });
    const response = await POST(request());
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({ access_token: "access", refresh_token: "refresh" });
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("records rejected credentials through the trusted server path", async () => {
    mocks.signIn.mockResolvedValue({ data: {}, error: { status: 400 } });
    const response = await POST(request());
    expect(response.status).toBe(401);
    expect(mocks.rpc).toHaveBeenCalledWith("record_failed_signin", { p_email: "person@example.test" });
  });

  it("reports audit storage failure rather than claiming the failure was recorded", async () => {
    mocks.signIn.mockResolvedValue({ data: {}, error: { status: 400 } });
    mocks.rpc.mockResolvedValue({ error: { message: "unavailable" } });
    vi.spyOn(console, "error").mockImplementation(() => {});
    const response = await POST(request());
    expect(response.status).toBe(503);
    vi.restoreAllMocks();
  });

  it("reports authentication service failures without recording a rejected password", async () => {
    mocks.signIn.mockRejectedValue(new Error("network unavailable"));
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect((await POST(request())).status).toBe(503);
    expect(mocks.rpc).not.toHaveBeenCalled();
    vi.restoreAllMocks();
  });

  it("rejects oversized sign-in bodies before authenticating", async () => {
    const response = await POST(new NextRequest("http://localhost/api/auth/sign-in", {
      method: "POST",
      body: "x".repeat(8193),
    }));
    expect(response.status).toBe(413);
    expect(mocks.signIn).not.toHaveBeenCalled();
  });
});
