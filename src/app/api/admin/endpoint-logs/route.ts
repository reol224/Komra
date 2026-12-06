import { NextRequest, NextResponse } from "next/server";
import { getLogSourceRecommendations } from "@/lib/logSourceRecommendations";
import { resolveOrganizationPrincipal, supabaseAdmin } from "@/lib/serverOrganization";

export async function GET(request: NextRequest) {
  try {
    const principal = await resolveOrganizationPrincipal(request);
    if (!principal || principal.role !== "admin") {
      return NextResponse.json(
        { error: "Organization administrator access is required." },
        { status: 403 },
      );
    }

    const now = new Date().toISOString();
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
        .eq("organization_id", principal.organizationId)
        .order("hostname", { ascending: true })
        .range(offset, offset + 199);
      if (error) throw error;
      endpoints.push(...(data ?? []));
      if (!data || data.length < 200) break;
    }

    const endpointIds = endpoints.map((endpoint) => endpoint.id);
    const settings: { endpoint_id: string; source: string }[] = [];
    const logs: {
      id: string;
      endpoint_id: string;
      source: string;
      occurred_at: string;
      severity: string;
      message: string;
      metadata: unknown;
    }[] = [];
    for (let offset = 0; offset < endpointIds.length; offset += 200) {
      const batch = endpointIds.slice(offset, offset + 200);
      const { error: expiryError } = await supabaseAdmin
        .from("endpoint_logs")
        .delete()
        .in("endpoint_id", batch)
        .lt("expires_at", now);
      if (expiryError) throw expiryError;
      const { data: batchLogs, error: logsError } = await supabaseAdmin
        .from("endpoint_logs")
        .select("id, endpoint_id, source, occurred_at, severity, message, metadata")
        .in("endpoint_id", batch)
        .gte("expires_at", now)
        .order("occurred_at", { ascending: false })
        .limit(500);
      if (logsError) throw logsError;
      logs.push(...(batchLogs ?? []));
      const { data, error } = await supabaseAdmin
        .from("endpoint_log_source_settings")
        .select("endpoint_id, source")
        .in("endpoint_id", batch)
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
          platform: metadata.platform ?? null,
          log_collection: metadata.log_collection ?? null,
          enabled_sources: (settings ?? [])
            .filter((setting) => setting.endpoint_id === endpoint.id)
            .map((setting) => setting.source),
        };
      }),
      events: logs.sort((a, b) => Date.parse(b.occurred_at) - Date.parse(a.occurred_at)).slice(0, 500).map((event) => ({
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
    const principal = await resolveOrganizationPrincipal(request);
    if (!principal || principal.role !== "admin") {
      return NextResponse.json(
        { error: "Organization administrator access is required." },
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
      .eq("organization_id", principal.organizationId)
      .maybeSingle();
    if (error) throw error;
    if (!endpoint)
      return NextResponse.json(
        { error: "Endpoint not found." },
        { status: 404 },
      );
    const supported = getLogSourceRecommendations(
      endpoint.os_type,
      endpoint.metadata && typeof endpoint.metadata === "object"
        ? (endpoint.metadata as Record<string, unknown>).platform
        : null,
    )?.sources.some((item) => item.id === source && item.collectedByAgent);
    if (!supported) {
      return NextResponse.json(
        { error: "Source is not supported on this endpoint." },
        { status: 400 },
      );
    }
    const { error: saveError } = await supabaseAdmin.rpc(
      "set_organization_endpoint_log_source",
      {
        p_organization_id: principal.organizationId,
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
