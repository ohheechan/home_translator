import { allText, type PdfExtraction } from "./types";

/**
 * 어떤 공고문이든(기관·지역 불문) AI 분석 화면이 뜨기 전에 먼저 보여줄, 구조를 몰라도
 * 범용 패턴만으로 안전하게 뽑을 수 있는 정보만 최선껏 추출한다. 자격판정·배점처럼
 * 표 구조를 이해해야 하는 값은 여기서 절대 다루지 않는다(그건 AI가 app/api/diagnose에서
 * 공고문 원문 전체를 읽고 판단) — 못 찾으면 그 필드는 그냥 undefined로 비워둔다
 * (추측 금지, 프로젝트 전체 원칙과 동일).
 */
export interface GenericDocumentMetadata {
  title?: string;
  agencyGuess?: string;
  noticeDate?: string;
  contactPhones: string[];
  addressHints: string[];
}

const AGENCY_KEYWORDS: Array<{ pattern: RegExp; label: string }> = [
  { pattern: /서울주택도시공사|SH\s*공사|SH공사/, label: "서울주택도시공사(SH)" },
  { pattern: /한국토지주택공사|LH\s*공사|LH공사/, label: "한국토지주택공사(LH)" },
  { pattern: /경기주택도시공사|GH\s*공사/, label: "경기주택도시공사(GH)" },
  { pattern: /인천도시공사/, label: "인천도시공사" },
  { pattern: /부산도시공사/, label: "부산도시공사" },
  { pattern: /대구도시공사/, label: "대구도시공사" },
];

/** 문서 첫 페이지에서 가장 그럴듯한 "제목"을 찾는다 — 완벽할 필요 없음, 못 찾으면 undefined. */
function guessTitle(pdf: PdfExtraction): string | undefined {
  const firstPage = pdf.pages[0];
  if (!firstPage) return undefined;
  const lines = firstPage.text
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
  // "공고" 또는 "모집"이 들어간 첫 줄을 제목으로 추정(공고문 표지 관례).
  const candidate = lines.find((l) => /공고|모집/.test(l) && l.length >= 6 && l.length <= 80);
  return candidate;
}

function guessAgency(text: string): string | undefined {
  for (const { pattern, label } of AGENCY_KEYWORDS) {
    if (pattern.test(text)) return label;
  }
  return undefined;
}

/** "공고일은 2026.1.1." 류의 표현이 없는 새 서식 대비, 조금 더 느슨한 날짜 패턴. */
function guessNoticeDate(text: string): string | undefined {
  const patterns = [
    /공고일\s*[:：]?\s*(\d{4})[.\-년]\s*(\d{1,2})[.\-월]\s*(\d{1,2})/,
    /공고\s*(\d{4})[.\-]\s*(\d{1,2})[.\-]\s*(\d{1,2})/,
  ];
  for (const p of patterns) {
    const m = text.match(p);
    if (m) {
      const [, y, mo, d] = m;
      return `${y}-${mo.padStart(2, "0")}-${d.padStart(2, "0")}`;
    }
  }
  return undefined;
}

function guessPhones(text: string): string[] {
  const matches = text.match(/0\d{1,2}-\d{3,4}-\d{4}/g) ?? [];
  return [...new Set(matches)].slice(0, 5);
}

/** "OO시/도 OO구/시/군(·동)" 패턴 — 정확한 지번 주소는 못 뽑아도 대략적인 위치
 *  힌트는 준다. 서울 외 지역 공고문도 다룰 수 있도록 전국 시·도 단위로 넓혔다. */
function guessAddressHints(text: string): string[] {
  const sido = "서울특별시|부산광역시|대구광역시|인천광역시|광주광역시|대전광역시|울산광역시|세종특별자치시|경기도|강원특별자치도|충청북도|충청남도|전북특별자치도|전라남도|경상북도|경상남도|제주특별자치도";
  const pattern = new RegExp(`(?:${sido})\\s*[가-힣]{2,5}(?:구|시|군)(\\s*[가-힣0-9]{1,10}(?:동|읍|면))?`, "g");
  const matches = text.match(pattern) ?? [];
  return [...new Set(matches)].slice(0, 5);
}

export function extractGenericMetadata(pdf: PdfExtraction): GenericDocumentMetadata {
  const text = allText(pdf);
  return {
    title: guessTitle(pdf),
    agencyGuess: guessAgency(text),
    noticeDate: guessNoticeDate(text),
    contactPhones: guessPhones(text),
    addressHints: guessAddressHints(text),
  };
}
