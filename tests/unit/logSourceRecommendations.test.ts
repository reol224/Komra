import { describe, expect, it } from "vitest";
import { getLogSourceRecommendations } from "@/lib/logSourceRecommendations";

describe("OS log source recommendations", () => {
  it.each([
    ["Windows 11", "windows", "windows-system"],
    ["Ubuntu 24.04", "linux", "linux-journal"],
    ["Darwin", "macos", "macos-unified"],
  ])("recommends host sources for %s", (osType, family, sourceId) => {
    const recommendations = getLogSourceRecommendations(osType);
    expect(recommendations?.family).toBe(family);
    expect(
      recommendations?.sources.some((source) => source.id === sourceId),
    ).toBe(true);
  });

  it("does not guess recommendations for an unknown operating system", () => {
    expect(getLogSourceRecommendations("Plan 9")).toBeNull();
  });

  it("uses the agent platform for distributions with unfamiliar display names", () => {
    expect(getLogSourceRecommendations("Pop!_OS", "linux")?.family).toBe("linux");
    expect(getLogSourceRecommendations("Windows", "linux")?.family).toBe("linux");
  });
});
