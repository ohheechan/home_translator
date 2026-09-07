/**
 * 통계청 KOSIS Open API 클라이언트 — 범용 조회 함수만 우선 준비해둔다.
 *
 * 이번 라운드에서는 화면에 아직 연결하지 않았다. 애초에 이 API가 맡아줬으면 했던 역할
 * (median-income-2026.ts의 "기준 중위소득"을 자동 갱신하는 것)이 사실 KOSIS 통계가 아니라
 * 보건복지부 고시값이라 KOSIS로는 대체할 수 없고, 그 대신 넣을 만한 지역 통계
 * (예: 자치구별 무주택가구 비율, 1인가구 비율 등)는 정확한 통계표 ID를 찾는 데 별도
 * 탐색이 더 필요해서다 — statisticsList.do가 검색어 기반 전문 검색이 아니라 카테고리
 * 트리 탐색 API라, 원하는 표를 찾으려면 KOSIS 사이트에서 직접 표를 찾아 tblId를 확인하는
 * 절차가 필요하다. 그래서 이번엔 키가 유효한지만 확인해두고(인구총조사 표로 실측 성공),
 * 클라이언트 골격만 만들어 다음 라운드에 표 ID가 정해지면 바로 붙일 수 있게 해둔다.
 */

const KOSIS_PARAM_ENDPOINT = "https://kosis.kr/openapi/Param/statisticsParameterData.do";

export interface KosisRow {
  PRD_DE: string; // 수록 시점(예: "2025")
  DT: string; // 값
  [key: string]: unknown;
}

export interface KosisQuery {
  orgId: string; // 기관코드(예: 통계청 "101")
  tblId: string; // 통계표 ID
  itmId: string; // 항목 ID(콤마로 여러 개 가능, 전체는 "ALL")
  objL1?: string; // 분류1(지역 등) 코드
  objL2?: string;
  prdSe?: "Y" | "M" | "Q"; // 수록주기
  startPrdDe: string;
  endPrdDe: string;
}

export async function fetchKosisData(query: KosisQuery): Promise<KosisRow[]> {
  const apiKey = process.env.KOSIS_API_KEY;
  if (!apiKey) {
    throw new Error("서버에 KOSIS_API_KEY가 설정되어 있지 않아요.");
  }
  const qs = new URLSearchParams({
    method: "getList",
    apiKey,
    format: "json",
    jsonVD: "Y",
    orgId: query.orgId,
    tblId: query.tblId,
    itmId: query.itmId,
    objL1: query.objL1 ?? "",
    objL2: query.objL2 ?? "",
    prdSe: query.prdSe ?? "Y",
    startPrdDe: query.startPrdDe,
    endPrdDe: query.endPrdDe,
  });
  const url = `${KOSIS_PARAM_ENDPOINT}?${qs.toString()}`;
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`KOSIS API 호출에 실패했어요 (HTTP ${res.status}).`);
  }
  const json = await res.json();
  if (!Array.isArray(json)) {
    const msg = (json as { errMsg?: string })?.errMsg ?? "알 수 없는 응답 형식이에요.";
    throw new Error(`KOSIS API 오류: ${msg}`);
  }
  return json as KosisRow[];
}
