import { NextRequest, NextResponse } from 'next/server';
import { LOG_SOURCE_TYPES } from '@/lib/logSourceHelpers';
import { resolveOrganizationPrincipal, supabaseAdmin } from '@/lib/serverOrganization';

const VALID_SOURCE_TYPES = LOG_SOURCE_TYPES;

type SourceType = (typeof VALID_SOURCE_TYPES)[number];

export interface LogSourcePreference {
  type: SourceType;
  enabled: boolean;
}

export interface CustomLogSource {
  id: string;
  name: string;
  type: SourceType;
  enabled: boolean;
}

export interface LogSourcesResponse {
  preferences: LogSourcePreference[];
  customSources: CustomLogSource[];
}

type AuthenticatedClient = typeof supabaseAdmin;

/** Resolves a valid bearer session or, only without a bearer header, a demo cookie. */
async function getAuthenticatedContext(
  request: NextRequest,
): Promise<{ userId: string; client: AuthenticatedClient } | null> {
  const principal = await resolveOrganizationPrincipal(request);
  return principal ? { userId: principal.userId, client: supabaseAdmin } : null;
}

/** Returns saved log-source preferences for the verified user. */
export async function GET(request: NextRequest): Promise<NextResponse> {
  try {
    const context = await getAuthenticatedContext(request);
    if (!context) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    const { userId, client } = context;

    const [{ data: preferences, error: prefError }, { data: customSources, error: customError }] =
      await Promise.all([
        client
          .from('user_log_source_preferences')
          .select('log_source_type, enabled')
          .eq('user_id', userId),
        client
          .from('user_custom_log_sources')
          .select('id, name, source_type, enabled')
          .eq('user_id', userId),
      ]);

    if (prefError || customError) {
      throw new Error(
        `Database error: ${prefError?.message || customError?.message}`
      );
    }

    // Create a map of stored preferences for quick lookup
    const prefMap = new Map(
      (preferences || []).map((p) => [p.log_source_type as SourceType, p.enabled])
    );

    // Return all valid source types with their enabled status from database, or default to true
    const allPreferences = VALID_SOURCE_TYPES.map((type) => ({
      type,
      enabled: prefMap.has(type) ? prefMap.get(type)! : true,
    }));

    const response: LogSourcesResponse = {
      preferences: allPreferences,
      customSources: (customSources || []).map((c) => ({
        id: c.id,
        name: c.name,
        type: c.source_type as SourceType,
        enabled: c.enabled,
      })),
    };

    return NextResponse.json(response);
  } catch (error) {
    console.error('Error fetching log sources:', error);
    return NextResponse.json(
      { error: 'Failed to fetch log source preferences' },
      { status: 500 }
    );
  }
}

/** Validates and persists a log-source settings action for the verified user. */
export async function POST(request: NextRequest): Promise<NextResponse> {
  try {
    const context = await getAuthenticatedContext(request);
    if (!context) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    const { userId, client } = context;

    let body: unknown;
    try {
      body = await request.json();
    } catch (error) {
      return NextResponse.json(
        { error: 'Invalid JSON in request body' },
        { status: 400 }
      );
    }

    if (!body || typeof body !== 'object') {
      return NextResponse.json(
        { error: 'Request body must be an object' },
        { status: 400 }
      );
    }

    const { action, preferences, source } = body as Record<string, unknown>;

    // Validate action
    const validActions = [
      'update-preference',
      'add-source',
      'update-source',
      'remove-source',
    ];
    if (!validActions.includes(String(action))) {
      return NextResponse.json(
        { error: 'Invalid action' },
        { status: 400 }
      );
    }

    if (action === 'update-preference') {
      if (!Array.isArray(preferences)) {
        return NextResponse.json(
          { error: 'preferences must be an array' },
          { status: 400 }
        );
      }

      // Validate each preference
      for (const pref of preferences) {
        if (!pref || typeof pref !== 'object') {
          return NextResponse.json(
            { error: 'Each preference must be an object' },
            { status: 400 }
          );
        }
        if (!VALID_SOURCE_TYPES.includes((pref as any).type)) {
          return NextResponse.json(
            { error: `Invalid source type: ${(pref as any).type}` },
            { status: 400 }
          );
        }
        if (typeof (pref as any).enabled !== 'boolean') {
          return NextResponse.json(
            { error: 'enabled must be a boolean' },
            { status: 400 }
          );
        }
      }

      const updates = (preferences as Array<{ type: SourceType; enabled: boolean }>).map((pref) => ({
        user_id: userId,
        log_source_type: pref.type,
        enabled: pref.enabled,
        updated_at: new Date().toISOString(),
      }));

      const { error } = await client
        .from('user_log_source_preferences')
        .upsert(updates, { onConflict: 'user_id,log_source_type' });

      if (error) throw error;

      return NextResponse.json({ success: true });
    }

    if (action === 'add-source' || action === 'update-source' || action === 'remove-source') {
      if (!source || typeof source !== 'object') {
        return NextResponse.json(
          { error: 'source must be an object' },
          { status: 400 }
        );
      }

      const sourceObj = source as Record<string, unknown>;

      // Common validation for add and update
      if (action === 'add-source' || action === 'update-source') {
        const sourceTypeStr = String(sourceObj.type);
        if (!VALID_SOURCE_TYPES.includes(sourceTypeStr as SourceType)) {
          return NextResponse.json(
            { error: `Invalid source type: ${sourceTypeStr}` },
            { status: 400 }
          );
        }
        if (typeof sourceObj.name !== 'string' || sourceObj.name.trim().length === 0) {
          return NextResponse.json(
            { error: 'source name must be a non-empty string' },
            { status: 400 }
          );
        }
        if (typeof sourceObj.enabled !== 'boolean') {
          return NextResponse.json(
            { error: 'enabled must be a boolean' },
            { status: 400 }
          );
        }
      }

      if (action === 'add-source') {
        const sourceType = String(sourceObj.type) as SourceType;

        const { error } = await client
          .from('user_custom_log_sources')
          .insert({
            user_id: userId,
            name: String(sourceObj.name),
            source_type: sourceType,
            enabled: Boolean(sourceObj.enabled),
          });

        if (error) throw error;

        return NextResponse.json({ success: true });
      }

      if (action === 'update-source') {
        if (typeof sourceObj.id !== 'string' || sourceObj.id.length === 0) {
          return NextResponse.json(
            { error: 'source id must be a non-empty string' },
            { status: 400 }
          );
        }

        const sourceType = String(sourceObj.type) as SourceType;

        const { error } = await client
          .from('user_custom_log_sources')
          .update({
            name: String(sourceObj.name),
            source_type: sourceType,
            enabled: Boolean(sourceObj.enabled),
            updated_at: new Date().toISOString(),
          })
          .eq('id', sourceObj.id)
          .eq('user_id', userId);

        if (error) throw error;

        return NextResponse.json({ success: true });
      }

      if (action === 'remove-source') {
        if (typeof sourceObj.id !== 'string' || sourceObj.id.length === 0) {
          return NextResponse.json(
            { error: 'source id must be a non-empty string' },
            { status: 400 }
          );
        }

        const { error } = await client
          .from('user_custom_log_sources')
          .delete()
          .eq('id', sourceObj.id)
          .eq('user_id', userId);

        if (error) throw error;

        return NextResponse.json({ success: true });
      }
    }

    return NextResponse.json(
      { error: 'Invalid action' },
      { status: 400 }
    );
  } catch (error) {
    console.error('Error updating log sources:', error);
    return NextResponse.json(
      { error: 'Failed to update log source preferences' },
      { status: 500 }
    );
  }
}
