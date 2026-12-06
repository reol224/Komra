import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { NotificationProvider, useNotifications } from "@/contexts/NotificationContext";

const mocks = vi.hoisted(() => ({ authenticatedFetch: vi.fn() }));
vi.mock("@/lib/authenticatedFetch", () => ({ authenticatedFetch: mocks.authenticatedFetch }));
vi.mock("@/components/ui/use-toast", () => ({ toast: vi.fn() }));

function Probe() {
  const { isSubscribed, unsubscribe } = useNotifications();
  return (
    <>
      <p>{isSubscribed ? "Subscribed" : "Not subscribed"}</p>
      <button onClick={async () => {
        const result = await unsubscribe();
        document.body.dataset.unsubscribeResult = String(result);
      }}>Unsubscribe</button>
    </>
  );
}

describe("notification unsubscribe", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    delete document.body.dataset.unsubscribeResult;
  });

  it("removes the browser subscription even when authentication fails", async () => {
    const subscription = { unsubscribe: vi.fn().mockResolvedValue(true) };
    vi.stubGlobal("Notification", { permission: "granted" });
    vi.stubGlobal("navigator", {
      serviceWorker: {
        register: vi.fn().mockResolvedValue({
          pushManager: { getSubscription: vi.fn().mockResolvedValue(subscription) },
        }),
      },
    });
    mocks.authenticatedFetch.mockRejectedValue(new Error("Session expired"));
    vi.spyOn(console, "error").mockImplementation(() => {});
    render(<NotificationProvider><Probe /></NotificationProvider>);
    await screen.findByText("Subscribed");
    fireEvent.click(screen.getByRole("button", { name: "Unsubscribe" }));
    await screen.findByText("Not subscribed");
    await waitFor(() => expect(document.body.dataset.unsubscribeResult).toBe("false"));
    expect(subscription.unsubscribe).toHaveBeenCalledOnce();
  });
});
