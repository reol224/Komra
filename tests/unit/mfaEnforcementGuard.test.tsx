import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  assurance: vi.fn(),
  factors: vi.fn(),
  signOut: vi.fn(),
  completeSignIn: vi.fn(),
  getPendingSignIn: vi.fn(),
  rpc: vi.fn(),
  onAuthStateChange: vi.fn(),
  user: { id: "user-1", role: "admin", authMethod: "supabase" },
}));
vi.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({ user: mocks.user, signOut: mocks.signOut, getPendingSignIn: mocks.getPendingSignIn, completeSignIn: mocks.completeSignIn }),
}));
vi.mock("@/lib/supabase", () => ({
  supabase: { rpc: mocks.rpc, auth: { onAuthStateChange: mocks.onAuthStateChange, mfa: { getAuthenticatorAssuranceLevel: mocks.assurance, listFactors: mocks.factors } } },
}));
vi.mock("@/components/auth/MFASetup", () => ({
  MFASetup: ({ factorId, onCancel, onComplete }: { factorId?: string; onCancel: () => void; onComplete: () => void }) => (
    <div><p>{factorId ? `Challenge ${factorId}` : "Enroll MFA"}</p><button onClick={onCancel}>Cancel MFA</button><button onClick={onComplete}>Finish MFA</button></div>
  ),
}));

import { MFAEnforcementGuard } from "@/components/auth/MFAEnforcementGuard";

