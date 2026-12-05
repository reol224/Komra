import { NextResponse } from 'next/server';

export async function POST() {
  return NextResponse.json(
    { error: 'Admin setup is temporarily unavailable while it is being secured.' },
    { status: 503 },
  );
}
