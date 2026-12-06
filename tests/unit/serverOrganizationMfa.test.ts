import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({ getUser: vi.fn(), from: vi.fn(), rpc: vi.fn() }));
vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({ auth: { getUser: mocks.getUser }, from: mocks.from, rpc: mocks.rpc }),
}));

import { resolveOrganizationPrincipal } from "@/lib/serverOrganization";

describe("organization service MFA authorization", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getUser.mockResolvedValue({
      data: { user: { id: "auth-user", email: "owner@example.test", email_confirmed_at: "2026-01-01" } },
      error: null,
    });
    mocks.from.mockImplementation((table: string) => {
      const rows: Record<string, object> = {
        organization_memberships: { user_id: "profile", organization_id: "organization" },
        organizations: { is_demo: false },
        users: { role: "admin", organization_id: "organization" },
      };
      return {
        select() { return this; },
        eq() { return this; },
        maybeSingle: async () => ({ data: rows[table], error: null }),
      };
    });
  });

  it("denies service-role access when the database rejects the session assurance", async () => {
    mocks.rpc.mockResolvedValue({ data: null, error: null });
    const request = new NextRequest("http://localhost/api/notifications", { headers: { authorization: "Bearer token" } });
    expect(await resolveOrganizationPrincipal(request)).toBeNull();
    expect(mocks.rpc).toHaveBeenCalledWith("current_application_user_id");
  });

  it("accepts only the same user authorized by the database", async () => {
    mocks.rpc.mockResolvedValueOnce({ data: "other-profile", error: null })
      .mockResolvedValueOnce({ data: "profile", error: null });
    const request = new NextRequest("http://localhost/api/notifications", { headers: { authorization: "Bearer token" } });
    expect(await resolveOrganizationPrincipal(request)).toBeNull();
    expect(await resolveOrganizationPrincipal(request)).toMatchObject({ userId: "profile", role: "admin" });
  });

  it("surfaces assurance lookup failures rather than granting access", async () => {
    mocks.rpc.mockResolvedValue({ data: null, error: new Error("Database unavailable") });
    const request = new NextRequest("http://localhost/api/notifications", { headers: { authorization: "Bearer token" } });
    await expect(resolveOrganizationPrincipal(request)).rejects.toThrow("Database unavailable");
  });
});
