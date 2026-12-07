import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { createHash } from "node:crypto";

const db = vi.hoisted(() => ({
  rpc: vi.fn(),
  from: vi.fn(),
  getUser: vi.fn(),
}));
vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({
    from: db.from,
    rpc: db.rpc,
    auth: { getUser: db.getUser },
  }),
}));
vi.mock("@/lib/vulnerabilityDetection", () => ({
  scanEndpointForKnownVulnerabilities: vi.fn().mockResolvedValue({
    matches: 0,
    scannedPackages: 0,
    unsupportedPackages: 0,
  }),
}));

import {
  GET as getEndpointLogs,
  POST as updateSource,
} from "@/app/api/admin/endpoint-logs/route";
import {
  GET as getAgentSources,
  POST as ingest,
} from "@/app/api/agent/ingest/route";

const endpointId = "00000000-0000-4000-8000-000000000101";
const bearer = {
  authorization: "Bearer token",
  "content-type": "application/json",
};

beforeEach(() => {
  vi.stubEnv("KOMRA_AGENT_API_KEY", "token");
  db.getUser.mockReset().mockResolvedValue({
    data: { user: { id: "owner", email: "owner@example.test", email_confirmed_at: "2026-01-01T00:00:00Z" } },
    error: null,
  });
  db.rpc.mockReset().mockImplementation(async (name: string) => ({
    data: name === "current_application_user_id" ? "owner" : null,
    error: null,
  }));
  db.from.mockReset().mockImplementation((table: string) => {
    const data =
      table === "legacy_data_organization"
        ? { organization_id: "owner-org" }
        : table === "organization_memberships"
          ? { user_id: "owner", organization_id: "owner-org" }
          : table === "organizations"
            ? { is_demo: false }
            : table === "users"
              ? { role: "admin", organization_id: "owner-org" }
        : table === "endpoints"
          ? { id: endpointId, hostname: "host", os_type: "Linux", metadata: {} }
          : table === "endpoint_log_source_settings"
            ? [{ source: "linux-journal" }]
            : null;
    const result = { data, error: null };
    const builder = {
      select: vi.fn(),
      eq: vi.fn(),
      is: vi.fn(),
      gt: vi.fn(),
      maybeSingle: vi.fn().mockResolvedValue(result),
      upsert: vi.fn(),
      single: vi.fn().mockResolvedValue(result),
      then: (resolve: (value: typeof result) => void) =>
        Promise.resolve(result).then(resolve),
    };
    builder.select.mockReturnValue(builder);
    builder.is.mockReturnValue(builder);
    builder.gt.mockReturnValue(builder);
    builder.eq.mockImplementation((key, value) => {
      if (table === "organization_memberships" && key === "auth_user_id" && value !== "owner") {
        builder.maybeSingle.mockResolvedValue({ data: null, error: null });
      }
      return builder;
    });
    builder.upsert.mockReturnValue(builder);
    return builder;
  });
});

