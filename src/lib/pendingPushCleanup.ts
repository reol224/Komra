const key = "komra:pending-push-cleanup";

type PendingCleanup = { owner: string; endpoint: string };

export function readPendingPushCleanup(): PendingCleanup[] {
  const raw = localStorage.getItem(key);
  if (!raw) return [];
  const parsed: unknown = JSON.parse(raw);
  if (!Array.isArray(parsed) || !parsed.every((item) =>
    item && typeof item.owner === "string" && typeof item.endpoint === "string")) {
    throw new Error("Invalid pending notification cleanup data.");
  }
  return parsed;
}

export function savePendingPushCleanup(owner: string, endpoint: string) {
  const pending = readPendingPushCleanup();
  if (!pending.some((item) => item.owner === owner && item.endpoint === endpoint)) {
    localStorage.setItem(key, JSON.stringify([...pending, { owner, endpoint }]));
  }
  window.dispatchEvent(new Event("komra:push-cleanup-changed"));
}

export function removePendingPushCleanup(owner: string, endpoint: string) {
  const pending = readPendingPushCleanup().filter((item) => item.owner !== owner || item.endpoint !== endpoint);
  if (pending.length) localStorage.setItem(key, JSON.stringify(pending));
  else localStorage.removeItem(key);
  window.dispatchEvent(new Event("komra:push-cleanup-changed"));
}

export function currentPushOwner(): string | null {
  const demo = localStorage.getItem("demo_user");
  const raw = demo ?? localStorage.getItem("user");
  if (!raw) return null;
  const user: unknown = JSON.parse(raw);
  if (!user || typeof user !== "object" || !("id" in user) || typeof user.id !== "string") {
    throw new Error("Invalid notification account.");
  }
  return `${demo ? "demo" : "supabase"}:${user.id}`;
}
