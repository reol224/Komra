export interface AuditLogWithSource {
  id: string;
  action: string;
  resource_type: string;
  resource_id?: string;
  timestamp: string;
  severity: 'low' | 'medium' | 'high' | 'critical';
  status: 'success' | 'failure' | 'warning';
  metadata?: Record<string, any>;
  details?: Record<string, any>;
  user_email?: string;
  source_type?: string;
}

export interface LogSourcePreference {
  type: string;
  enabled: boolean;
}

export const LOG_SOURCE_TYPES = [
  'application',
  'security',
  'network',
  'system',
  'windows',
  'linux',
  'database',
  'web',
] as const;
const LOG_SOURCE_TYPE_SET = new Set<string>(LOG_SOURCE_TYPES);

/**
 * Maps an audit action to a supported source using explicit source metadata,
 * then known action categories, and finally the existing action-name fallback.
 * @param action - The audit action name
 * @param metadata - Audit metadata, including optional source identifiers
 * @param sourceType - An explicit source type attached to the audit log
 * @returns The classified source type
 */
function getSourceTypeForAction(
  action: string,
  metadata?: Record<string, any>,
  sourceType?: string,
): string {
  const category = metadata?.action_category || '';
  const explicitSource = sourceType ?? metadata?.log_source_type ?? metadata?.source_type;
  if (typeof explicitSource === 'string' && LOG_SOURCE_TYPE_SET.has(explicitSource)) {
    return explicitSource;
  }

  const categoryToSourceMap: Record<string, string> = {
    authentication: 'security',
    user_administration: 'security',
    permission_management: 'security',
    session_management: 'security',
    security: 'security',
    threat_management: 'security',
    vulnerability_scanning: 'application',
    system_health: 'system',
    system_administration: 'system',
    incident_response: 'security',
    configuration_change: 'system',
    access_control: 'security',
    compliance: 'security',
    network: 'network',
    windows: 'windows',
    linux: 'linux',
    database: 'database',
    web: 'web',
  };

  if (category in categoryToSourceMap) {
    return categoryToSourceMap[category];
  }

  // Fallback detection based on action name
  if (action.includes('SECURITY') || action.includes('AUTH')) return 'security';
  if (action.includes('USER')) return 'security';
  if (action.includes('SYSTEM') || action.includes('HEALTH')) return 'system';
  if (action.includes('THREAT') || action.includes('VULNERABILITY'))
    return 'application';

  return 'application';
}

/**
 * Filters audit logs using the authenticated user's loaded category preferences.
 */
export function filterAuditLogsBySourcePreferences<T extends {
  action: string;
  metadata?: Record<string, unknown> | null;
  source_type?: string;
}>(
  logs: T[],
  preferences: LogSourcePreference[],
): T[] {
  const enabledSources = new Set(
    preferences.filter((preference) => preference.enabled).map((preference) => preference.type),
  );
  return logs.filter((log) =>
    enabledSources.has(getSourceTypeForAction(log.action, log.metadata ?? undefined, log.source_type)),
  );
}

/**
 * Aggregates audit logs by source type and returns count per type.
 * @param logs - The audit logs to count
 * @returns Record mapping source type to log count
 */
export function getAuditLogCountsBySource<T extends {
  action: string;
  metadata?: any;
  source_type?: string;
}>(
  logs: T[]
): Record<string, number> {
  const counts: Record<string, number> = {};

  logs.forEach((log) => {
    const sourceType = getSourceTypeForAction(log.action, log.metadata, log.source_type);
    counts[sourceType] = (counts[sourceType] || 0) + 1;
  });

  return counts;
}
