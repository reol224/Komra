import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import EndpointOsLogs from "@/components/dashboard/admin/EndpointOsLogs";

vi.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({ user: { id: "admin", authMethod: "demo" } }),
}));

vi.mock("@/lib/supabase", () => ({
  supabase: {},
}));

const unreportedEndpoint = {
  id: "sample",
  hostname: "sample-windows-host",
  os_type: "Windows Server",
  log_collection: null,
  enabled_sources: [],
};

function respondWith(endpoints: object[], events: object[] = []) {
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ endpoints, events }),
    }),
  );
}

describe("endpoint OS logs", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("shows recommendations and events only for endpoints reporting log status", async () => {
    respondWith(
      [
        unreportedEndpoint,
        {
          id: "real",
          hostname: "linux-host",
          os_type: "Ubuntu",
          enabled_sources: ["linux-journal"],
          log_collection: {
            collected_at: "2026-12-05T12:00:00Z",
            sources: {
              "linux-journal": { status: "collected", event_count: 1 },
            },
          },
        },
      ],
      [
        {
          id: "real-event",
          endpoint_id: "real",
          hostname: "linux-host",
          source: "linux-journal",
          occurred_at: "2026-12-05T12:00:00Z",
          severity: "medium",
          message: "Linux warning",
          metadata: {},
        },
        {
          id: "sample-event",
          endpoint_id: "sample",
          hostname: "sample-windows-host",
          source: "windows-system",
          occurred_at: "2026-12-05T12:00:00Z",
          severity: "high",
          message: "Unreported host warning",
          metadata: {},
        },
      ],
    );

    render(<EndpointOsLogs />);

    expect(await screen.findByText("Linux warning")).toBeInTheDocument();
    expect(screen.getByText("systemd journal")).toBeInTheDocument();
    expect(screen.queryByText("sample-windows-host")).not.toBeInTheDocument();
    expect(screen.queryByText("System Event Log")).not.toBeInTheDocument();
    expect(
      screen.queryByText("Unreported host warning"),
    ).not.toBeInTheDocument();
  });

  it("explains how to start when no endpoint has reported log status", async () => {
    respondWith([unreportedEndpoint]);
    render(<EndpointOsLogs />);

    expect(
      await screen.findByText(
        /No endpoints have reported OS log collection yet/,
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText("sample-windows-host")).not.toBeInTheDocument();
  });

  it("does not present an old collected status as enabled after a source is disabled", async () => {
    respondWith([
      {
        id: "real",
        hostname: "linux-host",
        os_type: "Ubuntu",
        enabled_sources: [],
        log_collection: {
          sources: { "linux-journal": { status: "collected", event_count: 1 } },
        },
      },
    ]);
    render(<EndpointOsLogs />);
    expect(await screen.findByText("Disabled")).toBeInTheDocument();
    expect(screen.queryByText(/1 events/)).not.toBeInTheDocument();
  });

  it("does not claim there are no events if loading fails", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false }));
    render(<EndpointOsLogs />);
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "could not be loaded",
    );
    expect(
      screen.queryByText(/No host warning or error events/),
    ).not.toBeInTheDocument();
  });

  it("explains when host logs require an organization administrator", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false, status: 403 }));
    render(<EndpointOsLogs />);
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Organization administrator access is required to view host logs.",
    );
  });

  it("retries a failed request from the host logs tab", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce({ ok: false })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ endpoints: [], events: [] }) });
    vi.stubGlobal("fetch", fetchMock);
    render(<EndpointOsLogs />);
    expect(await screen.findByRole("alert")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Refresh host logs" }));
    expect(await screen.findByText(/No endpoints have reported OS log collection yet/)).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
