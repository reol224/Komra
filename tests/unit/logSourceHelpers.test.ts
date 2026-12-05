import { describe, expect, it } from 'vitest';
import {
  filterAuditLogsBySourcePreferences,
  getAuditLogCountsBySource,
  LOG_SOURCE_TYPES,
} from '@/lib/logSourceHelpers';

describe('log source helpers', () => {
  const logs = [
    { action: 'LOGIN', metadata: { action_category: 'authentication' } },
    { action: 'HEALTH_CHECK', metadata: { action_category: 'system_health' } },
    { action: 'SCAN', metadata: { action_category: 'vulnerability_scanning' } },
  ];

  it('filters audit events by enabled categories', () => {
    const preferences = LOG_SOURCE_TYPES.map((type) => ({
      type,
      enabled: type !== 'security',
    }));
    const filtered = filterAuditLogsBySourcePreferences(logs, preferences);
    expect(filtered).toEqual([logs[1], logs[2]]);
    expect(getAuditLogCountsBySource(filtered)).toEqual({ system: 1, application: 1 });
  });

  it('shows no events when all categories are disabled', () => {
    const preferences = LOG_SOURCE_TYPES.map((type) => ({ type, enabled: false }));
    expect(filterAuditLogsBySourcePreferences(logs, preferences)).toEqual([]);
  });

  it('treats an empty preference list as no enabled categories', () => {
    expect(filterAuditLogsBySourcePreferences(logs, [])).toEqual([]);
  });
});
