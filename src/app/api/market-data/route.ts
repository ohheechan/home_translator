import { NextRequest, NextResponse } from "next/server";
import { lawdCodeForSeoulDistrict } from "../../../data/lawd-codes";
import { fetchLatestRentSummary, fetchLatestTradeSummary } from "../../../server/rtms";

export const runtime = "nodejs";

// 사용자가 고른 자치구의 최근 아파트 전월세/매매 실거래가 요약을 함께 내려준다 —
// SH 장기전세 같은 공공임대의 보증금이 "시세 대비 얼마나 저렴한지" 감을 잡는 참고 정보용.
export async function GET(req: NextRequest) {
  const { searchParams } = new URL(req.url);
  const district = searchParams.get("district") ?? "";
  const lawdCd = lawdCodeForSeoulDistrict(district);
  if (!lawdCd) {
    return NextResponse.json({ error: "서울 자치구만 지원해요." }, { status: 400 });
  }
  try {
    const [rent, trade] = await Promise.all([
      fetchLatestRentSummary(lawdCd).catch(() => null),
      fetchLatestTradeSummary(lawdCd).catch(() => null),
    ]);
    return NextResponse.json({ district, rent, trade });
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "시세 정보를 가져오지 못했어요." },
      { status: 502 },
    );
  }
}
