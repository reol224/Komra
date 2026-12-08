import { NextRequest, NextResponse } from 'next/server';
import DataIngestionService from '../../../lib/dataIngestionService';
import { createOrganizationClient, resolveOrganizationPrincipal, supabaseAdmin } from '@/lib/serverOrganization';

export async function POST(request: NextRequest) {
  try {
    const principal = await resolveOrganizationPrincipal(request);
    if (!principal) {
      return NextResponse.json({ success: false, error: 'Sign in to collect system data.' }, { status: 401 });
    }
    const { data: legacy, error } = await supabaseAdmin
      .from('legacy_data_organization').select('organization_id').eq('singleton', true).maybeSingle();
    if (error) throw error;
    if (principal.role !== 'admin' || principal.isDemo || legacy?.organization_id !== principal.organizationId) {
      return NextResponse.json({ success: false, error: 'Server collection is restricted to the legacy organization administrator.' }, { status: 403 });
    }
    const service = new DataIngestionService(createOrganizationClient(request), principal.organizationId);
    const result = await service.collectAndStoreSystemData();
    
    if (result.success) {
      return NextResponse.json({
        success: true,
        message: 'System data collected and stored successfully',
        data: {
          hostname: result.data?.endpoint.hostname,
          os_type: result.data?.endpoint.os_type,
          packages_count: result.data?.packages.length,
          last_scan: result.data?.last_scan
        }
      });
    } else {
      return NextResponse.json({
        success: false,
        error: result.error
      }, { status: 500 });
    }
  } catch (error) {
    return NextResponse.json({
      success: false,
      error: error instanceof Error ? error.message : 'Unknown error'
    }, { status: 500 });
  }
}

export async function GET(request: NextRequest) {
  try {
    const principal = await resolveOrganizationPrincipal(request);
    if (!principal) {
      return NextResponse.json({ success: false, error: 'Sign in to view system data.' }, { status: 401 });
    }
    const { searchParams } = new URL(request.url);
    const hostname = searchParams.get('hostname');
    
    const service = new DataIngestionService(createOrganizationClient(request), principal.organizationId);
    const data = await service.getStoredSystemData(hostname || undefined);
    
    return NextResponse.json({
      success: true,
      data
    });
  } catch (error) {
    return NextResponse.json({
      success: false,
      error: error instanceof Error ? error.message : 'Unknown error'
    }, { status: 500 });
  }
}