import { afterEach, describe, expect, it, vi } from "vitest";

const KomraAgent = require("../../scripts/komra-agent.js");

describe("agent host log controls", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("treats journal emergency priority as critical", () => {
    const agent = new KomraAgent({ apiKey: "test" });
    expect(agent.normalizeLogSeverity("0")).toBe("critical");
    expect(agent.normalizeLogSeverity("3")).toBe("high");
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
