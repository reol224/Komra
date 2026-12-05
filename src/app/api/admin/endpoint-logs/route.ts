import { createHash } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { getLogSourceRecommendations } from "@/lib/logSourceRecommendations";

const SESSION_COOKIE = "komra_demo_session";
const supabaseAdmin = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_KEY!,
  { auth: { autoRefreshToken: false, persistSession: false } },
);

async function getAdminUserId(request: NextRequest): Promise<string | null> {
  const authorization = request.headers.get("authorization");
  const accessToken = authorization?.match(/^Bearer\s+(.+)$/i)?.[1];
  if (authorization && !accessToken) return null;

  let userId: string | null = null;
  if (accessToken) {
    const {
      data: { user },
      error,
    } = await supabaseAdmin.auth.getUser(accessToken);
    if (error || !user?.email) return null;
    const { data: profile, error: profileError } = await supabaseAdmin
      .from("users")
      .select("id, role")
      .eq("email", user.email)
      .maybeSingle();
    if (profileError) throw profileError;
    if (profile?.role === "admin") userId = profile.id;
  } else {
    const token = request.cookies.get(SESSION_COOKIE)?.value;
    if (!token) return null;
    const tokenHash = createHash("sha256").update(token).digest("hex");
    const { data: session, error: sessionError } = await supabaseAdmin
      .from("application_sessions")
      .select("user_id")
      .eq("token_hash", tokenHash)
      .is("revoked_at", null)
      .gt("expires_at", new Date().toISOString())
      .maybeSingle();
    if (sessionError) throw sessionError;
    userId = session?.user_id ?? null;
    if (userId) {
      const { data: profile, error: profileError } = await supabaseAdmin
        .from("users")
        .select("role")
        .eq("id", userId)
        .maybeSingle();
      if (profileError) throw profileError;
      if (profile?.role !== "admin") return null;
    }
  }
  return userId;
}

export async function GET(request: NextRequest) {
  try {
    const userId = await getAdminUserId(request);
    if (!userId) {
      return NextResponse.json(
        { error: "Administrator access is required." },
        { status: 403 },
      );
    }

    const now = new Date().toISOString();
    const { error: expiryError } = await supabaseAdmin
      .from("endpoint_logs")
      .delete()
      .lt("expires_at", now);
    if (expiryError) throw expiryError;

    const { data: logs, error: logsError } = await supabaseAdmin
      .from("endpoint_logs")
      .select(
        "id, endpoint_id, source, occurred_at, severity, message, metadata",
      )
      .gte("expires_at", now)
      .order("occurred_at", { ascending: false })
      .limit(500);
    if (logsError) throw logsError;

    const endpoints: {
      id: string;
      hostname: string;
      os_type: string;
      metadata: unknown;
    }[] = [];
    for (let offset = 0; ; offset += 200) {
      const { data, error } = await supabaseAdmin
        .from("endpoints")
        .select("id, hostname, os_type, metadata")
        .order("hostname", { ascending: true })
        .range(offset, offset + 199);
      if (error) throw error;
      endpoints.push(...(data ?? []));
      if (!data || data.length < 200) break;
    }

    const endpointIds = (endpoints ?? []).map((endpoint) => endpoint.id);
    const settings: { endpoint_id: string; source: string }[] = [];
    for (let offset = 0; offset < endpointIds.length; offset += 200) {
      const { data, error } = await supabaseAdmin
        .from("endpoint_log_source_settings")
        .select("endpoint_id, source")
        .in("endpoint_id", endpointIds.slice(offset, offset + 200))
        .eq("enabled", true)
        .limit(800);
      if (error) {
        if (error.code === "PGRST205" || error.code === "42P01") {
          console.error(
            "Endpoint log source settings table is unavailable:",
            error,
          );
          return NextResponse.json(
            {
              error:
                "The host log source settings table is missing or not visible in the API schema cache. Check the 20261111120000_add_endpoint_log_source_controls.sql migration.",
            },
            { status: 503 },
          );
        }
        throw error;
      }
      settings.push(...(data ?? []));
    }

    return NextResponse.json({
      endpoints: (endpoints || []).map((endpoint) => {
        const metadata =
          endpoint.metadata && typeof endpoint.metadata === "object"
            ? (endpoint.metadata as Record<string, unknown>)
            : {};
        return {
          id: endpoint.id,
          hostname: endpoint.hostname,
          os_type: endpoint.os_type,
          log_collection: metadata.log_collection ?? null,
          enabled_sources: (settings ?? [])
            .filter((setting) => setting.endpoint_id === endpoint.id)
            .map((setting) => setting.source),
        };
      }),
      events: (logs || []).map((event) => ({
        ...event,
        hostname:
          endpoints?.find((endpoint) => endpoint.id === event.endpoint_id)
            ?.hostname ?? "Unknown endpoint",
      })),
    });
  } catch (error) {
    console.error("Unable to load endpoint OS logs:", error);
    return NextResponse.json(
      { error: "Unable to load endpoint OS logs." },
      { status: 500 },
    );
  }
}

export async function POST(request: NextRequest) {
  try {
    if (!(await getAdminUserId(request))) {
      return NextResponse.json(
        { error: "Administrator access is required." },
        { status: 403 },
      );
    }
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return NextResponse.json({ error: "Invalid JSON." }, { status: 400 });
    }
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return NextResponse.json(
        { error: "Invalid source setting." },
        { status: 400 },
      );
    }
    const { endpointId, source, enabled } = body as Record<string, unknown>;
    if (
      typeof endpointId !== "string" ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
        endpointId,
      ) ||
      typeof source !== "string" ||
      typeof enabled !== "boolean"
    ) {
      return NextResponse.json(
        { error: "Invalid source setting." },
        { status: 400 },
      );
    }
    const { data: endpoint, error } = await supabaseAdmin
      .from("endpoints")
      .select("os_type, metadata")
      .eq("id", endpointId)
      .maybeSingle();
    if (error) throw error;
    if (!endpoint)
      return NextResponse.json(
        { error: "Endpoint not found." },
        { status: 404 },
      );
    const supported = getLogSourceRecommendations(
      endpoint.os_type,
    )?.sources.some((item) => item.id === source && item.collectedByAgent);
    if (!supported) {
      return NextResponse.json(
        { error: "Source is not supported on this endpoint." },
        { status: 400 },
      );
    }
    const { error: saveError } = await supabaseAdmin.rpc(
      "set_endpoint_log_source",
      {
        p_endpoint_id: endpointId,
        p_source: source,
        p_enabled: enabled,
      },
    );
    if (saveError) throw saveError;
    return NextResponse.json({ success: true });
  } catch (error) {
    console.error("Unable to save endpoint log settings:", error);
    return NextResponse.json(
      { error: "Unable to save endpoint log settings." },
      { status: 500 },
    );
  }
}
