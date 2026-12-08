import { createHash } from "node:crypto";
import catalog from "./logSourceCatalog.json";

const AGENT_LOG_SOURCES = new Set(
  Object.values(catalog)
    .flatMap((family) => family.sources)
    .filter((source) => source.collectedByAgent)
    .map((source) => source.id),
);
const MAX_EVENTS_PER_SOURCE = 500;
const MAX_AGENT_EVENTS = MAX_EVENTS_PER_SOURCE * AGENT_LOG_SOURCES.size;
const VALID_SEVERITIES = new Set(["critical", "high", "medium", "low"]);
const VALID_LOG_STATUSES = new Set([
  "collected",
  "unavailable",
  "permission_required",
]);

export interface AgentLogEvent {
  source: string;
  occurred_at: string;
  severity: string;
  message: string;
  metadata: Record<string, string | number | boolean>;
}

export interface AgentLogCollection {
  collected_at: string;
  policy_version?: number;
  sources: Record<string, { status: string; event_count: number }>;
  events: AgentLogEvent[];
}

export type StoredAgentLogEvent = AgentLogEvent & { fingerprint: string };

export interface ParsedAgentLogCollection {
  collection: Omit<AgentLogCollection, "events"> | null;
  events: StoredAgentLogEvent[];
}

export function parseAgentLogCollection(
  value: unknown,
): ParsedAgentLogCollection | null {
  if (value === undefined) return { collection: null, events: [] };
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;

  const candidate = value as Record<string, unknown>;
  const collectedAt =
    typeof candidate.collected_at === "string"
      ? Date.parse(candidate.collected_at)
      : Number.NaN;
  if (
    !Number.isFinite(collectedAt) ||
    (candidate.policy_version !== undefined && candidate.policy_version !== 1) ||
    !candidate.sources ||
    typeof candidate.sources !== "object" ||
    Array.isArray(candidate.sources) ||
    !Array.isArray(candidate.events) ||
    candidate.events.length > MAX_AGENT_EVENTS
  )
    return null;

  const sources: AgentLogCollection["sources"] = {};
  for (const [source, rawStatus] of Object.entries(candidate.sources)) {
    if (
      !AGENT_LOG_SOURCES.has(source) ||
      !rawStatus ||
      typeof rawStatus !== "object" ||
      Array.isArray(rawStatus)
    )
      return null;
    const status = rawStatus as Record<string, unknown>;
    if (
      typeof status.status !== "string" ||
      !VALID_LOG_STATUSES.has(status.status) ||
      !Number.isInteger(status.event_count) ||
      Number(status.event_count) < 0 ||
      Number(status.event_count) > MAX_EVENTS_PER_SOURCE
    )
      return null;
    sources[source] = {
      status: status.status,
      event_count: Number(status.event_count),
    };
  }

  const sourceCounts = new Map<string, number>();
  const now = Date.now();
  const events: StoredAgentLogEvent[] = [];

  for (const rawEvent of candidate.events) {
    if (!rawEvent || typeof rawEvent !== "object" || Array.isArray(rawEvent))
      return null;
    const event = rawEvent as Record<string, unknown>;
    const occurredAt =
      typeof event.occurred_at === "string"
        ? Date.parse(event.occurred_at)
        : Number.NaN;
    if (
      typeof event.source !== "string" ||
      !AGENT_LOG_SOURCES.has(event.source) ||
      !Number.isFinite(occurredAt) ||
      occurredAt < now - 7 * 24 * 60 * 60 * 1000 ||
      occurredAt > now + 5 * 60 * 1000 ||
      typeof event.severity !== "string" ||
      !VALID_SEVERITIES.has(event.severity) ||
      typeof event.message !== "string" ||
      !event.message.trim() ||
      event.message.length > 4000 ||
      (event.metadata !== undefined &&
        (!event.metadata ||
          typeof event.metadata !== "object" ||
          Array.isArray(event.metadata) ||
          Object.keys(event.metadata).length > 12))
    )
      return null;

    const metadata: AgentLogEvent["metadata"] = {};
    let recordId: string | number | boolean | undefined;
    for (const [key, item] of Object.entries(
      (event.metadata || {}) as Record<string, unknown>,
    )) {
      if (!/^[a-z][a-z0-9_]{0,39}$/i.test(key)) return null;
      if (key === "record_id" && (typeof item === "string" || typeof item === "boolean" ||
        (typeof item === "number" && Number.isFinite(item)))) recordId = item;
      if (typeof item === "string") metadata[key] = item.slice(0, 256);
      else if (typeof item === "number" && Number.isFinite(item))
        metadata[key] = item;
      else if (typeof item === "boolean") metadata[key] = item;
      else return null;
    }

    const sourceCount = (sourceCounts.get(event.source) ?? 0) + 1;
    if (sourceCount > MAX_EVENTS_PER_SOURCE) return null;
    sourceCounts.set(event.source, sourceCount);
    const timestamp = new Date(occurredAt).toISOString();
    const message = event.message.trim();
    const preciseTime = metadata.record_time ?? (
      typeof event.occurred_at === "string" && /\.\d{4,}/.test(event.occurred_at)
        ? event.occurred_at
        : undefined
    );
    const identity = recordId !== undefined
      ? [event.source, recordId, preciseTime ?? timestamp]
      : preciseTime !== undefined
        ? [event.source, timestamp, preciseTime, metadata.event_id ?? "", message]
        : [event.source, timestamp, metadata.event_id ?? "", message];
    const fingerprint = createHash("sha256")
      .update(JSON.stringify(identity))
      .digest("hex");
    events.push({
      source: event.source,
      occurred_at: timestamp,
      severity: event.severity,
      message,
      metadata,
      fingerprint,
    });
  }

  let hasCountMismatch = false;
  sourceCounts.forEach((sourceCount, source) => {
    if (
      sources[source]?.status !== "collected" ||
      sources[source].event_count !== sourceCount
    ) {
      hasCountMismatch = true;
    }
  });
  if (hasCountMismatch) return null;
  for (const [source, status] of Object.entries(sources)) {
    if ((sourceCounts.get(source) ?? 0) !== status.event_count) return null;
  }

  return {
    collection: {
      collected_at: new Date(collectedAt).toISOString(),
      ...(candidate.policy_version === 1 ? { policy_version: 1 } : {}),
      sources,
    },
    events,
  };
}
