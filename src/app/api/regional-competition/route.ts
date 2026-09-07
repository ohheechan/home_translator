import { NextRequest, NextResponse } from "next/server";
import { getRecentCompetitionTrend } from "../../../data/regional-competition-rate";

export const runtime = "nodejs";

// 정적 데이터(868행, 한국부동산원 CSV)를 서버에서만 들고 있다가 필요한 지역/기간만
// 잘라 내려준다 — 클라이언트 번들에 CSV 전체를 실어보내지 않으려는 목적.
export async function GET(req: NextRequest) {
  const { searchParams } = new URL(req.url);
  const region = searchParams.get("region") ?? "서울";
  const months = Number(searchParams.get("months") ?? "6");
  const rows = getRecentCompetitionTrend(region, Number.isFinite(months) ? months : 6);
  return NextResponse.json({ region, rows });
}
