import { describe, expect, it } from "vitest";
import { parseAgentLogCollection } from "@/lib/endpointLogIngestion";

function makePayload(overrides: Record<string, unknown> = {}) {
  const event = {
    source: "linux-journal",
    occurred_at: new Date().toISOString(),
    severity: "high",
    message: "A service reported an error",
    metadata: { event_id: "event-1", process: "sshd" },
  };
  return {
    collected_at: new Date().toISOString(),
    sources: {
      "linux-journal": { status: "collected", event_count: 1 },
    },
    events: [event],
    ...overrides,
  };
}

describe("agent OS log payload validation", () => {
  it("accepts supported, bounded events and creates stable fingerprints", () => {
    const payload = makePayload();
    const first = parseAgentLogCollection(payload);
    const second = parseAgentLogCollection(payload);

    expect(first?.events).toHaveLength(1);
    expect(first?.events[0].fingerprint).toMatch(/^[a-f0-9]{64}$/);
    expect(second?.events[0].fingerprint).toBe(first?.events[0].fingerprint);
  });

  it("rejects unknown sources and mismatched collection counts", () => {
    const unknownSource = makePayload({
      events: [{ ...makePayload().events[0], source: "windows-security" }],
    });
    const incorrectCount = makePayload({
      sources: { "linux-journal": { status: "collected", event_count: 2 } },
    });

    expect(parseAgentLogCollection(unknownSource)).toBeNull();
    expect(parseAgentLogCollection(incorrectCount)).toBeNull();
  });

  it("accepts older agents that do not send OS logs", () => {
    expect(parseAgentLogCollection(undefined)).toEqual({
      collection: null,
      events: [],
    });
  });

  it("bounds oversized optional metadata without losing events or changing counts", () => {
    const event = { ...makePayload().events[0], metadata: { process: "x".repeat(257) } };
    const parsed = parseAgentLogCollection(makePayload({ events: [event] }));
    expect(parsed?.events).toHaveLength(1);
    expect(parsed?.events[0].metadata.process).toBe("x".repeat(256));
    expect(parsed?.collection?.sources["linux-journal"].event_count).toBe(1);
  });

  it("distinguishes source records and sub-millisecond timestamps while deduplicating retries", () => {
    const time = new Date().toISOString().replace("Z", "123Z");
    const event = { ...makePayload().events[0], occurred_at: time, metadata: { record_id: "record-1" } };
    const first = parseAgentLogCollection(makePayload({ events: [event] }))!.events[0].fingerprint;
    expect(parseAgentLogCollection(makePayload({ events: [event] }))!.events[0].fingerprint).toBe(first);
    expect(parseAgentLogCollection(makePayload({ events: [{ ...event, metadata: { record_id: "record-2" } }] }))!.events[0].fingerprint).not.toBe(first);
    expect(parseAgentLogCollection(makePayload({ events: [{ ...event, occurred_at: time.replace("123Z", "124Z") }] }))!.events[0].fingerprint).not.toBe(first);
  });

  it("uses the complete record identifier for fingerprints", () => {
    const prefix = "x".repeat(256);
    const event = { ...makePayload().events[0], metadata: { record_id: `${prefix}a` } };
    const first = parseAgentLogCollection(makePayload({ events: [event] }))!.events[0];
    const second = parseAgentLogCollection(makePayload({ events: [{ ...event, metadata: { record_id: `${prefix}b` } }] }))!.events[0];
    expect(first.fingerprint).not.toBe(second.fingerprint);
    expect(first.metadata.record_id).toBe(prefix);
  });
});
