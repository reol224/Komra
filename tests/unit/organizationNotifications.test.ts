import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  principal: vi.fn(),
  from: vi.fn(),
  send: vi.fn(),
}));

vi.mock("@/lib/serverOrganization", () => ({
  resolveOrganizationPrincipal: mocks.principal,
  supabaseAdmin: { from: mocks.from },
}));
vi.mock("web-push", () => ({
  default: { setVapidDetails: vi.fn(), sendNotification: mocks.send },
}));

import { POST } from "@/app/api/notifications/route";

function request(body: object) {
  return new NextRequest("http://localhost/api/notifications", {
    method: "POST",
    body: JSON.stringify(body),
    headers: { "content-type": "application/json" },
  });
}

describe("organization notification authorization", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("NEXT_PUBLIC_VAPID_PUBLIC_KEY", "public-key");
    vi.stubEnv("VAPID_PRIVATE_KEY", "private-key");
  });
  afterEach(() => vi.unstubAllEnvs());

  it("rejects unauthenticated notification requests", async () => {
    mocks.principal.mockResolvedValue(null);
    const response = await POST(request({ action: "send", notification: {} }));
    expect(response.status).toBe(401);
    expect(mocks.from).not.toHaveBeenCalled();
  });

  it("restricts notification sends to administrators", async () => {
    mocks.principal.mockResolvedValue({ userId: "user", organizationId: "org-a", role: "viewer" });
    const response = await POST(request({ action: "send", notification: {} }));
    expect(response.status).toBe(403);
    expect(mocks.from).not.toHaveBeenCalled();
  });

  it("queries active subscribers only in the administrator's organization", async () => {
    mocks.principal.mockResolvedValue({ userId: "user", organizationId: "org-a", role: "admin" });
    const query = {
      select: vi.fn().mockReturnThis(),
      eq: vi.fn().mockReturnThis(),
      then: (resolve: (value: object) => void) => resolve({ data: [], error: null }),
    };
    mocks.from.mockReturnValue(query);
    const response = await POST(request({ action: "send", notification: { title: "Test" } }));
    expect(response.status).toBe(200);
    expect(query.eq).toHaveBeenCalledWith("organization_id", "org-a");
    expect(query.eq).toHaveBeenCalledWith("is_active", true);
    expect(mocks.send).not.toHaveBeenCalled();
  });
});
