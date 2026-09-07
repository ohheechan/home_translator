/**
 * 한국부동산원_청약홈 청약접수 경쟁률 및 특별공급 신청현황 조회 서비스(data.go.kr, odcloud
 * stage 36148) 클라이언트.
 *
 * applyhome.ts가 쓰는 서비스(ApplyhomeInfoDetailSvc — 공고 목록/원문 링크용)와는 완전히
 * 별개의 odcloud 서비스라 인증키도 다르다 — DATA_GO_KR_SERVICE_KEY_MARKET을 쓴다(실거래가
 * API rtms.ts와 키를 공유한다. 실측 확인: 기존 DATA_GO_KR_SERVICE_KEY로 이 서비스 호출 시
 * 401, 즉 서로 바꿔 쓸 수 없는 별개 키).
 *
 * Swagger: https://infuser.odcloud.kr/api/stages/36148/api-docs
 * 조회에는 청약홈 공고 목록 API(applyhome.ts)가 이미 주는 houseManageNo/pblancNo를 그대로
 * 쓴다 — 그래서 이 API는 "청약홈 탭 공고를 펼쳤을 때 보여줄 참고 데이터"로 붙이기 가장
 * 자연스럽다.
 */

const BASE = "https://api.odcloud.kr/api/ApplyhomeInfoCmpetRtSvc/v1";

interface OdcloudResponse {
  data: Record<string, unknown>[];
}

async function fetchCmpetOdcloud(
  path: string,
  houseManageNo: string,
  pblancNo: string,
): Promise<Record<string, unknown>[]> {
  const serviceKey = process.env.DATA_GO_KR_SERVICE_KEY_MARKET;
  if (!serviceKey) {
    throw new Error("서버에 DATA_GO_KR_SERVICE_KEY_MARKET이 설정되어 있지 않아요.");
  }
  const qs = new URLSearchParams({
    page: "1",
    perPage: "200",
    "cond[HOUSE_MANAGE_NO::EQ]": houseManageNo,
    "cond[PBLANC_NO::EQ]": pblancNo,
  });
  const url = `${BASE}/${path}?${qs.toString()}&serviceKey=${serviceKey}`;
  const res = await fetch(url, { headers: { Accept: "application/json" } });
  if (!res.ok) {
    throw new Error(`청약홈 경쟁률 API 호출에 실패했어요 (HTTP ${res.status}).`);
  }
  const json = (await res.json()) as OdcloudResponse;
  return json.data ?? [];
}

function str(row: Record<string, unknown>, key: string): string {
  const v = row[key];
  return v == null ? "" : String(v);
}
function num(row: Record<string, unknown>, key: string): number {
  const v = row[key];
  if (typeof v === "number") return v;
  const n = Number(String(v ?? "").replace(/,/g, ""));
  return Number.isFinite(n) ? n : 0;
}

export interface CompetitionRow {
  houseType: string;
  rank: number; // 1 또는 2순위
  resideArea: string; // 해당지역/기타지역/기타경기
  supplyCount: number;
  applyCount: number;
  competitionRate: string; // 원문 그대로("-"가 오는 경우가 있어 숫자로 강제 변환하지 않는다)
}

export async function fetchCompetitionRates(houseManageNo: string, pblancNo: string): Promise<CompetitionRow[]> {
  const rows = await fetchCmpetOdcloud("getAPTLttotPblancCmpet", houseManageNo, pblancNo);
  return rows.map((row) => ({
    houseType: str(row, "HOUSE_TY"),
    rank: num(row, "SUBSCRPT_RANK_CODE"),
    resideArea: str(row, "RESIDE_SENM"),
    supplyCount: num(row, "SUPLY_HSHLDCO"),
    applyCount: num(row, "REQ_CNT"),
    competitionRate: str(row, "CMPET_RATE"),
  }));
}

export interface WinningScoreRow {
  houseType: string;
  resideArea: string;
  lowestScore: string;
  topScore: string;
  avgScore: string;
}

export async function fetchWinningScores(houseManageNo: string, pblancNo: string): Promise<WinningScoreRow[]> {
  const rows = await fetchCmpetOdcloud("getAptLttotPblancScore", houseManageNo, pblancNo);
  return rows.map((row) => ({
    houseType: str(row, "HOUSE_TY"),
    resideArea: str(row, "RESIDE_SENM"),
    lowestScore: str(row, "LWET_SCORE"),
    topScore: str(row, "TOP_SCORE"),
    avgScore: str(row, "AVRG_SCORE"),
  }));
}

export interface SpecialSupplyRow {
  houseType: string;
  category: string;
  supplyCount: number;
}

const SPECIAL_SUPPLY_CATEGORIES: { key: string; label: string }[] = [
  { key: "MNYCH_HSHLDCO", label: "다자녀" },
  { key: "NWWDS_NMTW_HSHLDCO", label: "신혼부부" },
  { key: "LFE_FRST_HSHLDCO", label: "생애최초" },
  { key: "YGMN_HSHLDCO", label: "청년" },
  { key: "OLD_PARNTS_SUPORT_HSHLDCO", label: "노부모" },
  { key: "NWBB_NWBBSHR_HSHLDCO", label: "신생아" },
  { key: "INSTT_RECOMEND_HSHLDCO", label: "기관추천" },
  { key: "TRANSR_INSTT_ENFSN_HSHLDCO", label: "이전기관" },
];

export async function fetchSpecialSupplyStatus(houseManageNo: string, pblancNo: string): Promise<SpecialSupplyRow[]> {
  const rows = await fetchCmpetOdcloud("getAPTSpsplyReqstStus", houseManageNo, pblancNo);
  const out: SpecialSupplyRow[] = [];
  for (const row of rows) {
    const houseType = str(row, "HOUSE_TY");
    for (const c of SPECIAL_SUPPLY_CATEGORIES) {
      const count = num(row, c.key);
      if (count > 0) out.push({ houseType, category: c.label, supplyCount: count });
    }
  }
  return out;
}
