import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  factors: vi.fn(), enroll: vi.fn(), unenroll: vi.fn(), verify: vi.fn(), rpc: vi.fn(),
}));
vi.mock("@/lib/supabase", () => ({
  supabase: {
    auth: { mfa: { listFactors: mocks.factors, enroll: mocks.enroll, unenroll: mocks.unenroll, challengeAndVerify: mocks.verify } },
    rpc: mocks.rpc,
  },
}));

import { MFASetup } from "@/components/auth/MFASetup";

describe("MFASetup", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.factors.mockResolvedValue({ data: { all: [] }, error: null });
    mocks.enroll.mockResolvedValue({ data: { id: "new-factor", totp: { qr_code: "data:image/svg+xml,test", secret: "secret" } }, error: null });
    mocks.verify.mockResolvedValue({ error: null });
    mocks.rpc.mockResolvedValue({ error: null });
  });

  it("enrolls and verifies through Supabase before updating the profile", async () => {
    const complete = vi.fn();
    render(<MFASetup onComplete={complete} onCancel={vi.fn()} cancelLabel="Cancel" />);
    fireEvent.click(screen.getByRole("button", { name: "Generate QR code" }));
    expect(await screen.findByText("secret")).toBeInTheDocument();
    expect(complete).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText("Authenticator code"), { target: { value: "123456" } });
    fireEvent.click(screen.getByRole("button", { name: "Verify code" }));
    await waitFor(() => expect(complete).toHaveBeenCalledOnce());
    expect(mocks.verify).toHaveBeenCalledWith({ factorId: "new-factor", code: "123456" });
    expect(mocks.rpc).toHaveBeenCalledWith("record_verified_mfa_enrollment");
    expect(mocks.verify.mock.invocationCallOrder[0]).toBeLessThan(mocks.rpc.mock.invocationCallOrder[0]);
  });

  it("does not enroll a new factor when a verified factor already exists", async () => {
    mocks.factors.mockResolvedValue({ data: { all: [{ id: "existing", status: "verified" }] }, error: null });
    render(<MFASetup onComplete={vi.fn()} onCancel={vi.fn()} cancelLabel="Cancel" />);
    fireEvent.click(screen.getByRole("button", { name: "Generate QR code" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("already enrolled");
    expect(mocks.enroll).not.toHaveBeenCalled();
  });

  it("retries a profile update without reusing the authenticator code", async () => {
    const complete = vi.fn();
    mocks.rpc.mockResolvedValueOnce({ error: new Error("Profile unavailable") })
      .mockResolvedValueOnce({ error: null });
    render(<MFASetup factorId="existing" onComplete={complete} onCancel={vi.fn()} cancelLabel="Cancel" />);
    fireEvent.change(screen.getByLabelText("Authenticator code"), { target: { value: "123456" } });
    fireEvent.click(screen.getByRole("button", { name: "Verify code" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Profile unavailable");
    expect(complete).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Retry completing setup" }));
    await waitFor(() => expect(complete).toHaveBeenCalledOnce());
    expect(mocks.verify).toHaveBeenCalledOnce();
  });
});
