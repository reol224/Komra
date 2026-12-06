"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useAuth } from "@/contexts/AuthContext";
import { supabase } from "@/lib/supabase";
import { getLogSourceRecommendations } from "@/lib/logSourceRecommendations";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";

interface Endpoint {
  id: string;
  hostname: string;
  os_type: string;
  platform?: string | null;
  log_collection: { policy_version?: number } | null;
  enabled_sources: string[];
}

export default function EndpointLogSourceSettings({
  onSavingChange,
}: {
  onSavingChange: (saving: boolean) => void;
}) {
  const { user } = useAuth();
  const [endpoints, setEndpoints] = useState<Endpoint[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const version = useRef(0);
  const savingRef = useRef(false);

  const request = useCallback(
    async (init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      if (user?.authMethod !== "demo") {
        const {
          data: { session },
          error: sessionError,
        } = await supabase.auth.getSession();
        if (sessionError) throw sessionError;
        if (!session?.access_token)
          throw new Error("Your session has expired. Sign in again.");
        headers.set("Authorization", `Bearer ${session.access_token}`);
      }
      return fetch("/api/admin/endpoint-logs", {
        ...init,
        headers,
        credentials: "same-origin",
      });
    },
    [user?.authMethod],
  );

  const load = useCallback(async () => {
    const current = ++version.current;
    setLoading(true);
    setEndpoints(null);
    setError(null);
    try {
      const response = await request();
      const data: unknown = await response.json();
      if (!response.ok) {
        if (current !== version.current) return false;
        const message =
          data &&
          typeof data === "object" &&
          "error" in data &&
          typeof data.error === "string"
            ? data.error
            : `Unable to load host log sources (HTTP ${response.status}).`;
        setError(message);
        return false;
      }
      if (
        !data ||
        typeof data !== "object" ||
        !("endpoints" in data) ||
        !Array.isArray(data.endpoints) ||
        !data.endpoints.every(
          (endpoint) =>
            endpoint &&
            typeof endpoint.id === "string" &&
            typeof endpoint.hostname === "string" &&
            typeof endpoint.os_type === "string" &&
            Array.isArray(endpoint.enabled_sources) &&
            endpoint.enabled_sources.every(
              (source: unknown) => typeof source === "string",
            ),
        )
      )
        throw new Error("Invalid host log settings returned by the server.");
      if (current !== version.current) return false;
      setEndpoints(
        data.endpoints.filter((endpoint) => endpoint.log_collection != null),
      );
      return true;
    } catch (loadError) {
      if (current !== version.current) return false;
      console.error("Unable to load host log sources:", loadError);
      setError("Unable to load host log sources. Try again.");
      return false;
    } finally {
      if (current === version.current) setLoading(false);
    }
  }, [request]);

  useEffect(() => {
    void load();
    return () => {
      version.current++;
    };
  }, [load, user?.id]);

  const toggle = async (
    endpointId: string,
    source: string,
    enabled: boolean,
  ) => {
    if (savingRef.current || !endpoints) return;
    savingRef.current = true;
    setSaving(true);
    onSavingChange(true);
    setError(null);
    const current = ++version.current;
    try {
      const response = await request({
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ endpointId, source, enabled }),
      });
      if (!response.ok) throw new Error("Unable to save host log source.");
      if (current !== version.current) return;
      setEndpoints(
        (previous) =>
          previous?.map((endpoint) =>
            endpoint.id === endpointId
              ? {
                  ...endpoint,
                  enabled_sources: enabled
                    ? [...endpoint.enabled_sources, source]
                    : endpoint.enabled_sources.filter(
                        (item) => item !== source,
                      ),
                }
              : endpoint,
          ) ?? null,
      );
    } catch (saveError) {
      if (current !== version.current) return;
      console.error("Unable to save host log source:", saveError);
      if (await load())
        setError(
          "Could not confirm the change. Current settings were reloaded.",
        );
    } finally {
      savingRef.current = false;
      setSaving(false);
      onSavingChange(false);
    }
  };

  return (
    <section className="space-y-3">
      <h3 className="text-base font-medium">Log Sources</h3>
      <p className="text-sm text-muted-foreground">
        Select host log sources for each endpoint. Sources are off by default.
        Updated agents apply changes on their next run; disabling a source does
        not delete existing events.
      </p>
      {error && (
        <div role="alert" className="text-sm text-destructive">
          {error}{" "}
          {!endpoints && (
            <Button
              variant="outline"
              size="sm"
              onClick={() => void load()}
              disabled={loading}
            >
              Retry
            </Button>
          )}
        </div>
      )}
      {loading && (
        <p className="text-sm text-muted-foreground">
          Loading host log sources…
        </p>
      )}
      {endpoints && endpoints.length === 0 && (
        <p className="text-sm text-muted-foreground">
          No endpoints have reported OS log collection yet. Update and run the
          agent first.
        </p>
      )}
      <div className="max-h-64 space-y-3 overflow-y-auto">
        {endpoints?.map((endpoint) => {
          const sources =
            getLogSourceRecommendations(endpoint.os_type, endpoint.platform)?.sources.filter(
              (source) => source.collectedByAgent,
            ) ?? [];
          return (
            <div key={endpoint.id} className="space-y-2 rounded-lg border p-3">
              <p className="font-medium">
                {endpoint.hostname}{" "}
                <span className="text-xs text-muted-foreground">
                  · {endpoint.os_type}
                </span>
              </p>
              {endpoint.log_collection?.policy_version !== 1 && (
                <p className="text-sm text-amber-700">
                  Update this agent: older agents may still read and send
                  disabled sources.
                </p>
              )}
              {sources.length === 0 && (
                <p className="text-sm text-muted-foreground">
                  No supported sources for this OS.
                </p>
              )}
              {sources.map((source) => (
                <div
                  key={source.id}
                  className="flex items-center justify-between gap-3"
                >
                  <div>
                    <p className="text-sm">{source.name}</p>
                    <p className="text-xs text-muted-foreground">
                      {source.description}
                    </p>
                  </div>
                  <Switch
                    aria-label={`${endpoint.hostname}: ${source.name}`}
                    checked={endpoint.enabled_sources.includes(source.id)}
                    disabled={saving || loading}
                    onCheckedChange={(enabled) =>
                      void toggle(endpoint.id, source.id, enabled)
                    }
                  />
                </div>
              ))}
            </div>
          );
        })}
      </div>
    </section>
  );
}
