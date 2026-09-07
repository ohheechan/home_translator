import type { HousingProgram, RuleCondition, ScoreItem, ScoreRubric, ScoreTier } from "../types/program";
import { allText, findPage, type PdfExtraction, type ParseWarnings } from "./types";

/**
 * Tier A 규칙기반 파서 — "청약홈 APT"(청약홈에 올라오는 민영주택 APT 공고문) 전용.
 * docs/mod02-applyhome-apt-format.md 참고. SH 장기전세(src/parser/sh-jangi-jeonse.ts)와
 * 같은 설계 원칙을 따른다: 페이지 번호가 아니라 섹션 제목/문장 앵커로 찾고, 못 찾거나
 * 애매하면 절대 추측하지 않고 warnings에 적은 뒤 그 필드는 비우거나 custom(needs-review)
 * 조건으로 남긴다.
 *
 * ⚠️ 확보한 실물 샘플이 "정식 공고" 1건(브라운스톤 월곡 센트럴) + "무순위(사후) 공고" 1건
 * (대방역 여의도 더로드캐슬) 총 2건뿐이다. SH는 49·50·51차 3개 회차를 비교해 "서식이
 * 회차마다 안 바뀐다"는 확신을 얻고 파서를 짰지만, 이번엔 애초에 "같은 유형의 서로 다른
 * 회차"가 아니라 "서로 다른 시행사의 공고문"이라 비교 대상 자체가 다르다. 이 파서가 다루는
 * 구조(섹션 번호 체계, 표 헤더 문구, 가점표 등)가 다른 시행사 공고문에서도 그대로인지는
 * 아직 검증되지 않았다 — 확인된 것과 가정인 것을 구분해 warnings/note에 남긴다.
 */

// ── 서브타입 판별 ────────────────────────────────────────────────

export type ApplyhomeSubtype = "full-notice" | "musuni-notice" | "unknown";

/**
 * "정식 공고"(특별공급+일반공급)인지 "무순위(사후) 공고"(단순 자격만)인지 판별한다.
 * 실측: 무순위(사후) 공고는 표지 제목 줄에 항상 "무순위(사후)"라는 문구가 그대로
 * 박혀 있다(대방역 여의도 더로드캐슬 1쪽 "무순위(사후)(5차) 입주자모집공고"). 정식
 * 공고는 "4-1 기관추천 특별공급" 같은 하위 번호 섹션과 "가점항목" 배점표가 있다.
 * 둘 다 아니면 이 파서가 아는 서식이 아니라는 뜻이므로 "unknown"으로 두고 호출부가
 * Tier C(메타데이터만)로 처리하게 한다 — 억지로 끼워 맞추지 않는다.
 */
export function detectApplyhomeSubtype(pdf: PdfExtraction): ApplyhomeSubtype {
  const titleLine = pdf.pages[0]?.text.split("\n").find((l) => /입주자모집공고/.test(l));
  if (titleLine && /무순위/.test(titleLine)) return "musuni-notice";

  const text = allText(pdf);
  if (/4-1\s*기관추천\s*특별공급/.test(text) && /가점항목/.test(text)) return "full-notice";

  return "unknown";
}

// ── 공통 유틸 ────────────────────────────────────────────────────

/**
 * 문의처 전화번호를 찾는다. 실측: "0\d{1,3}-\d{3,4}-\d{4}" 같은 범용 전화번호
 * 정규식은 계좌번호("수협은행 1010-2820-1476")나 인허가 문서번호("제0129
 * 2026-101-0004700호")를 전화번호로 잘못 잡는다(브라운스톤 월곡 센트럴 실측 —
 * 앞자리 "1"을 건너뛰고 "0"부터 매칭해버림). 대신 "(분양문의)"/"분양 문의"/"☎"처럼
 * 실제로 문의처를 가리키는 표시 옆의 숫자만 신뢰한다. 대표번호(1577/1588/1599/
 * 1877류)는 "0"으로 시작하지 않아 지역번호 패턴과 별도로 허용한다.
 */
function extractContactPhones(text: string): string[] {
  const phones = new Set<string>();
  const numRe = /(0\d{1,3}-\d{3,4}-\d{4}|1\d{3}-\d{4})/;
  const markerPatterns = [/\(분양문의\)\s*([\d-]{7,15})/g, /분양\s*문의\s*[:：]?\s*([\d-]{7,15})/g, /☎\s*([\d-]{7,15})/g];
  for (const re of markerPatterns) {
    for (const m of text.matchAll(re)) {
      if (numRe.test(m[1])) phones.add(m[1]);
    }
  }
  return [...phones];
}

// ── 공급대상 표(주택형별 세대수) ────────────────────────────────────

export interface ApplyhomeSupplyUnit {
  unitTypeNo: string; // 표의 일련번호(예: "01")
  modelCode: string; // 공고상 주택형 표기(예: "059.9442A")
  compactLabel: string; // 약식표기(예: "59A")
  exclusiveAreaM2?: number;
  totalUnits: number;
  /** 특별공급 유형명 → 세대수. "정식 공고"에만 존재(무순위 공고엔 특별공급이 없음). */
  specialSupplyUnitsByCategory?: Record<string, number>;
  generalSupplyUnits?: number;
}

/** 헤더 셀 텍스트(줄바꿈 포함)에서 공백을 제거하고 정규식을 매칭한다. */
function normCell(cell: string | null): string {
  return (cell ?? "").replace(/\s+/g, "");
}

function findColIdx(row: (string | null)[], re: RegExp): number {
  return row.findIndex((c) => c != null && re.test(normCell(c)));
}

/** "-" 또는 빈칸은 0, 숫자문자열(콤마 포함)은 정수로. 못 읽으면 undefined. */
function parseUnitCount(cell: string | null): number | undefined {
  if (cell == null) return undefined;
  const t = cell.trim();
  if (t === "" || t === "-") return 0;
  const n = parseInt(t.replace(/,/g, ""), 10);
  return Number.isNaN(n) ? undefined : n;
}

/**
 * "정식 공고"의 공급대상 표(주택형별 세대수/전용면적/특별공급유형별세대수/일반공급세대수)를
 * 찾아 구조화한다. 표 헤더가 "주택관리번호"+"약식표기"+"총공급세대수"+"특별공급세대수"+
 * "일반공급세대수" 문구를 모두 가진 표를 앵커로 삼는다(브라운스톤 월곡 센트럴 6쪽 실측).
 * 열 순서 자체는 헤더 텍스트로 동적으로 찾으므로 회사마다 열 순서가 달라도 어느 정도
 * 견딜 수 있지만, "총공급세대수"~"일반공급세대수" 구간을 통째로 특별공급 유형별 세대수로
 * 가정하는 부분은 이번 샘플 1건에서만 확인된 구조라 다른 문서에서 어긋날 수 있다.
 */
