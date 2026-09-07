import { NextResponse } from "next/server";
import { fetchLatestBaseRate } from "../../../server/ecos";

export const runtime = "nodejs";

export async function GET() {
  try {
    const rate = await fetchLatestBaseRate();
    return NextResponse.json({ rate });
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "기준금리 정보를 가져오지 못했어요." },
      { status: 502 },
    );
  }
}
