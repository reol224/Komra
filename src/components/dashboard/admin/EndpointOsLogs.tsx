"use client";

import { useEffect, useState } from "react";
import { useAuth } from "@/contexts/AuthContext";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { supabase } from "@/lib/supabase";
import { getLogSourceRecommendations } from "@/lib/logSourceRecommendations";

interface EndpointOsLog {
  id: string;
  endpoint_id: string;
  hostname: string;
  source: string;
  occurred_at: string;
  severity: string;
  message: string;
  metadata: Record<string, string | number | boolean> | null;
}

interface EndpointLogSourceStatus {
  status: "collected" | "unavailable" | "permission_required";
  event_count: number;
}

interface EndpointLogSummary {
  id: string;
  hostname: string;
  os_type: string;
  platform?: string | null;
  enabled_sources: string[];
  log_collection: {
    collected_at?: string;
    sources?: Record<string, EndpointLogSourceStatus>;
  } | null;
}

/** Shows host OS collection status, source recommendations, and recent events. */
export default function EndpointOsLogs() {
  const { user } = useAuth();
  const [endpoints, setEndpoints] = useState<EndpointLogSummary[]>([]);
  const [events, setEvents] = useState<EndpointOsLog[]>([]);
  const [endpointPage, setEndpointPage] = useState(0);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [refreshVersion, setRefreshVersion] = useState(0);

  useEffect(() => {
    let active = true;
    const load = async () => {
      setIsLoading(true);
      setLoadError(null);
      try {
        const headers = new Headers();
        if (user?.authMethod !== "demo") {
          const {
            data: { session },
            error,
          } = await supabase.auth.getSession();
          if (error) throw error;
          if (session?.access_token) {
            headers.set("Authorization", `Bearer ${session.access_token}`);
          }
        }
        const response = await fetch("/api/admin/endpoint-logs", {
          headers,
          credentials: "same-origin",
        });
        if (response.status === 403) {
          if (active) {
            setLoadError("Organization administrator access is required to view host logs.");
          }
          return;
        }
        if (!response.ok) throw new Error("Unable to load endpoint OS logs.");
        const data = (await response.json()) as {
          endpoints: EndpointLogSummary[];
          events: EndpointOsLog[];
        };
        if (active) {
          setEndpoints(data.endpoints);
          setEndpointPage(0);
          setEvents(data.events);
          setLoadError(null);
        }
      } catch (error) {
        console.error("Failed to load endpoint OS logs:", error);
        if (active) setLoadError("Endpoint OS logs could not be loaded.");
      } finally {
        if (active) setIsLoading(false);
      }
    };

    void load();
    return () => {
      active = false;
    };
  }, [user?.authMethod, user?.id, refreshVersion]);

  const reportingEndpoints = endpoints.filter(
    (endpoint) => endpoint.log_collection != null,
  );
  const reportingEndpointIds = new Set(
    reportingEndpoints.map((endpoint) => endpoint.id),
  );
  const reportingEvents = events.filter((event) =>
    reportingEndpointIds.has(event.endpoint_id),
  );
  const endpointsPerPage = 10;
  const endpointPageCount = Math.ceil(
    reportingEndpoints.length / endpointsPerPage,
  );

  return (
    <Card>
      <CardHeader>
        <CardTitle>Endpoint OS Logs &amp; Recommendations</CardTitle>
        <div>
          <Button variant="outline" size="sm" disabled={isLoading} onClick={() => setRefreshVersion((value) => value + 1)}>
            Refresh host logs
          </Button>
        </div>
        <p className="text-sm text-muted-foreground">
          The Komra agent collects recent warning and error events. Events are
          deduplicated and expire after 90 days. Only endpoints that have
          reported OS log collection are shown. Status reflects the last agent
          run.
        </p>
      </CardHeader>
      <CardContent className="space-y-6">
        {loadError && (
          <p role="alert" className="text-sm text-destructive">
            {loadError}
          </p>
        )}
        {!loadError &&
          (isLoading ? (
            <p className="text-sm text-muted-foreground">
              Loading endpoint log status…
            </p>
          ) : reportingEndpoints.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              No endpoints have reported OS log collection yet. Install or
              update the Komra agent on a host to begin.
            </p>
          ) : (
            <div className="space-y-3">
              {reportingEndpoints
                .slice(
                  endpointPage * endpointsPerPage,
                  (endpointPage + 1) * endpointsPerPage,
                )
                .map((endpoint) => {
                  const recommendations = getLogSourceRecommendations(
                    endpoint.os_type,
                    endpoint.platform,
                  );
                  const statuses = endpoint.log_collection?.sources || {};
                  return (
                    <div key={endpoint.id} className="rounded-lg border p-4">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <p className="font-medium">{endpoint.hostname}</p>
                          <p className="text-xs text-muted-foreground">
                            {recommendations?.label || endpoint.os_type}
                            {endpoint.log_collection?.collected_at
                              ? ` · Last checked ${new Date(endpoint.log_collection.collected_at).toLocaleString()}`
                              : " · Agent has not reported log status"}
                          </p>
                        </div>
                        <Badge
                          variant={
                            endpoint.log_collection ? "default" : "secondary"
                          }
                        >
                          {endpoint.log_collection
                            ? "Agent reporting"
                            : "No collection status"}
                        </Badge>
                      </div>
                      {recommendations ? (
                        <ul className="mt-3 grid gap-2 md:grid-cols-2">
                          {recommendations.sources.map((source) => {
                            const status = statuses[source.id];
                            return (
                              <li
                                key={source.id}
                                className="rounded-md bg-muted/40 p-3"
                              >
                                <div className="flex items-center justify-between gap-2">
                                  <span className="text-sm font-medium">
                                    {source.name}
                                  </span>
                                  <Badge
                                    variant={
                                      source.collectedByAgent
                                        ? "outline"
                                        : "secondary"
                                    }
                                  >
                                    {!source.collectedByAgent
                                      ? "Recommendation"
                                      : !endpoint.enabled_sources.includes(
                                            source.id,
                                          )
                                        ? "Disabled"
                                        : status?.status === "collected"
                                          ? status.event_count > 0
                                            ? `${status.event_count} events · 24h`
                                            : "No events · 24h"
                                          : status?.status ===
                                              "permission_required"
                                            ? "Permission needed"
                                            : status?.status === "unavailable"
                                              ? "Unavailable"
                                              : "Waiting for agent"}
                                  </Badge>
                                </div>
                                <p className="mt-1 text-xs text-muted-foreground">
                                  {source.description}
                                </p>
                              </li>
                            );
                          })}
                        </ul>
                      ) : (
                        <p className="mt-3 text-sm text-muted-foreground">
                          No OS-specific source recommendations are available
                          for this host.
                        </p>
                      )}
                    </div>
                  );
                })}
              {endpointPageCount > 1 && (
                <div className="flex items-center justify-between gap-3">
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => setEndpointPage((page) => page - 1)}
                    disabled={endpointPage === 0}
                  >
                    Previous endpoints
                  </Button>
                  <span className="text-xs text-muted-foreground">
                    Showing {endpointPage * endpointsPerPage + 1}–
                    {Math.min(
                      (endpointPage + 1) * endpointsPerPage,
                      reportingEndpoints.length,
                    )}{" "}
                    of {reportingEndpoints.length}
                  </span>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => setEndpointPage((page) => page + 1)}
                    disabled={endpointPage >= endpointPageCount - 1}
                  >
                    Next endpoints
                  </Button>
                </div>
              )}
            </div>
          ))}

        {!loadError && !isLoading && (
          <div>
            <h4 className="mb-2 font-medium">Recent host events</h4>
            {reportingEvents.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                No host warning or error events have been received.
              </p>
            ) : (
              <div className="max-h-96 space-y-2 overflow-y-auto">
                {reportingEvents.slice(0, 50).map((event) => (
                  <div key={event.id} className="rounded-md border p-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-sm font-medium">
                        {event.hostname} · {event.source}
                      </span>
                      <span className="text-xs text-muted-foreground">
                        {new Date(event.occurred_at).toLocaleString()} ·{" "}
                        {event.severity}
                      </span>
                    </div>
                    <p className="mt-1 whitespace-pre-wrap break-words text-sm">
                      {event.message}
                    </p>
                    {event.metadata &&
                      Object.keys(event.metadata).length > 0 && (
                        <p className="mt-1 text-xs text-muted-foreground">
                          {Object.entries(event.metadata)
                            .map(
                              ([key, value]) =>
                                `${key.replace(/_/g, " ")}: ${value}`,
                            )
                            .join(" · ")}
                        </p>
                      )}
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
