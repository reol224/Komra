import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import PermissionMatrix from "@/components/dashboard/admin/PermissionMatrix";

vi.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({ user: { id: "admin", role: "admin" } }),
}));
vi.mock("@/lib/supabase", () => ({
  supabase: {
    from: (table: string) => ({
      select: () => table === "permissions"
        ? { order: async () => ({ data: [{ id: "view", name: "View", category: "Dashboard" }], error: null }) }
        : Promise.resolve({ data: [], error: null }),
    }),
  },
}));
vi.mock("@/lib/auditLogger", () => ({ auditLogger: {} }));

describe("restricted permission matrix", () => {
  it("allows viewing but disables editing while security settings are restricted", async () => {
    render(<PermissionMatrix />);
    expect(await screen.findByText("View")).toBeInTheDocument();
    expect(screen.getAllByRole("switch")).toHaveLength(3);
    for (const control of screen.getAllByRole("switch")) expect(control).toBeDisabled();
    expect(screen.getByRole("button", { name: /reset to role defaults/i })).toBeDisabled();
    expect(screen.getByRole("button", { name: /save changes/i })).toBeDisabled();
  });
});
