import catalog from "./logSourceCatalog.json";

export type LogSourceFamily = keyof typeof catalog;

export function getLogSourceRecommendations(osType: string | null | undefined) {
  const normalized = (osType || "").toLowerCase();
  const family: LogSourceFamily | null = /windows|win32/.test(normalized)
    ? "windows"
    : /macos|mac os|darwin|os x/.test(normalized)
      ? "macos"
      : /linux|ubuntu|debian|fedora|centos|red hat|rhel|suse|alpine/.test(
            normalized,
          )
        ? "linux"
        : null;

  return family ? { family, ...catalog[family] } : null;
}
