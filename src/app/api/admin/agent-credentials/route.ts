import { createHash, randomBytes } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { resolveOrganizationPrincipal, supabaseAdmin } from "@/lib/serverOrganization";

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function GET(request: NextRequest) {
  try {
    const principal = await resolveOrganizationPrincipal(request);
    if (!principal || principal.role !== "admin") {
      return NextResponse.json({ error: "Organization administrator access is required." }, { status: 403 });
    }
    const { data, error } = await supabaseAdmin
      .from("agent_credentials")
      .select("id, name, created_at, revoked_at")
      .eq("organization_id", principal.organizationId)
      .order("created_at", { ascending: false });
    if (error) throw error;
    return NextResponse.json({ credentials: data });
  } catch (error) {
    console.error("Unable to list agent credentials:", error);
    return NextResponse.json({ error: "Unable to list agent credentials." }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  try {
    const principal = await resolveOrganizationPrincipal(request);
    if (!principal || principal.role !== "admin") {
      return NextResponse.json({ error: "Organization administrator access is required." }, { status: 403 });
    }
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return NextResponse.json({ error: "Invalid request." }, { status: 400 });
    }
    if (
      !body || typeof body !== "object" || !("name" in body) ||
      typeof body.name !== "string" || body.name.trim().length < 1 || body.name.trim().length > 100
    ) {
      return NextResponse.json({ error: "A credential name is required." }, { status: 400 });
    }
    const key = randomBytes(32).toString("base64url");
    const { data, error } = await supabaseAdmin.from("agent_credentials").insert({
      organization_id: principal.organizationId,
      name: body.name.trim(),
      key_hash: createHash("sha256").update(key).digest("hex"),
    }).select("id, name, created_at").single();
    if (error) throw error;
    return NextResponse.json({ credential: data, key }, {
      status: 201,
      headers: { "cache-control": "no-store" },
    });
  } catch (error) {
    console.error("Unable to create agent credential:", error);
    return NextResponse.json({ error: "Unable to create agent credential." }, { status: 500 });
  }
}

export async function DELETE(request: NextRequest) {
  try {
    const principal = await resolveOrganizationPrincipal(request);
    if (!principal || principal.role !== "admin") {
      return NextResponse.json({ error: "Organization administrator access is required." }, { status: 403 });
    }
    const id = request.nextUrl.searchParams.get("id");
    if (!id || !uuidPattern.test(id)) {
      return NextResponse.json({ error: "Invalid credential ID." }, { status: 400 });
    }
    const { data, error } = await supabaseAdmin.from("agent_credentials")
      .update({ revoked_at: new Date().toISOString() })
      .eq("organization_id", principal.organizationId)
      .eq("id", id)
      .is("revoked_at", null)
      .select("id")
      .maybeSingle();
    if (error) throw error;
    if (!data) return NextResponse.json({ error: "Credential not found." }, { status: 404 });
    return NextResponse.json({ success: true });
  } catch (error) {
    console.error("Unable to revoke agent credential:", error);
    return NextResponse.json({ error: "Unable to revoke agent credential." }, { status: 500 });
  }
}