describe("MFAEnforcementGuard", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.user.authMethod = "supabase";
    mocks.user.role = "admin";
    mocks.completeSignIn.mockResolvedValue(undefined);
    mocks.getPendingSignIn.mockReturnValue(null);
    mocks.rpc.mockResolvedValue({ data: "user-1", error: null });
    mocks.onAuthStateChange.mockReturnValue({ data: { subscription: { unsubscribe: vi.fn() } } });
    mocks.assurance.mockResolvedValue({ data: { currentLevel: "aal1" }, error: null });
    mocks.factors.mockResolvedValue({ data: { all: [], totp: [] }, error: null });
  });

  it("does not require MFA for demo sessions", () => {
    mocks.user.authMethod = "demo";
    render(<MFAEnforcementGuard><p>Dashboard</p></MFAEnforcementGuard>);
    expect(screen.getByText("Dashboard")).toBeInTheDocument();
    expect(mocks.assurance).not.toHaveBeenCalled();
  });

  it("requires enrollment for an administrator even if the session claims AAL2 without a factor", async () => {
    mocks.assurance.mockResolvedValue({ data: { currentLevel: "aal2" }, error: null });
    render(<MFAEnforcementGuard><p>Dashboard</p></MFAEnforcementGuard>);
    expect(await screen.findByText("Enroll MFA")).toBeInTheDocument();
    expect(screen.queryByText("Dashboard")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Cancel MFA" }));
    expect(mocks.signOut).toHaveBeenCalledWith({ mfaPending: true });
  });

  it("requires a challenge for an enrolled factor and only displays the dashboard after AAL2", async () => {
    const factor = { id: "factor-1", status: "verified", factor_type: "totp" };
    mocks.factors.mockResolvedValue({ data: { all: [factor], totp: [factor] }, error: null });
    mocks.assurance.mockResolvedValueOnce({ data: { currentLevel: "aal1" }, error: null })
      .mockResolvedValue({ data: { currentLevel: "aal2" }, error: null });
    render(<MFAEnforcementGuard><p>Dashboard</p></MFAEnforcementGuard>);
    expect(await screen.findByText("Challenge factor-1")).toBeInTheDocument();
    expect(mocks.completeSignIn).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Finish MFA" }));
    expect(await screen.findByText("Dashboard")).toBeInTheDocument();
    expect(mocks.completeSignIn).toHaveBeenCalledOnce();
  });

  it("fails closed and can retry when MFA status cannot be checked", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    mocks.assurance.mockResolvedValueOnce({ data: null, error: new Error("Unavailable") })
      .mockResolvedValue({ data: { currentLevel: "aal1" }, error: null });
    render(<MFAEnforcementGuard><p>Dashboard</p></MFAEnforcementGuard>);
    expect(await screen.findByRole("alert")).toHaveTextContent("Unavailable");
    expect(screen.queryByText("Dashboard")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText("Enroll MFA")).toBeInTheDocument();
    vi.restoreAllMocks();
  });

  it("allows an unenrolled viewer to defer enrollment", async () => {
    mocks.user.role = "viewer";
    render(<MFAEnforcementGuard><p>Dashboard</p></MFAEnforcementGuard>);
    fireEvent.click(await screen.findByRole("button", { name: "Remind me later" }));
    expect(screen.getByText("Dashboard")).toBeInTheDocument();
  });

  it("allows choosing among verified authenticators", async () => {
    const factors = [
      { id: "one", status: "verified", factor_type: "totp", friendly_name: "Phone" },
      { id: "two", status: "verified", factor_type: "totp", friendly_name: "Tablet" },
    ];
    mocks.factors.mockResolvedValue({ data: { all: factors, totp: factors }, error: null });
    render(<MFAEnforcementGuard><p>Dashboard</p></MFAEnforcementGuard>);
    fireEvent.click(await screen.findByRole("button", { name: "Tablet" }));
    expect(screen.getByText("Challenge two")).toBeInTheDocument();
  });

  it("does not render a dashboard when the database denies access", async () => {
    mocks.user.role = "viewer";
    mocks.rpc.mockResolvedValue({ data: null, error: null });
    render(<MFAEnforcementGuard><p>Dashboard</p></MFAEnforcementGuard>);
    expect(await screen.findByRole("alert")).toHaveTextContent("not authorized");
    expect(screen.queryByText("Dashboard")).not.toBeInTheDocument();
    expect(mocks.completeSignIn).not.toHaveBeenCalled();
  });

  it("rechecks a replacement session for the same account", async () => {
    mocks.user.role = "viewer";
    let callback!: (event: string, session: { access_token: string } | null) => void;
    mocks.onAuthStateChange.mockImplementation((fn) => {
      callback = fn;
      return { data: { subscription: { unsubscribe: vi.fn() } } };
    });
    mocks.factors.mockResolvedValue({ data: { all: [], totp: [] }, error: null });
    render(<MFAEnforcementGuard><p>Dashboard</p><input aria-label="Task draft" /></MFAEnforcementGuard>);
    act(() => callback("INITIAL_SESSION", { access_token: "original" }));
    expect(await screen.findByText("Dashboard")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Task draft"), { target: { value: "unfinished task" } });
    const checks = mocks.assurance.mock.calls.length;
    act(() => callback("SIGNED_IN", { access_token: "original" }));
    expect(screen.getByLabelText("Task draft")).toHaveValue("unfinished task");
    await waitFor(() => expect(mocks.assurance).toHaveBeenCalledTimes(checks + 1));
    expect(screen.getByLabelText("Task draft")).toHaveValue("unfinished task");
    const factor = { id: "replacement", status: "verified", factor_type: "totp" };
    mocks.factors.mockResolvedValue({ data: { all: [factor], totp: [factor] }, error: null });
    act(() => callback("SIGNED_IN", { access_token: "replacement" }));
    await waitFor(() => expect(screen.queryByText("Dashboard")).not.toBeInTheDocument());
    expect(await screen.findByText("Challenge replacement")).toBeInTheDocument();
  });

  it("blocks a replacement session that fails authorization", async () => {
    mocks.user.role = "viewer";
    let callback!: (event: string, session: { access_token: string } | null) => void;
    mocks.onAuthStateChange.mockImplementation((fn) => {
      callback = fn;
      return { data: { subscription: { unsubscribe: vi.fn() } } };
    });
    render(<MFAEnforcementGuard><p>Dashboard</p></MFAEnforcementGuard>);
    act(() => callback("INITIAL_SESSION", { access_token: "original" }));
    expect(await screen.findByText("Dashboard")).toBeInTheDocument();
    mocks.rpc.mockResolvedValue({ data: null, error: null });
    act(() => callback("SIGNED_IN", { access_token: "replacement" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("not authorized");
    expect(screen.queryByText("Dashboard")).not.toBeInTheDocument();
  });

  it("revalidates an unchanged session without unmounting the dashboard while checking", async () => {
    mocks.user.role = "viewer";
    let callback!: (event: string, session: { access_token: string } | null) => void;
    mocks.onAuthStateChange.mockImplementation((fn) => {
      callback = fn;
      return { data: { subscription: { unsubscribe: vi.fn() } } };
    });
    render(<MFAEnforcementGuard><input aria-label="Task draft" /></MFAEnforcementGuard>);
    act(() => callback("INITIAL_SESSION", { access_token: "original" }));
    fireEvent.change(await screen.findByLabelText("Task draft"), { target: { value: "unfinished task" } });
    let finish!: (value: { data: null; error: null }) => void;
    mocks.rpc.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    act(() => callback("SIGNED_IN", { access_token: "original" }));
    await waitFor(() => expect(mocks.rpc).toHaveBeenCalledTimes(2));
    expect(screen.getByLabelText("Task draft")).toHaveValue("unfinished task");
    await act(async () => finish({ data: null, error: null }));
    expect(await screen.findByRole("alert")).toHaveTextContent("not authorized");
    expect(screen.queryByLabelText("Task draft")).not.toBeInTheDocument();
  });
});
