/**
 * 국토교통부_아파트 전월세/매매 실거래가 API(RTMSDataSvcAptRent, RTMSDataSvcAptTrade) 클라이언트.
 *
 * 이 프로젝트 컨벤션대로 XML 파싱 라이브러리(cheerio 등)를 쓰지 않고, 응답이
 * <items><item>...</item>...</items> 형태로 단순해서 정규식으로 직접 태그를 뽑는다.
 *
 * 인증키는 DATA_GO_KR_SERVICE_KEY_MARKET을 쓴다 — applyhome.ts가 쓰는
 * DATA_GO_KR_SERVICE_KEY(청약홈 상세정보용, ApplyhomeInfoDetailSvc)와는 발급 주체가 다른
 * 별개 키라 서로 바꿔 쓸 수 없다(실측 확인: 기존 키로 이 API 호출 시 401). data.go.kr이
 * 발급하는 그대로(이미 URL-encode된 값, %2B/%2F/%3D%3D 포함)를 환경변수에 넣어야 하고,
 * URLSearchParams로 다시 encode하면 이중 인코딩되어 실패한다 — applyhome.ts와 동일한
 * 함정이라 여기서도 이 값만 쿼리스트링에 직접(re-encode 없이) 이어붙인다.
 */

const RENT_ENDPOINT = "https://apis.data.go.kr/1613000/RTMSDataSvcAptRent/getRTMSDataSvcAptRent";
const TRADE_ENDPOINT = "https://apis.data.go.kr/1613000/RTMSDataSvcAptTrade/getRTMSDataSvcAptTrade";

export interface AptRentDeal {
  aptName: string;
  dong: string;
  dealDate: string; // YYYY-MM-DD
  excluUseArea: number; // 전용면적(㎡)
  floor: number;
  deposit: number; // 보증금(만원)
  monthlyRent: number; // 월세(만원), 0이면 순수 전세
  buildYear: number;
}

export interface AptTradeDeal {
  aptName: string;
  dong: string;
  dealDate: string;
  excluUseArea: number;
  floor: number;
  dealAmount: number; // 거래금액(만원)
  buildYear: number;
}

export interface MarketSummary {
  dealYm: string;
  sampleCount: number;
  avgDepositManwon?: number;
  avgDealAmountManwon?: number;
}

function extractItems(xml: string): string[] {
  return xml.match(/<item>[\s\S]*?<\/item>/g) ?? [];
}

function tag(itemXml: string, name: string): string {
  const m = itemXml.match(new RegExp(`<${name}>([\\s\\S]*?)</${name}>`));
  return m ? m[1].trim() : "";
}

function toNumber(raw: string): number {
  const n = Number(raw.replace(/,/g, "").trim());
  return Number.isFinite(n) ? n : 0;
}

function formatDealDate(item: string): string {
  const year = tag(item, "dealYear");
  const month = tag(item, "dealMonth").padStart(2, "0");
  const day = tag(item, "dealDay").padStart(2, "0");
  return `${year}-${month}-${day}`;
}

async function fetchRtms(endpoint: string, lawdCd: string, dealYm: string): Promise<string> {
  const serviceKey = process.env.DATA_GO_KR_SERVICE_KEY_MARKET;
  if (!serviceKey) {
    throw new Error("서버에 DATA_GO_KR_SERVICE_KEY_MARKET이 설정되어 있지 않아요.");
  }
  const qs = new URLSearchParams({ LAWD_CD: lawdCd, DEAL_YMD: dealYm, numOfRows: "1000", pageNo: "1" });
  const url = `${endpoint}?${qs.toString()}&serviceKey=${serviceKey}`;
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`실거래가 API 호출에 실패했어요 (HTTP ${res.status}).`);
  }
  const xml = await res.text();
  const resultCode = tag(xml, "resultCode");
  if (resultCode && resultCode !== "000") {
    throw new Error(`실거래가 API 오류: ${tag(xml, "resultMsg") || "알 수 없는 오류"}`);
  }
  return xml;
}

export async function fetchAptRentDeals(lawdCd: string, dealYm: string): Promise<AptRentDeal[]> {
  const xml = await fetchRtms(RENT_ENDPOINT, lawdCd, dealYm);
  return extractItems(xml).map((item) => ({
    aptName: tag(item, "aptNm"),
    dong: tag(item, "umdNm"),
    dealDate: formatDealDate(item),
    excluUseArea: toNumber(tag(item, "excluUseAr")),
    floor: toNumber(tag(item, "floor")),
    deposit: toNumber(tag(item, "deposit")),
    monthlyRent: toNumber(tag(item, "monthlyRent")),
    buildYear: toNumber(tag(item, "buildYear")),
  }));
}

export async function fetchAptTradeDeals(lawdCd: string, dealYm: string): Promise<AptTradeDeal[]> {
  const xml = await fetchRtms(TRADE_ENDPOINT, lawdCd, dealYm);
  return extractItems(xml).map((item) => ({
    aptName: tag(item, "aptNm"),
    dong: tag(item, "umdNm"),
    dealDate: formatDealDate(item),
    excluUseArea: toNumber(tag(item, "excluUseAr")),
    floor: toNumber(tag(item, "floor")),
    dealAmount: toNumber(tag(item, "dealAmount")),
    buildYear: toNumber(tag(item, "buildYear")),
  }));
}

function yyyymm(date: Date): string {
  return `${date.getFullYear()}${String(date.getMonth() + 1).padStart(2, "0")}`;
}

/**
 * 실거래가 공개 데이터는 신고 지연 때문에 최근 1~2개월치가 비어있는 경우가 흔하다.
 * 이번 달부터 최대 4개월 전까지 거슬러 올라가며 표본이 있는 첫 달을 찾는다.
 */
export async function fetchLatestRentSummary(lawdCd: string): Promise<MarketSummary | null> {
  const now = new Date();
  for (let back = 0; back < 4; back++) {
    const d = new Date(now.getFullYear(), now.getMonth() - back, 1);
    const dealYm = yyyymm(d);
    const deals = await fetchAptRentDeals(lawdCd, dealYm).catch(() => []);
    const jeonseOnly = deals.filter((x) => x.monthlyRent === 0);
    if (jeonseOnly.length > 0) {
      const avg = Math.round(jeonseOnly.reduce((sum, x) => sum + x.deposit, 0) / jeonseOnly.length);
      return { dealYm, sampleCount: jeonseOnly.length, avgDepositManwon: avg };
    }
  }
  return null;
}

export async function fetchLatestTradeSummary(lawdCd: string): Promise<MarketSummary | null> {
  const now = new Date();
  for (let back = 0; back < 4; back++) {
    const d = new Date(now.getFullYear(), now.getMonth() - back, 1);
    const dealYm = yyyymm(d);
    const deals = await fetchAptTradeDeals(lawdCd, dealYm).catch(() => []);
    if (deals.length > 0) {
      const avg = Math.round(deals.reduce((sum, x) => sum + x.dealAmount, 0) / deals.length);
      return { dealYm, sampleCount: deals.length, avgDealAmountManwon: avg };
    }
  }
  return null;
}
