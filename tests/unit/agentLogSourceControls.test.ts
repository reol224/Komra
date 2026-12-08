import { afterEach, describe, expect, it, vi } from "vitest";
import { Readable } from "node:stream";

const KomraAgent = require("../../scripts/komra-agent.js");

describe("agent host log controls", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("treats journal emergency priority as critical", () => {
    const agent = new KomraAgent({ apiKey: "test" });
    expect(agent.normalizeLogSeverity("0")).toBe("critical");
    expect(agent.normalizeLogSeverity("3")).toBe("high");
  });

  it("streams macOS rows and retains at most the newest 500 within the buffer", async () => {
    const agent = new KomraAgent({ apiKey: "test" });
    const rows = Array.from({ length: 700 }, (_, index) => JSON.stringify({ index, text: "é" }));
    const input = Buffer.from(rows.join("\n") + "\n");
    const result = await agent.readMacLogRows(Readable.from([input.subarray(0, 37), input.subarray(37)]));
    expect(result).toHaveLength(500);
    expect(result[0].index).toBe(200);
    expect(result[499].index).toBe(699);
  });

  it("bounds a single oversized macOS log row", async () => {
    const agent = new KomraAgent({ apiKey: "test" });
    await expect(agent.readMacLogRows(Readable.from([Buffer.alloc(8 * 1024 * 1024 + 1, 120)])))
      .rejects.toThrow("exceeds the collection buffer");
  });

  it("skips macOS completion records without evicting events", async () => {
    const agent = new KomraAgent({ apiKey: "test" });
    const rows = Array.from({ length: 500 }, (_, index) => JSON.stringify({ index }));
    rows.push(JSON.stringify({ eventType: "finished" }));
    const result = await agent.readMacLogRows(Readable.from([Buffer.from(rows.join("\n"))]));
    expect(result).toHaveLength(500);
    expect(result[0].index).toBe(0);
    expect(result[499].index).toBe(499);
  });

  it("collects only enabled sources for its OS", async () => {
    const agent = new KomraAgent({ apiKey: "test" });
    agent.platform = "win32";
    agent.getWindowsEventLogs = vi.fn().mockResolvedValue([]);

    await agent.collectOsLogs(new Set());
    expect(agent.getWindowsEventLogs).not.toHaveBeenCalled();

    const result = await agent.collectOsLogs(
      new Set(["windows-system", "linux-journal"]),
    );
    expect(agent.getWindowsEventLogs).toHaveBeenCalledExactlyOnceWith("System");
    expect(Object.keys(result.sources)).toEqual(["windows-system"]);
  });

  it("does not collect if source settings cannot be fetched or are invalid", async () => {
    const agent = new KomraAgent({
      apiKey: "test",
      apiEndpoint: "http://localhost/api/agent/ingest",
    });
    agent.getSystemInfo = vi.fn().mockResolvedValue({ hostname: "host" });
    agent.getInstalledPackages = vi.fn().mockResolvedValue([]);
    agent.collectOsLogs = vi.fn();
    agent.log = vi.fn();

    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({ ok: false, status: 500 }),
    );
    await expect(agent.collectSystemData()).rejects.toThrow(
      "Unable to load host log settings",
    );
    expect(agent.collectOsLogs).not.toHaveBeenCalled();

    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ enabledSources: ["unexpected"] }),
      }),
    );
    await expect(agent.collectSystemData()).rejects.toThrow(
      "Invalid host log settings",
    );
    expect(agent.collectOsLogs).not.toHaveBeenCalled();
  });
});
