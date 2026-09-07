/**
 * 한국은행 ECOS Open API 클라이언트.
 *
 * 지금은 "기준금리" 한 시계열만 쓴다 — 정책대출 추천 화면에서 사용자가 대략적인 금리
 * 감을 잡을 수 있게 참고 정보로만 보여준다(대출 상품별 실제 금리는 여전히 각 기관
 * 공식 안내를 따라야 한다는 문구를 함께 붙인다).
 *
 * 통계표코드 722Y001(한국은행 기준금리 및 여수신금리), 항목코드 0101000(한국은행 기준금리),
 * 통계주기 M(월). ECOS는 인증키를 URL 경로 세그먼트로 받는다 — 재인코딩 문제는 없다
 * (data.go.kr 계열과 달리 %2B/%3D 같은 특수문자가 섞여있지 않은 키라 안전).
 */

const ECOS_BASE = "https://ecos.bok.or.kr/api/StatisticSearch";
const STAT_CODE = "722Y001";
const ITEM_CODE = "0101000";

interface EcosRow {
  TIME: string; // "YYYYMM"
  DATA_VALUE: string;
}
interface EcosResponse {
  StatisticSearch?: {
    row?: EcosRow[];
  };
  RESULT?: { CODE: string; MESSAGE: string };
}

export interface BaseRateInfo {
  yearMonth: string; // "YYYY-MM"
  ratePercent: number;
}

function yyyymm(date: Date): string {
  return `${date.getFullYear()}${String(date.getMonth() + 1).padStart(2, "0")}`;
}

/** 최근 12개월 구간을 조회해 그중 가장 최신 값을 돌려준다(기준금리는 자주 안 바뀌므로 조회창을 넉넉히 잡는다). */
export async function fetchLatestBaseRate(): Promise<BaseRateInfo | null> {
  const apiKey = process.env.ECOS_API_KEY;
  if (!apiKey) {
    throw new Error("서버에 ECOS_API_KEY가 설정되어 있지 않아요.");
  }
  const now = new Date();
  const start = new Date(now.getFullYear(), now.getMonth() - 12, 1);
  const endYm = yyyymm(now);
  const startYm = yyyymm(start);

  const url = `${ECOS_BASE}/${apiKey}/json/kr/1/50/${STAT_CODE}/M/${startYm}/${endYm}/${ITEM_CODE}`;
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`ECOS API 호출에 실패했어요 (HTTP ${res.status}).`);
  }
  const json = (await res.json()) as EcosResponse;
  const rows = json.StatisticSearch?.row ?? [];
  if (rows.length === 0) return null;

  const latest = rows.reduce((a, b) => (a.TIME > b.TIME ? a : b));
  const rate = Number(latest.DATA_VALUE);
  if (!Number.isFinite(rate)) return null;

  return {
    yearMonth: `${latest.TIME.slice(0, 4)}-${latest.TIME.slice(4, 6)}`,
    ratePercent: rate,
  };
}
