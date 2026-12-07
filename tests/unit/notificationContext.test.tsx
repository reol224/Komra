import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NotificationProvider, useNotifications } from "@/contexts/NotificationContext";

const mocks = vi.hoisted(() => ({ authenticatedFetch: vi.fn() }));
vi.mock("@/lib/authenticatedFetch", () => ({ authenticatedFetch: mocks.authenticatedFetch }));
vi.mock("@/components/ui/use-toast", () => ({ toast: vi.fn() }));

function Probe() {
  const { isSubscribed, hasPendingCleanup, subscribe, unsubscribe } = useNotifications();
  return (
    <>
      <p>{isSubscribed ? "Subscribed" : "Not subscribed"}</p>
      <p>{hasPendingCleanup ? "Cleanup pending" : "No cleanup pending"}</p>
      <button onClick={() => void subscribe()}>Subscribe</button>
      <button onClick={async () => {
        const result = await unsubscribe();
        document.body.dataset.unsubscribeResult = String(result);
      }}>Unsubscribe</button>
    </>
  );
}

describe("notification unsubscribe", () => {
  beforeEach(() => vi.clearAllMocks());
  afterEach(() => {
    localStorage.clear();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    delete document.body.dataset.unsubscribeResult;
  });

  it("removes the browser subscription even when authentication fails", async () => {
    localStorage.setItem("user", JSON.stringify({ id: "owner" }));
    const subscription = { endpoint: "https://push.example.test/device", unsubscribe: vi.fn().mockResolvedValue(true) };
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
    expect(screen.getByText("Cleanup pending")).toBeInTheDocument();
  });

  it("retries cleanup after the browser subscription is gone", async () => {
    localStorage.setItem("user", JSON.stringify({ id: "owner" }));
    let active = true;
    const subscription = { endpoint: "https://push.example.test/device", unsubscribe: vi.fn().mockImplementation(async () => { active = false; return true; }) };
    vi.stubGlobal("Notification", { permission: "granted" });
    vi.stubGlobal("navigator", { serviceWorker: { register: vi.fn().mockResolvedValue({
      pushManager: { getSubscription: vi.fn().mockImplementation(async () => active ? subscription : null) },
    }) } });
    mocks.authenticatedFetch.mockRejectedValueOnce(new Error("Session expired"))
      .mockResolvedValueOnce({ ok: true, json: async () => ({ success: true }) });
    vi.spyOn(console, "error").mockImplementation(() => {});
    render(<NotificationProvider><Probe /></NotificationProvider>);
    await screen.findByText("Subscribed");
    fireEvent.click(screen.getByRole("button", { name: "Unsubscribe" }));
    await screen.findByText("Cleanup pending");
    await screen.findByText("Not subscribed");
    fireEvent.click(screen.getByRole("button", { name: "Unsubscribe" }));
    await screen.findByText("No cleanup pending");
    expect(mocks.authenticatedFetch).toHaveBeenLastCalledWith("/api/notifications", expect.objectContaining({
      body: JSON.stringify({ action: "unsubscribe", subscription: { endpoint: subscription.endpoint } }),
    }));
  });

  it.each(["malformed", "full"])("removes the browser subscription when cleanup storage is %s", async (failure) => {
    localStorage.setItem("user", JSON.stringify({ id: "owner" }));
    if (failure === "malformed") localStorage.setItem("komra:pending-push-cleanup", "{");
    else {
      const setItem = Storage.prototype.setItem;
      vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, key, value) {
        if (key === "komra:pending-push-cleanup") throw new Error("Storage full");
        return setItem.call(this, key, value);
      });
    }
    const subscription = { endpoint: "https://push.example.test/device", unsubscribe: vi.fn().mockResolvedValue(true) };
    vi.stubGlobal("Notification", { permission: "granted" });
    vi.stubGlobal("navigator", { serviceWorker: { register: vi.fn().mockResolvedValue({
      pushManager: { getSubscription: vi.fn().mockResolvedValue(subscription) },
    }) } });
    mocks.authenticatedFetch.mockRejectedValue(new Error("Session expired"));
    vi.spyOn(console, "error").mockImplementation(() => {});
    render(<NotificationProvider><Probe /></NotificationProvider>);
    await screen.findByText("Subscribed");
    fireEvent.click(screen.getByRole("button", { name: "Unsubscribe" }));
    await screen.findByText("Not subscribed");
    await waitFor(() => expect(document.body.dataset.unsubscribeResult).toBe("false"));
    expect(subscription.unsubscribe).toHaveBeenCalledOnce();
    expect(mocks.authenticatedFetch).toHaveBeenCalled();
  });

  it("ignores subscription completion after a removal event", async () => {
    localStorage.setItem("user", JSON.stringify({ id: "owner" }));
    vi.stubEnv("NEXT_PUBLIC_VAPID_PUBLIC_KEY", "AQ");
    let finish!: (value: object) => void;
    mocks.authenticatedFetch.mockReturnValue(new Promise((resolve) => { finish = resolve; }));
    const subscription = { endpoint: "https://push.example.test/device" };
    vi.stubGlobal("Notification", { permission: "granted" });
    vi.stubGlobal("navigator", { serviceWorker: { register: vi.fn().mockResolvedValue({
      pushManager: { getSubscription: vi.fn().mockResolvedValue(subscription) },
    }) } });
    render(<NotificationProvider><Probe /></NotificationProvider>);
    await screen.findByText("Subscribed");
    fireEvent.click(screen.getByRole("button", { name: "Subscribe" }));
    await waitFor(() => expect(mocks.authenticatedFetch).toHaveBeenCalled());
    act(() => window.dispatchEvent(new Event("komra:push-unsubscribed")));
    await act(async () => finish({ ok: true, json: async () => ({ success: true }) }));
    expect(screen.getByText("Not subscribed")).toBeInTheDocument();
    expect(screen.getByText("Cleanup pending")).toBeInTheDocument();
    mocks.authenticatedFetch.mockResolvedValueOnce({ ok: true, json: async () => ({ success: true }) });
    fireEvent.click(screen.getByRole("button", { name: "Subscribe" }));
    await screen.findByText("Subscribed");
  });
});