export function parseSupplyUnits(pdf: PdfExtraction, warnings: ParseWarnings): ApplyhomeSupplyUnit[] {
  let headerInfo:
    | {
        page: number;
        table: (string | null)[][];
        headerRowIdx: number;
        subHeaderRowIdx: number;
        modelNoIdx: number;
        modelCodeIdx: number;
        compactIdx: number;
        areaIdx: number;
        totalIdx: number;
        specialStartIdx: number;
        generalIdx: number;
      }
    | undefined;

  for (const page of pdf.pages) {
    for (const table of page.tables) {
      const headerRowIdx = table.findIndex(
        (row) => findColIdx(row, /^주택관리번호$/) >= 0 && findColIdx(row, /^약식표기$/) >= 0,
      );
      if (headerRowIdx < 0) continue;
      const row0 = table[headerRowIdx];
      const row1 = table[headerRowIdx + 1] ?? [];
      const modelNoIdx = findColIdx(row0, /^모델$/);
      const modelCodeIdx = findColIdx(row0, /주택형/);
      const compactIdx = findColIdx(row0, /^약식표기$/);
      const totalIdx = findColIdx(row0, /^총공급세대수$/);
      const specialStartIdx = findColIdx(row0, /^특별공급세대수$/);
      const generalIdx = findColIdx(row0, /^일반공급세대수$/);
      const areaIdx = findColIdx(row1, /^주거전용면적$/);
      if ([modelNoIdx, modelCodeIdx, compactIdx, totalIdx, specialStartIdx, generalIdx].some((i) => i < 0)) {
        continue;
      }
      headerInfo = {
        page: page.pageNumber,
        table,
        headerRowIdx,
        subHeaderRowIdx: headerRowIdx + 1,
        modelNoIdx,
        modelCodeIdx,
        compactIdx,
        areaIdx,
        totalIdx,
        specialStartIdx,
        generalIdx,
      };
      break;
    }
    if (headerInfo) break;
  }

  if (!headerInfo) {
    warnings.push("공급대상 표(주택형별 세대수)를 찾지 못함 — 표 헤더 문구(주택관리번호/약식표기/총공급세대수 등)가 이 문서에서 다를 수 있음");
    return [];
  }
  if (headerInfo.areaIdx < 0) {
    warnings.push("공급대상 표에서 '주거전용면적' 열을 찾지 못해 전용면적 없이 세대수만 추출됨");
  }

  // 특별공급 유형별 세대수 열: specialStartIdx ~ generalIdx-1 구간을 서브헤더행(row1)의
  // 라벨로 읽는다. 마지막 열은 보통 "계"(특별공급 합계)라 카테고리 딕셔너리에서 제외한다.
  const subRow = headerInfo.table[headerInfo.subHeaderRowIdx] ?? [];
  const categoryCols: { idx: number; label: string }[] = [];
  for (let i = headerInfo.specialStartIdx; i < headerInfo.generalIdx; i++) {
    const label = normCell(subRow[i] ?? headerInfo.table[headerInfo.headerRowIdx][i]);
    if (!label) continue;
    if (label === "계") continue; // 특별공급 합계 열은 카테고리가 아님
    categoryCols.push({ idx: i, label });
  }
  if (categoryCols.length === 0) {
    warnings.push("공급대상 표에서 특별공급 유형별 열 라벨(기관추천/다자녀가구 등)을 읽지 못함");
  }

  const units: ApplyhomeSupplyUnit[] = [];
  const dataRows = headerInfo.table.slice(headerInfo.subHeaderRowIdx + 1);
  let sumTotalUnits = 0;
  let declaredTotal: number | undefined;

  for (const row of dataRows) {
    const modelNoCell = row[headerInfo.modelNoIdx];
    if (modelNoCell != null && /^합\s*계$/.test(modelNoCell.trim())) {
      declaredTotal = parseUnitCount(row[headerInfo.totalIdx]);
      continue;
    }
    const modelCode = row[headerInfo.modelCodeIdx];
    const compact = row[headerInfo.compactIdx];
    const totalUnits = parseUnitCount(row[headerInfo.totalIdx]);
    if (!modelNoCell || !modelCode || !compact || totalUnits == null) {
      // 빈 줄이거나 셀이 병합되어 이번 행엔 데이터가 없는 경우 — 조용히 건너뜀(에러 아님)
      continue;
    }
    const specialSupplyUnitsByCategory: Record<string, number> = {};
    for (const { idx, label } of categoryCols) {
      const v = parseUnitCount(row[idx]);
      if (v != null) specialSupplyUnitsByCategory[label] = v;
    }
    const generalSupplyUnits = parseUnitCount(row[headerInfo.generalIdx]);
    const exclusiveAreaM2 = headerInfo.areaIdx >= 0 && row[headerInfo.areaIdx] ? parseFloat(row[headerInfo.areaIdx]!) : undefined;

    units.push({
      unitTypeNo: modelNoCell.trim(),
      modelCode: modelCode.trim(),
      compactLabel: compact.trim(),
      exclusiveAreaM2,
      totalUnits,
      specialSupplyUnitsByCategory: categoryCols.length > 0 ? specialSupplyUnitsByCategory : undefined,
      generalSupplyUnits,
    });
    sumTotalUnits += totalUnits;
  }

  if (units.length === 0) {
    warnings.push(`공급대상 표(${headerInfo.page}쪽)를 찾았지만 주택형 데이터 행을 하나도 읽지 못함`);
  } else if (declaredTotal != null && declaredTotal !== sumTotalUnits) {
    warnings.push(
      `공급대상 표 합계 검증 실패: 표의 "합계" 행(${declaredTotal}세대)과 주택형별 총공급세대수 합(${sumTotalUnits}세대)이 다름 — 표 추출이 일부 행을 놓쳤을 수 있음`,
    );
  }

  return units;
}

// ── 무순위(사후) 서브타입 ────────────────────────────────────────

