import { createClient } from "@supabase/supabase-js";
import { describe, expect, it, vi } from "vitest";
import { SearchableDataService } from "@/lib/searchableDataService";

vi.unmock("@supabase/supabase-js");

describe("searchable data service", () => {
  it.each([
    ["investigation_logs", "searchInvestigations", ["title", "description", "findings"]],
    ["compliance_reports", "searchComplianceReports", ["title", "description"]],
  ] as const)("searches each %s text field", async (table, method, columns) => {
    const fetchMock = vi.fn().mockResolvedValue(new Response("[]", {
      headers: { "content-type": "application/json", "content-range": "*/0" },
    }));
    const client = createClient("https://example.test", "key", {
      global: { fetch: fetchMock },
    });
    const service = new SearchableDataService(client);
    await service[method]({ textSearch: "service warning" });
    const url = new URL(String(fetchMock.mock.calls[0][0]));
    expect(url.pathname).toBe(`/rest/v1/${table}`);
    expect(url.searchParams.get("or")).toBe(
      `(${columns.map((column) => `${column}.fts."'service':* & 'warning':*"`).join(",")})`,
    );
  });

  it.each(["searchInvestigations", "searchComplianceReports"] as const)(
    "quotes tsquery and PostgREST syntax in %s", async (method) => {
      const fetchMock = vi.fn().mockResolvedValue(new Response("[]", {
        headers: { "content-type": "application/json", "content-range": "*/0" },
      }));
      const service = new SearchableDataService(createClient("https://example.test", "key", { global: { fetch: fetchMock } }));
      await service[method]({ textSearch: `foo'|bar baz\\qux",x` });
      const url = new URL(String(fetchMock.mock.calls[0][0]));
      expect(url.searchParams.get("or")).toContain(`.fts."'foo''|bar':* & 'baz\\\\\\\\qux\\",x':*"`);
    },
  );
});
