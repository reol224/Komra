import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import EndpointLogSourceSettings from "@/components/dashboard/admin/EndpointLogSourceSettings";

const auth = vi.hoisted(() => ({ method: "demo" }));
vi.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({ user: { id: "admin", authMethod: auth.method } }),
}));
vi.mock("@/lib/supabase", () => ({
  supabase: {
    auth: {
      getSession: vi.fn().mockResolvedValue({
        data: { session: { access_token: "test-token" } },
        error: null,
      }),
    },
  },
}));

const endpoints = [
  {
    id: "linux",
    hostname: "linux-host",
    os_type: "Ubuntu",
    log_collection: {},
    enabled_sources: [],
  },
  {
    id: "windows",
    hostname: "windows-host",
    os_type: "Windows",
    log_collection: {},
    enabled_sources: [],
  },
  {
    id: "other",
    hostname: "unreported",
    os_type: "Linux",
    log_collection: null,
    enabled_sources: [],
  },
];

describe("host log source settings", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    auth.method = "demo";
  });

  it("shows a missing migration message without reporting a console error", async () => {
    const message =
      "Host log source controls are not installed. Apply the migration.";
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: false,
        status: 503,
        json: async () => ({ error: message }),
      }),
    );
    const consoleError = vi
      .spyOn(console, "error")
      .mockImplementation(() => {});
    render(<EndpointLogSourceSettings onSavingChange={vi.fn()} />);
    expect(await screen.findByRole("alert")).toHaveTextContent(message);
    expect(screen.getByRole("button", { name: "Retry" })).toBeEnabled();
    expect(consoleError).not.toHaveBeenCalled();
    consoleError.mockRestore();
  });

  it.each(["demo", "supabase"])(
    "saves only the chosen endpoint and source for %s sessions",
    async (method) => {
      auth.method = method;
      const fetchMock = vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ endpoints }),
      });
      vi.stubGlobal("fetch", fetchMock);
      const user = userEvent.setup();
      render(<EndpointLogSourceSettings onSavingChange={vi.fn()} />);
      const linux = await screen.findByRole("switch", {
        name: "linux-host: systemd journal",
      });
      const windows = screen.getByRole("switch", {
        name: "windows-host: System Event Log",
      });
      expect(linux).not.toBeChecked();
      expect(windows).not.toBeChecked();
      expect(screen.queryByText("unreported")).not.toBeInTheDocument();
      await user.click(linux);
      await waitFor(() => expect(linux).toBeChecked());
      expect(windows).not.toBeChecked();
      const post = fetchMock.mock.calls.find(
        ([, init]) => init?.method === "POST",
      );
      expect(JSON.parse(post?.[1].body)).toEqual({
        endpointId: "linux",
        source: "linux-journal",
        enabled: true,
      });
      expect(post?.[1].headers.get("Authorization")).toBe(
        method === "supabase" ? "Bearer test-token" : null,
      );
    },
  );

  it("reloads the authoritative state if saving fails", async () => {
    const fetchMock = vi.fn(async (_url, init) =>
      init?.method === "POST"
        ? { ok: false }
        : { ok: true, json: async () => ({ endpoints }) },
    );
    vi.stubGlobal("fetch", fetchMock);
    const user = userEvent.setup();
    render(<EndpointLogSourceSettings onSavingChange={vi.fn()} />);
    await user.click(
      await screen.findByRole("switch", {
        name: "linux-host: systemd journal",
      }),
    );
    expect(
      await screen.findByText(/Could not confirm the change/),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("switch", { name: "linux-host: systemd journal" }),
    ).not.toBeChecked();
  });

  it("warns when an endpoint has not reported support for collection controls", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValue({ ok: true, json: async () => ({ endpoints }) }),
    );
    render(<EndpointLogSourceSettings onSavingChange={vi.fn()} />);
    expect(
      await screen.findAllByText(
        /older agents may still read and send disabled sources/,
      ),
    ).toHaveLength(2);
  });
});