/**
 * 무순위(사후) 공고는 자격요건이 매우 단순하다(대방역 여의도 더로드캐슬 3~4쪽 실측):
 * "수도권(서울특별시, 경기도, 인천광역시)에 거주하는 무주택세대구성원인 성년자" +
 * "청약통장 가입 여부와 무관하게 신청가능". 순위·배점·소득기준표가 전혀 없다.
 */
export function parseMusuniNotice(pdf: PdfExtraction): { program: HousingProgram; supplyUnits: ApplyhomeSupplyUnit[] } {
  const warnings: ParseWarnings = [];
  const text = allText(pdf);

  const titleLine = pdf.pages[0]?.text.split("\n").find((l) => /입주자모집공고/.test(l))?.trim();
  if (!titleLine) warnings.push("표지 제목 줄을 찾지 못함");

  // 공고일: "무순위(사후) 입주자모집공고일은 YYYY.MM.DD.(요일)이며" 문장을 앵커로 삼는다
  // (SH의 "입주자모집공고일은 ~" 앵커 패턴과 동일한 방식).
  const dateMatch = text.match(/무순위\(사후\)\s*입주자모집공고일은\s*(\d{4})\.(\d{1,2})\.(\d{1,2})\./);
  let noticeDate: string | undefined;
  if (dateMatch) {
    const [, y, m, d] = dateMatch;
    noticeDate = `${y}-${m.padStart(2, "0")}-${d.padStart(2, "0")}`;
  } else {
    warnings.push("무순위(사후) 입주자모집공고일을 찾지 못함");
  }

  const locationMatch = text.match(/■\s*공급위치\s*[:：]\s*([^\n]+)/);
  const supplyLocation = locationMatch?.[1]?.trim();
  if (!supplyLocation) warnings.push("공급위치를 찾지 못함");

  // 대상자 조건 문장을 그대로 앵커로 확인한다 — "수도권" 지역명과 "무주택세대구성원",
  // "성년자", "청약통장 가입 여부와 무관" 문구가 모두 있는지 확인해야 이 서브타입 특유의
  // 단순 자격요건이라고 확신할 수 있다(다른 무순위 공고가 실제로 항상 이렇다는 보장은
  // 없음 — 샘플 1건 한계).
  const hasResidencyAndHousehold = /수도권\(경기도[,、]?\s*서울특별시[,、]?\s*인천광역시\)에\s*거주하는\s*무주택세대구성원/.test(
    text.replace(/\s+/g, ""),
  ) || /수도권\(서울특별시[,、]?\s*경기도[,、]?\s*인천광역시\)에\s*거주하는\s*무주택세대구성원인\s*성년자/.test(text.replace(/\s+/g, ""));
  if (!hasResidencyAndHousehold) {
    warnings.push(
      "'수도권 거주 무주택세대구성원(성년자)' 자격요건 문장을 정확히 찾지 못함 — 이 공고문이 실제로 같은 자격요건인지 사람이 원문을 확인해야 함",
    );
  }
  const savingsAccountFree = /청약통장\s*가입\s*여부와\s*무관하게\s*신청가능/.test(text);
  if (!savingsAccountFree) {
    warnings.push("'청약통장 가입 여부와 무관하게 신청가능' 문구를 찾지 못함 — 통장 자격요건이 이 공고에도 있을 수 있으니 확인 필요");
  }

  const conditions: RuleCondition[] = [
    { type: "residency", region: "수도권(서울특별시, 경기도, 인천광역시)" },
    { type: "household-status", value: "무주택세대구성원" },
    { type: "custom", description: "성년자(만19세 이상)일 것 — 스키마에 나이 하한 조건 타입이 없어 custom으로 표현" },
  ];

  const supplyUnits = parseMusuniSupplyUnits(pdf, warnings);

  const program: HousingProgram = {
    id: "applyhome-apt-musuni-unknown",
    agency: "미확인(사업주체는 12쪽 부근 '사업주체 현황' 표 참고 필요 — 이 파서는 아직 자동 추출 안 함)",
    title: titleLine ?? "무순위(사후) 입주자모집공고(제목 미확인)",
    noticeDate: noticeDate ?? "unknown",
    supplyType: "민영주택 무순위(사후)",
    rankingModel: { kind: "lottery" },
    incomeThresholds: [],
    assetThresholds: [],
    eligibilityTracks: [
      {
        id: "et-musuni",
        label: "무순위(사후) 청약",
        rank: 1,
        conditions,
        note:
          savingsAccountFree
            ? "청약통장 가입 여부·순위와 무관하게 신청 가능(원문 확인됨). 순위 개념이 없어 rank=1은 placeholder."
            : "청약통장 관련 요건을 이 공고문에서 재확인 필요.",
      },
    ],
    scoreRubrics: [],
    tieBreakers: [{ type: "random-lottery" }],
    verifiedBy: "rule-parsed",
    parseWarnings: warnings,
  };

  return { program, supplyUnits };
}

/** 무순위 공고의 공급대상 표는 훨씬 단순하다(주택형/약식표기/잔여세대수/동호만 있음). */
function parseMusuniSupplyUnits(pdf: PdfExtraction, warnings: ParseWarnings): ApplyhomeSupplyUnit[] {
  // 실측: "잔여세대"만으로 찾으면 2쪽의 "APT잔여세대 (무순위)" 안내문구에 먼저
  // 걸려 엉뚱한 페이지가 잡힌다("무순위(사후)" 청약신청유형 안내 표) — 표 헤더에만
  // 나오는 "잔여세대수"(수 붙은 형태)로 앵커링해야 실제 공급대상 표 페이지가 잡힌다.
  const page = findPage(pdf, /잔여세대수/);
  if (!page) {
    warnings.push("공급대상 표(잔여세대) 페이지를 찾지 못함");
    return [];
  }
  const table = page.tables.find((t) => t.some((row) => findColIdx(row, /^잔여세대수$/) >= 0));
  if (!table) {
    warnings.push("잔여세대수 표를 찾지 못함");
    return [];
  }
  const headerRowIdx = table.findIndex((row) => findColIdx(row, /^잔여세대수$/) >= 0);
  const row0 = table[headerRowIdx];
  // 실측(대방역 여의도 더로드캐슬 3쪽): 헤더가 ['주택관리번호','모델','주택형\n(전용
  // 면적기준)','약식표기\n(타입)','잔여세대수', ...] 순서라, "주택형"·"약식표기" 셀은
  // 줄바꿈으로 부가설명이 붙어 정확히 일치(^$)하지 않는다 — 부분일치로 찾는다.
  // "모델" 열이 일련번호("01","02")이고 "주택형" 열이 실제 주택형 코드("024.9100")다.
  const seqNoIdx = findColIdx(row0, /^모델$/);
  const modelCodeIdx = findColIdx(row0, /주택형/);
  const compactIdx = findColIdx(row0, /약식표기/);
  const totalIdx = findColIdx(row0, /^잔여세대수$/);
  if (seqNoIdx < 0 || modelCodeIdx < 0 || totalIdx < 0) {
    warnings.push("잔여세대수 표의 열 구조를 해석하지 못함");
    return [];
  }
  const units: ApplyhomeSupplyUnit[] = [];
  for (const row of table.slice(headerRowIdx + 1)) {
    const seqNo = row[seqNoIdx];
    const modelCode = row[modelCodeIdx];
    const total = parseUnitCount(row[totalIdx]);
    if (!seqNo || !modelCode || total == null || /합\s*계/.test(seqNo)) continue;
    units.push({
      unitTypeNo: seqNo.trim(),
      modelCode: modelCode.trim(),
      compactLabel: compactIdx >= 0 ? (row[compactIdx]?.trim() ?? "") : "",
      totalUnits: total,
    });
  }
  if (units.length === 0) warnings.push("잔여세대수 표에서 주택형 데이터 행을 하나도 읽지 못함");
  return units;
}

