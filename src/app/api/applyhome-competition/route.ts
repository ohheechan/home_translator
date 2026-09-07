import { NextRequest, NextResponse } from "next/server";
import {
  fetchCompetitionRates,
  fetchSpecialSupplyStatus,
  fetchWinningScores,
} from "../../../server/applyhome-competition";

export const runtime = "nodejs";

export async function GET(req: NextRequest) {
  const { searchParams } = new URL(req.url);
  const houseManageNo = searchParams.get("houseManageNo") ?? "";
  const pblancNo = searchParams.get("pblancNo") ?? "";
  if (!houseManageNo || !pblancNo) {
    return NextResponse.json({ error: "houseManageNo, pblancNo가 필요해요." }, { status: 400 });
  }
  try {
    const [competition, scores, specialSupply] = await Promise.all([
      fetchCompetitionRates(houseManageNo, pblancNo).catch(() => []),
      fetchWinningScores(houseManageNo, pblancNo).catch(() => []),
      fetchSpecialSupplyStatus(houseManageNo, pblancNo).catch(() => []),
    ]);
    return NextResponse.json({ competition, scores, specialSupply });
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "경쟁률 정보를 가져오지 못했어요." },
      { status: 502 },
    );
  }
}
