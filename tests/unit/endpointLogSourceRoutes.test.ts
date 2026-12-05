import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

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
    data: { user: { email: "admin@example.com" } },
    error: null,
  });
  db.rpc.mockReset().mockResolvedValue({ error: null });
  db.from.mockReset().mockImplementation((table: string) => {
    const data =
      table === "users"
        ? { id: "admin", role: "admin" }
        : table === "endpoints"
          ? { id: endpointId, hostname: "host", os_type: "Linux", metadata: {} }
          : table === "endpoint_log_source_settings"
            ? [{ source: "linux-journal" }]
            : null;
    const result = { data, error: null };
    const builder = {
      select: vi.fn(),
      eq: vi.fn(),
      maybeSingle: vi.fn().mockResolvedValue(result),
      upsert: vi.fn(),
      single: vi.fn().mockResolvedValue(result),
      then: (resolve: (value: typeof result) => void) =>
        Promise.resolve(result).then(resolve),
    };
    builder.select.mockReturnValue(builder);
    builder.eq.mockReturnValue(builder);
    builder.upsert.mockReturnValue(builder);
    return builder;
  });
});

describe("endpoint log source APIs", () => {
  it("reports the missing source-control migration instead of a generic error", async () => {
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

  it("allows only an administrator to enable a source supported by the endpoint OS", async () => {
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
    expect(db.rpc).not.toHaveBeenCalled();
    expect((await updateSource(request("linux-journal"))).status).toBe(200);
    expect(db.rpc).toHaveBeenCalledWith("set_endpoint_log_source", {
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
});
