import { NextResponse } from 'next/server';
import { fetchBoardImageRaw } from '@/lib/bot-api';

export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    const { contentType, buffer } = await fetchBoardImageRaw();
    return new NextResponse(buffer, {
      status: 200,
      headers: {
        'Content-Type': contentType,
        'Cache-Control': 'public, max-age=15, stale-while-revalidate=30',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  } catch {
    return NextResponse.json({ error: 'BOARD_UNAVAILABLE' }, { status: 503 });
  }
}
