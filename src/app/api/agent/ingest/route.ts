import { NextRequest, NextResponse } from 'next/server';
import { createHash, timingSafeEqual } from 'node:crypto';
import { createClient } from '@supabase/supabase-js';
import { scanEndpointForKnownVulnerabilities } from '@/lib/vulnerabilityDetection';
import { parseAgentLogCollection } from '@/lib/endpointLogIngestion';
import { getLogSourceRecommendations } from '@/lib/logSourceRecommendations';

const supabase = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_KEY!
);

async function getAgentOrganization(request: NextRequest): Promise<string | null> {
  const key = request.headers.get('authorization')?.match(/^Bearer\s+(.+)$/i)?.[1];
  if (!key || key.length > 512) return null;
  const hash = createHash('sha256').update(key).digest();
  const legacyKey = process.env.KOMRA_AGENT_API_KEY;
  if (legacyKey) {
    const legacyHash = createHash('sha256').update(legacyKey).digest();
    if (timingSafeEqual(hash, legacyHash)) {
      const { data, error } = await supabase
        .from('legacy_data_organization')
        .select('organization_id')
        .eq('singleton', true)
        .maybeSingle();
      if (error) throw error;
      return data?.organization_id ?? null;
    }
  }
  const { data, error } = await supabase
    .from('agent_credentials')
    .select('organization_id')
    .eq('key_hash', hash.toString('hex'))
    .is('revoked_at', null)
    .maybeSingle();
  if (error) throw error;
  return data?.organization_id ?? null;
}

interface AgentData {
  endpoint: {
    hostname: string;
    ip_address: string;
    os_type: string;
    platform?: string;
    os_version: string;
    architecture: string;
    cpu_info: string;
    memory_total: number;
    resource_metrics?: {
      cpu_usage_percent: number | null;
      memory_usage_percent: number;
      memory_used_bytes: number;
      memory_total_bytes: number;
      disk_usage_percent: number | null;
      disk_used_bytes: number | null;
      disk_total_bytes: number | null;
    };
    disk_usage: any;
    network_interfaces: any[];
    running_services: string[];
    environment: string;
  };
  packages: Array<{
    name: string;
    version: string;
    vendor?: string;
    package_type: string;
    description?: string;
    installed_date?: string;
  }>;
  log_collection?: unknown;
  last_scan: string;
}

