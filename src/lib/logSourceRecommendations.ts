import catalog from "./logSourceCatalog.json";

export type LogSourceFamily = keyof typeof catalog;

export function getLogSourceRecommendations(osType: string | null | undefined, platform?: unknown) {
  const platformFamily: LogSourceFamily | null =
    platform === "win32" ? "windows" : platform === "darwin" ? "macos" : platform === "linux" ? "linux" : null;
  const normalized = (osType || "").toLowerCase();
  const family: LogSourceFamily | null = platformFamily ?? (/windows|win32/.test(normalized)
    ? "windows"
    : /macos|mac os|darwin|os x/.test(normalized)
      ? "macos"
      : /linux|ubuntu|debian|fedora|centos|red hat|rhel|suse|alpine/.test(
            normalized,
          )
        ? "linux"
        : null);

  return family ? { family, ...catalog[family] } : null;
}