// ── "정식 공고" — 공통 유의사항에서 특별공급 그룹별 자격요건 추출 ──────

interface SavingsSpec {
  minMembershipMonths?: number;
  requiresRank1?: boolean;
}

/**
 * 특별공급 6종은 청약통장·세대주 요건이 "기관추천/다자녀가구/신혼부부"(그룹A, 완화된
 * 요건)와 "노부모부양/생애최초/신생아"(그룹B, 1순위 수준 요건) 두 묶음으로 정확히
 * 나뉜다 — 브라운스톤 월곡 센트럴 10~11쪽에서 완전한 문장으로 확인됨(표 형태가 아니라
 * 산문이라 1쪽 상단 요약표보다 훨씬 안전한 앵커). 페이지1의 병합 셀 요약표는 만약
 * 이 산문 문장과 다르면 못 미더우므로(실제로 이번 문서에서도 마지막 열이 표 추출 시
 * 통째로 빠지는 현상 확인) 굳이 사용하지 않는다.
 */
function parseSpecialSupplyGroups(
  text: string,
  warnings: ParseWarnings,
): { groupA?: SavingsSpec; groupB?: SavingsSpec } {
  const flat = text.replace(/\s+/g, " ");

  const groupAHouseholdRe = /기관추천\s*\/\s*다자녀가구\s*\/\s*신혼부부\s*:\s*무주택세대구성원\s*요건/;
  const groupBHouseholdRe = /노부모부양\s*\/\s*생애최초\s*\/\s*신생아\s*특별공급\s*:\s*무주택세대주\s*요건/;
  if (!groupAHouseholdRe.test(flat)) {
    warnings.push("'기관추천/다자녀가구/신혼부부 : 무주택세대구성원 요건' 문장을 찾지 못함 — 무주택 요건 구분을 확인하지 못함");
  }
  if (!groupBHouseholdRe.test(flat)) {
    warnings.push("'노부모부양/생애최초/신생아 특별공급: 무주택세대주 요건' 문장을 찾지 못함 — 무주택 요건 구분을 확인하지 못함");
  }

  // 실측: "기관추천(장애인, 국가유공자 및 철거주택 소유자(도시재생 부지제공자)는
  // 청약통장 불필요)"처럼 괄호 안에 괄호가 중첩되어 있어 `\([^)]*\)`(괄호 안에 괄호
  // 없다고 가정)로는 첫 번째 닫는 괄호에서 잘못 끊긴다 — 비탐욕 `[\s\S]*?`로 다음
  // 앵커("/ 다자녀가구")까지 건너뛰게 한다.
  const groupAMarker = /기관추천\([\s\S]*?\)\s*\/\s*다자녀가구\s*\/\s*신혼부부\s*특별공급/;
  // 실측: "노부모부양 / 생애최초 / 신생아 특별공급"이라는 같은 문구가 문서에 두 번
  // 나온다 — 앞쪽은 "...특별공급: 무주택세대주 요건"(콜론 바로 이어짐), 뒤쪽은
  // "...특별공급\n① 청약예금 : ..."(청약통장 요건 문단 시작). 콜론 없이 이어지는
  // (즉 "①"로 시작하는) 두 번째 등장만 청약통장 요건 문단이므로, 뒤에 콜론이 오지
  // 않는 occurrence로 앵커링해야 한다 — 그렇지 않으면 검색창이 앞쪽 문장에서
  // 시작해 그 사이에 낀 그룹A(6개월)의 문단을 잘못 주워온다(실측 버그로 발견).
  const groupBMarker = /노부모부양\s*\/\s*생애최초\s*\/\s*신생아\s*특별공급(?!\s*[:：])/;

  const extract = (marker: RegExp, label: string): SavingsSpec | undefined => {
    const idx = flat.search(marker);
    if (idx < 0) {
      warnings.push(`"${label}" 청약통장 자격요건 문단을 찾지 못함`);
      return undefined;
    }
    const window = flat.slice(idx, idx + 500);
    const monthsMatch = window.match(/가입하여\s*(\d+)개월이\s*경과/);
    if (!monthsMatch) {
      warnings.push(`"${label}" 근처에서 청약통장 가입기간(개월) 수치를 찾지 못함`);
    }
    const rankMatch = window.match(/(\d+)순위자/);
    return {
      minMembershipMonths: monthsMatch ? parseInt(monthsMatch[1], 10) : undefined,
      requiresRank1: rankMatch ? rankMatch[1] === "1" : false,
    };
  };

  return { groupA: extract(groupAMarker, "기관추천/다자녀가구/신혼부부"), groupB: extract(groupBMarker, "노부모부양/생애최초/신생아") };
}