export async function POST(request: NextRequest) {
  try {
    const organizationId = await getAgentOrganization(request);
    if (!organizationId) {
      return NextResponse.json({
        success: false,
        error: 'Unauthorized: Invalid API key'
      }, { status: 401 });
    }

    const declaredLength = Number(request.headers.get('content-length'));
    if (Number.isFinite(declaredLength) && declaredLength > 10_000_000) {
      return NextResponse.json({ success: false, error: 'Agent payload is too large' }, { status: 413 });
    }
    const rawBody = await request.text();
    if (Buffer.byteLength(rawBody, 'utf8') > 10_000_000) {
      return NextResponse.json({ success: false, error: 'Agent payload is too large' }, { status: 413 });
    }

    let agentData: AgentData;
    try {
      agentData = JSON.parse(rawBody) as AgentData;
    } catch {
      return NextResponse.json({ success: false, error: 'Invalid JSON payload' }, { status: 400 });
    }

    if (
      !agentData ||
      typeof agentData !== 'object' ||
      !agentData.endpoint ||
      typeof agentData.endpoint !== 'object' ||
      typeof agentData.endpoint.hostname !== 'string' ||
      typeof agentData.endpoint.os_type !== 'string' ||
      (agentData.endpoint.platform !== undefined &&
        !['win32', 'linux', 'darwin'].includes(agentData.endpoint.platform)) ||
      !Array.isArray(agentData.endpoint.running_services) ||
      !Array.isArray(agentData.packages)
    ) {
      return NextResponse.json({
        success: false,
        error: 'Invalid data format: endpoint and packages are required'
      }, { status: 400 });
    }

    const logCollection = parseAgentLogCollection(agentData.log_collection);
    if (!logCollection) {
      return NextResponse.json({
        success: false,
        error: 'Invalid OS log collection payload'
      }, { status: 400 });
    }

    console.log(`📡 Received data from agent: ${agentData.endpoint.hostname}`);
    console.log(`   - OS: ${agentData.endpoint.os_type} ${agentData.endpoint.os_version}`);
    console.log(`   - Packages: ${agentData.packages.length}`);
    console.log(`   - Services: ${agentData.endpoint.running_services.length}`);

    const { data: existingEndpoint, error: existingEndpointError } = await supabase
      .from('endpoints')
      .select('metadata, os_type')
      .eq('organization_id', organizationId)
      .eq('hostname', agentData.endpoint.hostname)
      .maybeSingle();
    if (existingEndpointError) {
      throw new Error(`Failed to load endpoint metadata: ${existingEndpointError.message}`);
    }

    const existingMetadata = existingEndpoint?.metadata &&
      typeof existingEndpoint.metadata === 'object' &&
      !Array.isArray(existingEndpoint.metadata)
      ? existingEndpoint.metadata as Record<string, unknown>
      : {};

    const osFamily = getLogSourceRecommendations(agentData.endpoint.os_type)?.family;
    const previousFamily = getLogSourceRecommendations(existingEndpoint?.os_type, existingMetadata.platform)?.family;

    // Store endpoint data
    const endpointData = {
      organization_id: organizationId,
      hostname: agentData.endpoint.hostname,
      ip_address: agentData.endpoint.ip_address,
      os_type: agentData.endpoint.os_type,
      os_version: agentData.endpoint.os_version,
      environment: agentData.endpoint.environment,
      last_scan: agentData.last_scan,
      updated_at: new Date().toISOString(),
      status: 'healthy',
      metadata: {
        ...existingMetadata,
        collection_source: 'agent',
        platform: agentData.endpoint.platform ?? (
          (osFamily ? osFamily === previousFamily : existingEndpoint?.os_type === agentData.endpoint.os_type)
            ? existingMetadata.platform ?? null
            : null
        ),
        architecture: agentData.endpoint.architecture,
        cpu_info: agentData.endpoint.cpu_info,
        memory_total: agentData.endpoint.memory_total,
        resource_metrics: agentData.endpoint.resource_metrics ?? null,
        reported_package_count: agentData.packages.length,
        disk_usage: agentData.endpoint.disk_usage,
        network_interfaces: agentData.endpoint.network_interfaces,
        running_services: agentData.endpoint.running_services,
        ...(logCollection.collection ? { log_collection: logCollection.collection } : {}),
      }
    };

    const { data: endpoint, error: endpointError } = await supabase
      .from('endpoints')
      .upsert(endpointData, {
        onConflict: 'organization_id,hostname'
      })
      .select()
      .single();

    if (endpointError) {
      throw new Error(`Failed to store endpoint: ${endpointError.message}`);
    }

    console.log(`✅ Stored endpoint: ${endpoint.hostname}`);

    if (logCollection.events.length > 0) {
      const { error: logError } = await supabase.rpc('store_enabled_endpoint_logs', {
        p_endpoint_id: endpoint.id,
        p_events: logCollection.events,
      });
      if (logError) throw new Error(`Failed to store endpoint logs: ${logError.message}`);
    }

    // Store packages
    let packagesProcessed = 0;
    let packagesSkipped = 0;

    for (const pkg of agentData.packages) {
      try {
        // Insert or get the package
        const { data: packageData, error: packageError } = await supabase
          .from('packages')
          .upsert({
            organization_id: organizationId,
            name: pkg.name,
            version: pkg.version,
            vendor: pkg.vendor,
            package_type: pkg.package_type,
            description: pkg.description
          }, {
            onConflict: 'organization_id,name,version,package_type'
          })
          .select()
          .single();

        if (packageError) {
          console.warn(`⚠️  Skipped package ${pkg.name}: ${packageError.message}`);
          packagesSkipped++;
          continue;
        }

        // Link package to endpoint
        const { error: linkError } = await supabase
          .from('endpoint_packages')
          .upsert({
            organization_id: organizationId,
            endpoint_id: endpoint.id,
            package_id: packageData.id,
            installed_date: pkg.installed_date,
            status: 'installed'
          }, {
            onConflict: 'endpoint_id,package_id'
          });

        if (linkError) {
          console.warn(`⚠️  Failed to link package ${pkg.name}: ${linkError.message}`);
          packagesSkipped++;
        } else {
          packagesProcessed++;
        }
      } catch (pkgError) {
        console.warn(`⚠️  Error processing package ${pkg.name}:`, pkgError);
        packagesSkipped++;
      }
    }

    console.log(`📦 Processed ${packagesProcessed} packages (${packagesSkipped} skipped)`);
    const vulnerabilityScan = await scanEndpointForKnownVulnerabilities(
      supabase,
      endpoint.id,
      organizationId,
    );
    console.log(
      `🚨 Found ${vulnerabilityScan.matches} OSV matches across ${vulnerabilityScan.scannedPackages} supported packages`,
    );

    return NextResponse.json({
      success: true,
      message: 'Agent data ingested successfully',
      data: {
        endpoint_id: endpoint.id,
        hostname: endpoint.hostname,
        packages_processed: packagesProcessed,
        packages_skipped: packagesSkipped,
        vulnerability_matches: vulnerabilityScan.matches,
        vulnerability_packages_scanned: vulnerabilityScan.scannedPackages,
        unsupported_package_types: vulnerabilityScan.unsupportedPackages,
        last_scan: agentData.last_scan
      }
    });

  } catch (error) {
    console.error('❌ Error ingesting agent data:', error);
    return NextResponse.json({
      success: false,
      error: error instanceof Error ? error.message : 'Unknown error'
    }, { status: 500 });
  }
}

export async function GET(request: NextRequest) {
  const hostname = request.nextUrl.searchParams.get('hostname');
  if (hostname !== null) {
    try {
      const organizationId = await getAgentOrganization(request);
      if (!organizationId) {
        return NextResponse.json({ error: 'Unauthorized: Invalid API key' }, { status: 401 });
      }
      if (!hostname || hostname.length > 255) {
        return NextResponse.json({ error: 'Invalid hostname' }, { status: 400 });
      }
      const { data: endpoint, error: endpointError } = await supabase
        .from('endpoints').select('id').eq('organization_id', organizationId)
        .eq('hostname', hostname).maybeSingle();
      if (endpointError) throw endpointError;
      if (!endpoint) return NextResponse.json({ enabledSources: [] });
      const { data, error } = await supabase.from('endpoint_log_source_settings')
        .select('source').eq('endpoint_id', endpoint.id).eq('enabled', true);
      if (error) throw error;
      return NextResponse.json({ enabledSources: (data ?? []).map((row) => row.source) });
    } catch (error) {
      console.error('Failed to load endpoint log settings:', error);
      return NextResponse.json({ error: 'Failed to load log settings' }, { status: 500 });
    }
  }
  return NextResponse.json({
    success: true,
    message: 'Komra Agent Ingestion API',
    version: '1.0.0',
    endpoints: {
      POST: '/api/agent/ingest - Submit system data from remote agents'
    }
  });
}