describe("endpoint log source APIs", () => {
  it("blocks invalid demo sessions and users without membership access to host logs and settings", async () => {
    const cookieHeaders = { cookie: `komra_demo_session=${"a".repeat(43)}` };
    const demoGet = await getEndpointLogs(
      new NextRequest("http://localhost/api/admin/endpoint-logs", { headers: cookieHeaders }),
    );
    const demoPost = await updateSource(
      new NextRequest("http://localhost/api/admin/endpoint-logs", {
        method: "POST",
        headers: cookieHeaders,
      }),
    );
    expect(demoGet.status).toBe(403);
    expect(demoPost.status).toBe(403);
    expect(db.from.mock.calls.every(([table]) => table === "application_sessions")).toBe(true);

    db.from.mockClear();
    db.getUser.mockResolvedValue({
      data: { user: { id: "other", email: "other@example.test", email_confirmed_at: "2026-01-01T00:00:00Z" } },
      error: null,
    });
    const otherGet = await getEndpointLogs(
      new NextRequest("http://localhost/api/admin/endpoint-logs", { headers: bearer }),
    );
    const otherPost = await updateSource(
      new NextRequest("http://localhost/api/admin/endpoint-logs", {
        method: "POST",
        headers: bearer,
      }),
    );
    expect(otherGet.status).toBe(403);
    expect(otherPost.status).toBe(403);
    expect(db.from.mock.calls.every(([table]) => table === "organization_memberships")).toBe(true);
    expect(db.rpc).not.toHaveBeenCalled();
  });

  it("denies an unverified owner before querying host data", async () => {
    db.getUser.mockResolvedValue({
      data: { user: { id: "owner", email_confirmed_at: null } },
      error: null,
    });
    const response = await getEndpointLogs(
      new NextRequest("http://localhost/api/admin/endpoint-logs", { headers: bearer }),
    );
    expect(response.status).toBe(403);
    expect(db.from).not.toHaveBeenCalled();
  });

  it("allows an organization administrator to load their host logs", async () => {
    const originalFrom = db.from.getMockImplementation()!;
    db.from.mockImplementation((table: string) => {
      if (table === "endpoint_logs") {
        return {
          delete: () => ({ lt: async () => ({ error: null }) }),
          select: () => ({
            gte: () => ({
              order: () => ({
                limit: async () => ({ data: [], error: null }),
              }),
            }),
          }),
        };
      }
      if (table === "endpoints") {
        return {
          select: () => ({
            eq: () => ({
              order: () => ({
                range: async () => ({ data: [], error: null }),
              }),
            }),
          }),
        };
      }
      return originalFrom(table);
    });
    const response = await getEndpointLogs(
      new NextRequest("http://localhost/api/admin/endpoint-logs", { headers: bearer }),
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ endpoints: [], events: [] });
  });

  it("fails closed when membership cannot be loaded", async () => {
    db.from.mockImplementation(() => ({
      select: () => ({
        eq: () => ({
          maybeSingle: async () => ({ data: null, error: { message: "database unavailable" } }),
        }),
      }),
    }));
    const response = await getEndpointLogs(
      new NextRequest("http://localhost/api/admin/endpoint-logs", { headers: bearer }),
    );
    expect(response.status).toBe(500);
    expect(db.from).toHaveBeenCalledTimes(1);
    expect(db.from).toHaveBeenCalledWith("organization_memberships");
  });

  it("reports the missing source-control migration instead of a generic error", async () => {
    const originalFrom = db.from.getMockImplementation()!;
    db.from.mockImplementation((table: string) => {
      if (table === "endpoint_logs") {
        return {
          delete: () => ({ in: () => ({ lt: async () => ({ error: null }) }) }),
          select: () => ({
            in: () => ({
              gte: () => ({
                order: () => ({
                  limit: async () => ({ data: [], error: null }),
                }),
              }),
            }),
          }),
        };
      }
      if (table === "endpoints") {
        return {
          select: () => ({
            eq: () => ({
              order: () => ({
                range: async () => ({
                  data: [
                    {
                      id: endpointId,
                      hostname: "host",
                      os_type: "Linux",
                      metadata: {},
                    },
                  ],
                  error: null,
                }),
              }),
            }),
          }),
        };
      }
      if (table === "endpoint_log_source_settings") {
        return {
          select: () => ({
            in: () => ({
              eq: () => ({
                limit: async () => ({
                  data: null,
                  error: { code: "PGRST205" },
                }),
              }),
            }),
          }),
        };
      }
      return originalFrom(table);
    });
    const response = await getEndpointLogs(
      new NextRequest("http://localhost/api/admin/endpoint-logs", {
        headers: bearer,
      }),
    );
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({
      error: expect.stringContaining(
        "20261111120000_add_endpoint_log_source_controls.sql",
      ),
    });
  });

  it("allows an administrator to enable a source supported by their endpoint OS", async () => {
    const request = (source: string, headers = bearer) =>
      new NextRequest("http://localhost/api/admin/endpoint-logs", {
        method: "POST",
        headers,
        body: JSON.stringify({ endpointId, source, enabled: true }),
      });
    expect(
      (
        await updateSource(
          request("linux-journal", { ...bearer, authorization: "" }),
        )
      ).status,
    ).toBe(403);
    expect((await updateSource(request("windows-system"))).status).toBe(400);
    expect(db.rpc).not.toHaveBeenCalledWith("set_organization_endpoint_log_source", expect.anything());
    expect((await updateSource(request("linux-journal"))).status).toBe(200);
    expect(db.rpc).toHaveBeenCalledWith("set_organization_endpoint_log_source", {
      p_organization_id: "owner-org",
      p_endpoint_id: endpointId,
      p_source: "linux-journal",
      p_enabled: true,
    });
  });

  it("authenticates agents and returns their endpoint's enabled sources", async () => {
    const url = "http://localhost/api/agent/ingest?hostname=host";
    expect((await getAgentSources(new NextRequest(url))).status).toBe(401);
    const response = await getAgentSources(
      new NextRequest(url, { headers: bearer }),
    );
    expect(await response.json()).toEqual({
      enabledSources: ["linux-journal"],
    });
  });

  it("binds agent credentials and same-hostname ingestion to their organizations", async () => {
    const keys = new Map([
      [createHash("sha256").update("agent-a").digest("hex"), "org-a"],
      [createHash("sha256").update("agent-b").digest("hex"), "org-b"],
    ]);
    const writes: Array<{ organization_id: string; hostname: string; metadata: Record<string, unknown> }> = [];
    const reads: Array<{ organization: unknown; hostname: unknown }> = [];
    db.from.mockImplementation((table: string) => {
      if (table === "agent_credentials") {
        let hash: string;
        return {
          select: () => ({
            eq: (_column: string, value: string) => {
              hash = value;
              return {
                is: (column: string, value: null) => {
                  expect(column).toBe("revoked_at");
                  expect(value).toBeNull();
                  return { maybeSingle: async () => ({ data: keys.has(hash) ? { organization_id: keys.get(hash) } : null, error: null }) };
                },
              };
            },
          }),
        };
      }
      if (table === "endpoints") {
        const filters: Record<string, unknown> = {};
        const builder = {
          select: () => builder,
          eq: (column: string, value: unknown) => {
            filters[column] = value;
            return builder;
          },
          maybeSingle: async () => {
            reads.push({ organization: filters.organization_id, hostname: filters.hostname });
            return { data: { metadata: { tenant_marker: filters.organization_id } }, error: null };
          },
          upsert: (data: typeof writes[number], options: { onConflict: string }) => {
            expect(options.onConflict).toBe("organization_id,hostname");
            writes.push(data);
            return builder;
          },
          single: async () => ({ data: { id: filters.organization_id, hostname: "shared-host" }, error: null }),
        };
        return builder;
      }
      throw new Error(`Unexpected table: ${table}`);
    });
    const request = (key: string) => new NextRequest("http://localhost/api/agent/ingest", {
      method: "POST",
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
      body: JSON.stringify({
        endpoint: { hostname: "shared-host", os_type: "Linux", running_services: [] },
        packages: [],
        last_scan: new Date().toISOString(),
      }),
    });

    expect((await ingest(request("agent-a"))).status).toBe(200);
    expect((await ingest(request("agent-b"))).status).toBe(200);
    expect((await ingest(request("revoked-or-invalid"))).status).toBe(401);
    expect(reads).toEqual([
      { organization: "org-a", hostname: "shared-host" },
      { organization: "org-b", hostname: "shared-host" },
    ]);
    expect(writes).toEqual([
      expect.objectContaining({ organization_id: "org-a", hostname: "shared-host", metadata: expect.objectContaining({ tenant_marker: "org-a" }) }),
      expect.objectContaining({ organization_id: "org-b", hostname: "shared-host", metadata: expect.objectContaining({ tenant_marker: "org-b" }) }),
    ]);
  });

  it("uses the database's atomic policy enforcement for submitted events", async () => {
    const event = {
      source: "linux-journal",
      occurred_at: new Date().toISOString(),
      severity: "medium",
      message: "Warning",
      metadata: {},
    };
    const payload = {
      endpoint: { hostname: "host", os_type: "Linux", running_services: [] },
      packages: [],
      last_scan: new Date().toISOString(),
      log_collection: {
        collected_at: new Date().toISOString(),
        sources: { "linux-journal": { status: "collected", event_count: 1 } },
        events: [event],
      },
    };
    const request = () =>
      new NextRequest("http://localhost/api/agent/ingest", {
        method: "POST",
        headers: bearer,
        body: JSON.stringify(payload),
      });
    expect((await ingest(request())).status).toBe(200);
    expect(db.rpc).toHaveBeenCalledWith("store_enabled_endpoint_logs", {
      p_endpoint_id: endpointId,
      p_events: [
        expect.objectContaining({
          source: "linux-journal",
          message: "Warning",
        }),
      ],
    });
    expect(db.from).not.toHaveBeenCalledWith("endpoint_logs");
    db.rpc.mockResolvedValueOnce({
      error: { message: "Database unavailable" },
    });
    expect((await ingest(request())).status).toBe(500);
  });

  it("clears a stale platform while retaining one that matches the updated OS", async () => {
    let existing = { os_type: "Windows", metadata: { platform: "win32" } };
    const writes: Array<{ metadata: { platform: unknown } }> = [];
    const originalFrom = db.from.getMockImplementation()!;
    db.from.mockImplementation((table: string) => {
      if (table !== "endpoints") return originalFrom(table);
      const builder = {
        select: () => builder,
        eq: () => builder,
        maybeSingle: async () => ({ data: existing, error: null }),
        upsert: (data: { metadata: { platform: unknown } }) => { writes.push(data); return builder; },
        single: async () => ({ data: { id: endpointId, hostname: "host" }, error: null }),
      };
      return builder;
    });
    const request = () => new NextRequest("http://localhost/api/agent/ingest", {
      method: "POST",
      headers: bearer,
      body: JSON.stringify({ endpoint: { hostname: "host", os_type: "Ubuntu", running_services: [] }, packages: [], last_scan: new Date().toISOString() }),
    });
    expect((await ingest(request())).status).toBe(200);
    existing = { os_type: "Debian", metadata: { platform: "linux" } };
    expect((await ingest(request())).status).toBe(200);
    expect(writes.map((row) => row.metadata.platform)).toEqual([null, "linux"]);
  });
});
