import { NextResponse } from 'next/server';

export async function GET() {
  return NextResponse.json(
    { error: 'Checkout status is unavailable until tenant-scoped checkout is enabled.' },
    { status: 503 },
  );
}