/** 일반공급 1순위(24개월+예치금)/2순위(예치금 무관, 가입만)의 통장 요건. */
function parseGeneralSupplySavings(text: string, warnings: ParseWarnings): { rank1Months?: number; rank2AnyAccount: boolean } {
  const flat = text.replace(/\s+/g, " ");
  const sectionIdx = flat.search(/5\s*일반공급\s*\(「주택공급에\s*관한\s*규칙」/);
  if (sectionIdx < 0) {
    warnings.push("'5 일반공급' 섹션을 찾지 못해 일반공급 청약통장 요건을 확인하지 못함");
    return { rank2AnyAccount: false };
  }
  const window = flat.slice(sectionIdx, sectionIdx + 1500);
  const rank1Match = window.match(/1순위[\s\S]{0,200}?가입하여\s*(\d+)개월이\s*경과/);
  if (!rank1Match) warnings.push("일반공급 1순위 청약통장 가입기간(개월) 수치를 찾지 못함");
  const rank2Match = /2순위\s*:\s*예치금액과\s*관계없이/.test(window);
  if (!rank2Match) warnings.push("일반공급 2순위 '예치금액과 관계없이 가입한 분' 문구를 찾지 못함");
  return { rank1Months: rank1Match ? parseInt(rank1Match[1], 10) : undefined, rank2AnyAccount: rank2Match };
}

/** 신혼부부/생애최초/신생아 섹션에 "소득기준 또는 자산기준을 충족" 문구가 있는지만 확인한다. */
function sectionHasIncomeOrAssetRequirement(text: string, sectionStartRe: RegExp, nextSectionRe: RegExp | undefined): boolean {
  const flat = text.replace(/\s+/g, " ");
  const start = flat.search(sectionStartRe);
  if (start < 0) return false;
  const end = nextSectionRe ? flat.slice(start).search(nextSectionRe) : -1;
  const slice = end > 0 ? flat.slice(start, start + end) : flat.slice(start, start + 3000);
  return /소득기준\s*또는\s*자산기준을?\s*충족/.test(slice);
}

// ── 정식 공고 — 청약가점제 배점표(무주택기간32/부양가족수35/입주자저축가입기간17) ──

/** "N년 이상 ~ M년 미만" 등 라벨 문자열에서 하한(minValue)을 뽑는다. 단위: 년(개월은 년으로 환산). */
function genericTierMinValue(label: string): number | undefined {
  const flat = label.replace(/\s+/g, "");
  if (/^만\d+세미만미혼자$/.test(flat)) return 0;
  let m = flat.match(/^(\d+)년이상~(\d+)년미만$/);
  if (m) return parseInt(m[1], 10);
  m = flat.match(/^(\d+)년이상$/);
  if (m) return parseInt(m[1], 10);
  if (/^(\d+)년미만$/.test(flat)) return 0;
  m = flat.match(/^(\d+)개월이상~(\d+)년미만$/);
  if (m) return parseInt(m[1], 10) / 12;
  if (/^\d+개월미만$/.test(flat)) return 0;
  m = flat.match(/^(\d+)명이상$/);
  if (m) return parseInt(m[1], 10);
  m = flat.match(/^(\d+)명$/);
  if (m) return parseInt(m[1], 10);
  return undefined;
}

interface TierToken {
  index: number;
  kind: "year" | "count";
  label: string;
  score: number;
}

const YEAR_LIKE_RE =
  /(\d+개월\s*이상\s*~\s*\d+년\s*미만|\d+개월\s*미만|\d+년\s*이상\s*~\s*\d+년\s*미만|\d+년\s*미만|\d+년\s*이상)\s+(\d+)\b/g;
const COUNT_LIKE_RE = /(\d+명(?:\s*이상)?)\s+(\d+)\b/g;
const SPECIAL_ZERO_RE = /(만\d+세\s*미만\s*미혼자)\s+(\d+)\b/;

function collectTierTokens(block: string): TierToken[] {
  const tokens: TierToken[] = [];
  for (const m of block.matchAll(YEAR_LIKE_RE)) {
    tokens.push({ index: m.index ?? 0, kind: "year", label: m[1].replace(/\s+/g, " ").trim(), score: parseInt(m[2], 10) });
  }
  for (const m of block.matchAll(COUNT_LIKE_RE)) {
    tokens.push({ index: m.index ?? 0, kind: "count", label: m[1].replace(/\s+/g, " ").trim(), score: parseInt(m[2], 10) });
  }
  const special = block.match(SPECIAL_ZERO_RE);
  if (special) {
    tokens.push({ index: special.index ?? 0, kind: "year", label: special[1].trim(), score: parseInt(special[2], 10) });
  }
  tokens.sort((a, b) => a.index - b.index);
  return tokens;
}

/**
 * 32/35/17점(총 84점) 청약가점제 배점표를 파싱한다. 실측(브라운스톤 월곡 센트럴 16쪽,
 * 23~24쪽): 이 표는 「주택공급에 관한 규칙」 별표1의2를 그대로 인용한 것으로, 노부모부양
 * 특별공급 섹션과 일반공급 섹션 두 곳에 동일하게 재수록되어 있다(전국 공통 법정 표로
 * 추정). 다만 이번 검증은 "한 문서 안에서 2회 인용된 값이 서로 같다"까지만 확인된 것이고,
 * 다른 시행사 공고문에서도 항상 이 값 그대로인지는 검증되지 않았다 — 그래서 상수로
 * 하드코딩하지 않고 매 문서에서 이 함수로 다시 추출한다.
 *
 * 표가 인쇄 시 좌/우 2열로 나뉘어 있어(예: "①무주택기간" 레이블 자체는 항목 중간 줄에
 * 찍혀 있고, "만30세 미만 미혼자 0  8년 이상 ~ 9년 미만 18"처럼 좌열 항목과 우열 항목이
 * 한 줄에 같이 나온다) pdfplumber의 텍스트 추출 순서만으로는 오름차순이 보장되지 않는다.
 * 대신 "년/개월" 계열 라벨과 "명" 계열 라벨은 항목별로 겹치지 않고, 항목 3개(무주택기간→
 * 부양가족수→입주자저축가입기간)는 텍스트 안에서 서로 섞이지 않고 순서대로 나온다는 점을
 * 이용해 "라벨 종류가 바뀌는 지점"으로 항목 경계를 나누고, 각 항목 내부는 점수 오름차순으로
 * 재정렬한다.
 */
function parseNationalGajeomRubric(pdf: PdfExtraction, warnings: ParseWarnings): ScoreRubric | undefined {
  const text = allText(pdf);
  const anchorRe = /가점\s*산정기준[^가]{0,20}「주택공급에\s*관한\s*규칙」\s*별표1의2\s*나목/g;
  const anchors = [...text.matchAll(anchorRe)];
  if (anchors.length === 0) {
    warnings.push("'가점 산정기준(「주택공급에 관한 규칙」 별표1의2 나목)' 표를 찾지 못함");
    return undefined;
  }

  const parseBlockAt = (startIdx: number): ScoreItem[] | undefined => {
    const block = text.slice(startIdx, startIdx + 3500);
    // 실측(23~24쪽, 일반공급 재인용분에만 존재): "※ 본인 청약가점 점수 = ① + ② + ③"
    // 문구보다도 먼저 "배우자 통장가입기간 가산" 부표(0/1/2/3점)가 나온다. 이 부표는
    // ③입주자저축가입기간과 같은 "N년 이상" 계열 라벨을 또 쓰기 때문에 자르지 않으면
    // item3(입주자저축가입기간) 뒤에 잘못 붙어 버린다(16쪽 노부모부양 재인용분엔 이
    // 부표가 아예 없어 — "노부모부양 특별공급 신청 시에는...배우자 가입기간을 합산하지
    // 않음" — 두 인용이 서로 다르게 파싱되는 원인이었음). 두 종료 마커 중 먼저
    // 나오는 지점에서 자른다.
    const endMarkers = [/본인\s*청약가점\s*점수/, /배우자\s*없음\s*또는\s*배우자\s*통장미가입/]
      .map((re) => block.search(re))
      .filter((i) => i > 0);
    const endIdx = endMarkers.length > 0 ? Math.min(...endMarkers) : -1;
    const scoped = endIdx > 0 ? block.slice(0, endIdx) : block;

    const hasLabels = /①무주택기간/.test(scoped) && /②부양가족수/.test(scoped) && /③입주자저축/.test(scoped);
    if (!hasLabels) {
      warnings.push("가점표에서 ①무주택기간/②부양가족수/③입주자저축 항목 표시(①②③)를 모두 찾지 못함 — 신뢰도 낮음");
    }

    const tokens = collectTierTokens(scoped);
    const runs: TierToken[][] = [];
    for (const tok of tokens) {
      const last = runs[runs.length - 1];
      if (last && last[0].kind === tok.kind) last.push(tok);
      else runs.push([tok]);
    }
    if (runs.length !== 3) {
      warnings.push(`가점표가 예상한 3개 항목 구간(무주택기간/부양가족수/입주자저축가입기간)이 아니라 ${runs.length}개 구간으로 인식됨 — 원문 확인 필요`);
      return undefined;
    }

    const toItem = (run: TierToken[], id: string, criterion: string, unit: ScoreItem["unit"], metric: ScoreItem["metric"], expectedMax: number): ScoreItem | undefined => {
      const sorted = [...run].sort((a, b) => a.score - b.score);
      const max = sorted[sorted.length - 1]?.score;
      if (max !== expectedMax) {
        warnings.push(`${criterion} 항목의 최고점(${max}점)이 예상값(${expectedMax}점)과 다름 — 배점표 추출 신뢰도 낮아 이 항목 스킵`);
        return undefined;
      }
      const tiers: ScoreTier[] = sorted.map((t) => {
        const minValue = genericTierMinValue(t.label);
        if (minValue == null) warnings.push(`${criterion} 항목의 구간 라벨 "${t.label}"에서 하한값을 해석하지 못함`);
        return { minValue: minValue ?? 0, points: t.score, label: t.label };
      });
      return { id, criterion, unit, metric, tiers };
    };

    const items: ScoreItem[] = [];
    const i1 = toItem(runs[0], "si-gajeom-homeless", "무주택기간", "years", { type: "homeless-period-years" }, 32);
    const i2 = toItem(runs[1], "si-gajeom-dependents", "부양가족수", "count", { type: "dependents-count" }, 35);
    const i3 = toItem(runs[2], "si-gajeom-savings", "입주자저축 가입기간", "years", { type: "savings-membership-years" }, 17);
    if (i1) items.push(i1);
    if (i2) items.push(i2);
    if (i3) items.push(i3);
    return items.length > 0 ? items : undefined;
  };

  const firstItems = parseBlockAt(anchors[0].index ?? 0);
  if (!firstItems || firstItems.length === 0) {
    warnings.push("청약가점제 배점표를 하나도 파싱하지 못함");
    return undefined;
  }
  if (firstItems.length < 3) {
    warnings.push(`청약가점제 배점표가 3개 항목 중 ${firstItems.length}개만 파싱됨 — 나머지는 원문 확인 필요`);
  }

  // 문서 안에 이 표가 두 번 이상 인용되면(노부모부양/일반공급) 값이 서로 같은지 교차검증.
  if (anchors.length > 1) {
    const secondItems = parseBlockAt(anchors[1].index ?? 0);
    const same =
      secondItems &&
      secondItems.length === firstItems.length &&
      JSON.stringify(secondItems.map((i) => i.tiers)) === JSON.stringify(firstItems.map((i) => i.tiers));
    if (!same) {
      warnings.push("가점제 배점표가 문서 내에서 2회 이상 인용되는데 값이 서로 다르게 파싱됨 — 원문 재확인 필요");
    }
  }

  warnings.push(
    "청약가점제(무주택기간32/부양가족수35/입주자저축가입기간17=84점) 배점표는 「주택공급에 관한 규칙」 별표1의2를 인용한 전국 공통 법정 표로 보이나, " +
      "이번 구현은 이 문서 1건(내부 재인용 " +
      anchors.length +
      "회 상호 대조)만으로 검증된 것이라 상수로 고정하지 않고 매 문서에서 재추출한다. 다른 시행사 공고문으로 추가 검증 필요.",
  );
  warnings.push(
    "무주택기간 배점표의 '만30세 미만 미혼자'(0점) 구간은 나이·혼인여부를 먼저 판별해야 하는 특례라 단순 minValue 비교로는 다른 '1년 미만' 구간과 구분되지 않음 — 평가 엔진 구현 시 별도 처리 필요.",
  );

  return {
    id: "sr-gajeom-national",
    appliesWhen: [],
    items: firstItems,
    note:
      "일반공급 1순위(가점제)와 노부모부양 특별공급이 공유하는 「주택공급에 관한 규칙」 별표1의2 청약가점제 배점표. " +
      "이 표를 적용할 지원유형을 구분하는 RuleCondition이 스키마에 없어 appliesWhen을 비워둠(note로만 표시) — mod02 알려진 갭 참고.",
  };
}

// ── 정식 공고 오케스트레이션 ─────────────────────────────────────

const SPECIAL_SUPPLY_TYPES: { key: string; label: string; household: "무주택세대구성원" | "무주택세대주"; group: "A" | "B" }[] = [
  { key: "기관추천", label: "기관추천 특별공급", household: "무주택세대구성원", group: "A" },
  { key: "다자녀가구", label: "다자녀가구 특별공급", household: "무주택세대구성원", group: "A" },
  { key: "신혼부부", label: "신혼부부 특별공급", household: "무주택세대구성원", group: "A" },
  { key: "노부모부양", label: "노부모부양 특별공급", household: "무주택세대주", group: "B" },
  { key: "생애최초", label: "생애최초 특별공급", household: "무주택세대주", group: "B" },
  { key: "신생아", label: "신생아 특별공급", household: "무주택세대주", group: "B" },
];

const INCOME_OR_ASSET_TYPES: Record<string, { startRe: RegExp; nextRe?: RegExp }> = {
  신혼부부: { startRe: /4-3\s*신혼부부\s*특별공급/, nextRe: /4-4\s*노부모부양\s*특별공급/ },
  생애최초: { startRe: /4-5\s*생애최초\s*특별공급/, nextRe: /4-6\s*신생아\s*특별공급/ },
  신생아: { startRe: /4-6\s*신생아\s*특별공급/, nextRe: /5\s*일반공급\s*\(/ },
};

const COMMON_RESIDENCY_RE = /서울특별시에\s*거주하거나\s*수도권\(인천광역시\s*및?\s*경기도\)에\s*거주하는/;

function buildSpecialSupplyTracks(
  text: string,
  groups: { groupA?: SavingsSpec; groupB?: SavingsSpec },
  warnings: ParseWarnings,
) {
  const tracks = [] as HousingProgram["eligibilityTracks"];
  for (const def of SPECIAL_SUPPLY_TYPES) {
    const savings = def.group === "A" ? groups.groupA : groups.groupB;
    const conditions: RuleCondition[] = [
      { type: "residency", region: "서울특별시 또는 수도권(인천광역시, 경기도)" },
      { type: "household-status", value: def.household },
    ];
    if (savings?.minMembershipMonths != null) {
      conditions.push({ type: "savings-account", minMembershipMonths: savings.minMembershipMonths });
    } else {
      warnings.push(`${def.label}: 청약통장 가입기간(개월)을 확인하지 못해 조건에 반영하지 않음`);
    }

    const incomeAssetSpec = INCOME_OR_ASSET_TYPES[def.key];
    if (incomeAssetSpec) {
      const applies = sectionHasIncomeOrAssetRequirement(text, incomeAssetSpec.startRe, incomeAssetSpec.nextRe);
      if (applies) {
        conditions.push({
          type: "custom",
          description:
            "소득기준 또는 자산기준 충족 필요(우선/일반/추첨공급 다단계 소득구간 + 자산 대체기준 구조). " +
            "현재 스키마(IncomeThresholdTable)는 단일 상한 % 또는 소득구간의 OR-대체(자산기준)를 표현하지 못해 구조화하지 않음 — 사람 확인 필요.",
        });
        warnings.push(`${def.label}: 소득 또는 자산기준이 적용됨(원문 확인) — 다단계 구조라 custom 조건으로만 남김, 사람 확인 필요`);
      } else {
        warnings.push(`${def.label}: '소득기준 또는 자산기준을 충족하는 분' 문구를 해당 섹션에서 찾지 못함 — 소득/자산 요건 적용 여부를 재확인 필요`);
      }
    }

    tracks.push({
      id: `et-${def.key}`,
      label: def.label,
      rank: 1,
      conditions,
      note:
        def.group === "B"
          ? `「주택공급에 관한 규칙」 제28조제1항 1순위 요건 필요(청약통장 ${savings?.minMembershipMonths ?? "?"}개월 경과 등)${savings?.requiresRank1 ? "" : " — 1순위 문구 재확인 필요"}. 특별공급은 SH식 '순위' 개념이 없어 rank=1은 placeholder.`
          : "특별공급은 SH식 '순위' 개념이 없어 rank=1은 placeholder. 실제 구분은 label로 한다.",
    });
  }
  return tracks;
}

function buildGeneralSupplyTracks(general: { rank1Months?: number; rank2AnyAccount: boolean }, warnings: ParseWarnings) {
  const tracks: HousingProgram["eligibilityTracks"] = [];
  const rank1Conditions: RuleCondition[] = [
    { type: "residency", region: "서울특별시 또는 수도권(인천광역시, 경기도)" },
    { type: "custom", description: "성년자(만19세 이상) 또는 세대주인 미성년자(자녀양육·형제자매부양) — 스키마에 나이 하한 조건이 없어 custom" },
  ];
  if (general.rank1Months != null) {
    rank1Conditions.push({ type: "savings-account", minMembershipMonths: general.rank1Months });
  } else {
    warnings.push("일반공급 1순위: 청약통장 가입기간(개월)을 확인하지 못해 조건에 반영하지 않음");
  }
  tracks.push({
    id: "et-general-1",
    label: "일반공급 1순위",
    rank: 1,
    conditions: rank1Conditions,
    note: "1순위 내에서 가점제/추첨제로 다시 나뉨(전용면적 60㎡ 이하 40%/60%, 60㎡ 초과 85㎡ 이하 70%/30% — 23쪽). 가점제는 sr-gajeom-national 참고.",
  });

  const rank2Conditions: RuleCondition[] = [
    { type: "residency", region: "서울특별시 또는 수도권(인천광역시, 경기도)" },
    { type: "custom", description: "성년자(만19세 이상) 또는 세대주인 미성년자(자녀양육·형제자매부양) — 스키마에 나이 하한 조건이 없어 custom" },
  ];
  if (general.rank2AnyAccount) {
    rank2Conditions.push({ type: "savings-account" }); // 예치금액·가입기간 무관, 통장 가입 사실만 필요
  } else {
    warnings.push("일반공급 2순위: '예치금액과 관계없이 가입한 분' 문구를 확인하지 못해 통장 조건을 비워둠");
  }
  tracks.push({ id: "et-general-2", label: "일반공급 2순위", rank: 2, conditions: rank2Conditions, note: "추첨으로만 선정(가점 무관)." });

  return tracks;
}

export function parseFullNotice(pdf: PdfExtraction): { program: HousingProgram; supplyUnits: ApplyhomeSupplyUnit[] } {
  const warnings: ParseWarnings = [];
  const text = allText(pdf);

  const titleLine = pdf.pages[0]?.text.split("\n").find((l) => /민영주택\s*입주자모집공고|입주자모집공고/.test(l))?.trim();
  if (!titleLine) warnings.push("표지 제목 줄을 찾지 못함");

  const noticeDateMatch = text.match(/최초\s*입주자모집공고일은\s*(\d{4})\.(\d{1,2})\.(\d{1,2})\./);
  let noticeDate: string | undefined;
  if (noticeDateMatch) {
    const [, y, m, d] = noticeDateMatch;
    noticeDate = `${y}-${m.padStart(2, "0")}-${d.padStart(2, "0")}`;
  } else {
    warnings.push("최초 입주자모집공고일을 찾지 못함");
  }

  const agencyMatch = text.match(/사업주체\s*시공사[\s\S]{0,20}?상호\s*([^\s]+(?:\s[^\s]+)*?)\s+([^\s]+주식회사|[^\s]+㈜|\S+건설\s*주식회사)/);
  // 실측: "■ 사업주체 현황" 표(브라운스톤 월곡 센트럴 71쪽)는 "구분/상호/법인등록번호/주소"
  // 행렬 구조라 표에서 직접 뽑는 편이 안전하다 — 아래에서 표 기반으로 재시도.
  let agency: string | undefined = agencyMatch?.[1];
  const agencyPage = findPage(pdf, /사업주체\s*현황/);
  if (agencyPage) {
    const t = agencyPage.tables.find((tb) => tb.some((r) => r.some((c) => c && /상호/.test(c))));
    const row = t?.find((r) => r.some((c) => c && /상호/.test(c)));
    if (row) {
      const idx = row.findIndex((c) => c && /상호/.test(c));
      agency = row[idx + 1]?.trim() ?? agency;
    }
  }
  if (!agency) warnings.push("사업주체(시행사) 이름을 찾지 못함");

  if (!COMMON_RESIDENCY_RE.test(text.replace(/\s+/g, ""))) {
    warnings.push("'서울특별시 거주 또는 수도권(인천/경기) 거주' 공통 지역요건 문구를 찾지 못함");
  }

  const groups = parseSpecialSupplyGroups(text, warnings);
  const general = parseGeneralSupplySavings(text, warnings);
  const gajeomRubric = parseNationalGajeomRubric(pdf, warnings);

  warnings.push(
    "다자녀가구 특별공급 자체 배점표(100점 만점, 6개 항목 — 12~13쪽에서 항목·배점상한 확인됨: 미성년자녀수40/영유아자녀수15/세대구성5/무주택기간20/해당시도거주기간15/입주자저축가입기간5)는 " +
      "텍스트 추출 시 표 바깥 '구분'열 텍스트(당첨자/선정방법)가 항목 배점 사이에 끼어들어 열 순서가 뒤섞여 자동 구조화하지 않음 — 사람이 원문(12~13쪽) 대조 필요.",
  );
  warnings.push(
    "신혼부부/생애최초/신생아 특별공급의 다단계 소득기준(우선/일반/추첨공급, 각 단계 소득 % 및 부동산가액 3억3,100만원 대체기준)은 " +
      "확인은 되었으나(14~21쪽) 현재 스키마가 '소득 % 범위 + 자산 대체' 구조를 표현하지 못해 구조화하지 않음 — custom 조건으로만 남김.",
  );

  const eligibilityTracks = [...buildSpecialSupplyTracks(text, groups, warnings), ...buildGeneralSupplyTracks(general, warnings)];

  const supplyUnits = parseSupplyUnits(pdf, warnings);

  const houseTypeIsMinyeong = /민영/.test(pdf.pages[0]?.text ?? "");
  if (!houseTypeIsMinyeong) {
    warnings.push("표지에서 '민영' 주택유형 표기를 찾지 못함 — 국민주택일 가능성, supplyType 확인 필요");
  }

  const program: HousingProgram = {
    id: "applyhome-apt-full-unknown",
    agency: agency ?? "unknown",
    title: titleLine ?? "민영주택 입주자모집공고(제목 미확인)",
    noticeDate: noticeDate ?? "unknown",
    supplyType: houseTypeIsMinyeong ? "민영주택(청약홈 APT)" : "청약홈 APT(주택유형 미확인)",
    // 실측: 이 문서는 특별공급 유형마다 선정방식이 다르다(다자녀가구=자체 100점 배점,
    // 신혼부부/생애최초/신생아=다단계 소득우선+추첨, 노부모부양/일반공급1순위=84점
    // 가점제, 일반공급2순위=추첨). HousingProgram.rankingModel은 필드 하나뿐이라 이
    // 혼재를 다 표현하지 못한다 — 일반공급(가장 큰 물량, 84점 가점제) 기준으로 대표값을
    // 채우고 실제 방식은 트랙별 note에 남긴다. mod02 알려진 갭 참고.
    rankingModel: { kind: "priority-tier+score" },
    incomeThresholds: [],
    assetThresholds: [],
    eligibilityTracks,
    scoreRubrics: gajeomRubric ? [gajeomRubric] : [],
    tieBreakers: [{ type: "random-lottery" }],
    verifiedBy: "rule-parsed",
    parseWarnings: warnings,
  };

  return { program, supplyUnits };
}

// ── 최상위 오케스트레이션 ────────────────────────────────────────

export interface ParsedApplyhomeApt {
  subtype: ApplyhomeSubtype;
  program: HousingProgram | null;
  supplyUnits: ApplyhomeSupplyUnit[];
  contactPhones: string[];
  warnings: ParseWarnings;
}

export function parseApplyhomeApt(pdf: PdfExtraction): ParsedApplyhomeApt {
  const subtype = detectApplyhomeSubtype(pdf);
  const contactPhones = extractContactPhones(allText(pdf));

  if (subtype === "musuni-notice") {
    const { program, supplyUnits } = parseMusuniNotice(pdf);
    return { subtype, program, supplyUnits, contactPhones, warnings: program.parseWarnings ?? [] };
  }
  if (subtype === "full-notice") {
    const { program, supplyUnits } = parseFullNotice(pdf);
    return { subtype, program, supplyUnits, contactPhones, warnings: program.parseWarnings ?? [] };
  }

  return {
    subtype: "unknown",
    program: null,
    supplyUnits: [],
    contactPhones,
    warnings: ["청약홈 APT '정식 공고' 또는 '무순위(사후) 공고' 서식으로 인식되지 않음 — Tier C(메타데이터만)로 처리해야 함"],
  };
}
