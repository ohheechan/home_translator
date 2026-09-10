import type {
  AssetThreshold,
  EligibilityTrack,
  HousingProgram,
  IncomeThresholdTable,
  MedianIncomeTable,
  RuleCondition,
  ScoreItem,
  ScoreRubric,
  ScoreTier,
  ThresholdAdjustment,
  TieBreaker,
} from "../types/program";
import { allText, findPage, parseCommaNumber, type PdfExtraction, type ParseWarnings } from "./types";

/**
 * Tier A(부분) 규칙기반 파서 — LH "통합공공임대주택" 입주자모집공고 전용.
 * docs/mod04-public-rental-housing-format.md 참고.
 *
 * ⚠️ 확보한 실물 샘플이 "강원횡성 통합공공임대주택" 1건뿐이다. SH·청약홈 APT처럼
 * 여러 건으로 앵커를 교차검증하지 못했으므로, 여기 있는 앵커 문구·표 구조가 다른
 * 회차/단지의 통합공공임대주택 공고문에서도 그대로인지, 나아가 같은 LH라도
 * 국민임대·영구임대·행복주택 등 다른 "임대" 상품에도 통하는지는 전혀 검증되지
 * 않았다 — detectIntegratedPublicRentalNotice가 인식하지 못하면 즉시 Tier C로
 * 넘겨야 한다(억지로 이 파서를 태우지 않는다).
 *
 * 의도적으로 다루지 않는 것(자세한 근거는 mod04 문서 참고, 여기서는 요약만):
 *  1. 소득연계형 임대료(35~90%) 산정 — "당첨 가능한가"가 아니라 "당첨되면 얼마
 *     내는가"라는 별개의 질문이라 이번 라운드 스키마(HousingProgram)의 범위 밖으로
 *     남겨둔다. RentScheduleTable류의 새 타입이 필요하다.
 *  2. 다단계 선정절차(① 2세미만자녀 우선 → ② 배점 → ③ 추첨, 장애인 5단계,
 *     일반공급 신생아우선추첨 5%+법정비율) — ScoreRubric은 "내 배점 합계"까지만
 *     계산하고, "그래서 당첨권에 드는지"(정원·경쟁자 분포가 필요한 시뮬레이션)는
 *     SH 때부터 범위 밖으로 명시된 영역이다(program.ts RankingModel 코멘트 참고).
 *     tieBreakers에 서술형(custom)으로만 남기고 엔진이 계산하지 않는다.
 *  3. 배점표의 "해당 세대 월평균소득(출산자녀수별로 구간이 다름)" 항목 — 점수가
 *     소득%과 출산자녀수 두 변수에 동시에 의존하는 이중조건표라 기존
 *     ScoreItem/ScoreTier(단일 변수 minValue)로 표현이 안 되고, 계산하려면
 *     scoring.ts가 MedianIncomeTable까지 받아야 하는 더 큰 엔진 확장이 필요하다.
 *     이번 라운드에서는 이 항목만 배점표에서 제외하고 note로 명시한다(즉 이 배점
 *     rubric의 합계는 진짜 만점이 아니라 "이 엔진이 계산 가능한 항목만의 합"이다).
 *  4. 입주자격 구분(11종) 각각의 세부 예외조항(㉮㉯㉰… 개별 소득·자산요건 면제)까지는
 *     분해하지 않는다 — RuleCondition["custom"]으로 카테고리 단위 요약만 남긴다.
 */

export interface ParsedPublicRentalNotice {
  program: HousingProgram;
  medianIncomeTable: MedianIncomeTable | undefined;
  warnings: ParseWarnings;
}

// ── 서식 판별 ────────────────────────────────────────────────────

/**
 * 이 문서가 "통합공공임대주택" 서식인지 판별한다. 실측: 표지 제목에
 * "통합공공임대주택"이 그대로 박혀 있고("강원횡성 통합공공임대주택 입주자
 * 모집공고", 1쪽), 임대조건 산정 방식을 설명하는 "가구원수별 기준 중위소득"
 * 문구(4쪽)가 이 상품군의 소득연계형 임대료 체계를 가리키는 고유 신호다.
 * 둘 다 없으면 이 파서가 아는 서식이 아니라는 뜻이므로 호출부가 Tier C로
 * 처리해야 한다.
 */
export function detectIntegratedPublicRentalNotice(pdf: PdfExtraction): boolean {
  const titleLine = pdf.pages[0]?.text.split("\n").find((l) => /입주자\s*모집공고/.test(l));
  if (!titleLine || !/통합공공임대주택/.test(titleLine)) return false;
  const text = allText(pdf);
  return /가구원수별\s*기준\s*중위소득/.test(text);
}

// ── 표 유틸(공통) ────────────────────────────────────────────────

type Row = (string | null)[];

/** normCell과 동일하지만 이 파일 전용으로 별도 둔다(applyhome-apt.ts 비공개 함수 재사용 안 함). */
function norm(cell: string | null): string {
  return (cell ?? "").replace(/\s+/g, "");
}

/**
 * pdfplumber가 병합된 셀을 None으로 비워두는 패턴(위쪽 셀 값이 아래로 이어짐)을
 * 되살린다. colIdxs로 지정한 열만 위에서부터 마지막 non-null 값으로 채운다.
 */
function forwardFill(table: Row[], colIdxs: number[]): Row[] {
  const last: (string | null)[] = new Array(colIdxs.length).fill(null);
  return table.map((row) => {
    const copy = [...row];
    colIdxs.forEach((c, i) => {
      if (copy[c] != null && norm(copy[c]) !== "") last[i] = copy[c];
      else copy[c] = last[i];
    });
    return copy;
  });
}

function parsePercentCell(cell: string | null): number | undefined {
  const m = norm(cell).match(/^(\d+)%$/);
  return m ? parseInt(m[1], 10) : undefined;
}

/** "769,271"처럼 "원" 접미사 없이 콤마만 있는 순수 숫자 셀(4쪽 기준 중위소득 표, 단위는 표 제목에만 표시됨). */
function parsePlainNumberCell(cell: string | null): number | undefined {
  const m = norm(cell).match(/^([\d,]+)$/);
  return m ? parseCommaNumber(m[1]) : undefined;
}

/** "N인"/"N인 이상"/"N명"/"N명 이상" → {min, max?}. "이상" 없으면 정확히 N(min=max=N). */
function parseCountBucket(cell: string | null): { min: number; max?: number } | undefined {
  const flat = norm(cell);
  const m = flat.match(/^(\d+)[인명](이상)?$/);
  if (!m) return undefined;
  const n = parseInt(m[1], 10);
  return m[2] ? { min: n } : { min: n, max: n };
}

/**
 * 배점표 구간 라벨("3인 이상"/"5년 이상\n3년 미만"류)에서 ScoreTier.minValue를
 * 뽑는다. applyhome-apt.ts의 genericTierMinValue와 비슷한 목적이지만, 이 문서의
 * 배점표는 "A 이상 B 미만"류 조합이 없고 "N단위 이상" 또는 "N단위(단독)" 또는
 * "N단위 미만(하한 없음, 최하위 구간)" 세 가지 형태만 나와 훨씬 단순하다.
 */
function tierMinValueFromLabel(label: string): number {
  const flat = label.replace(/\s+/g, "");
  let m = flat.match(/^(\d+)(?:인|명|년|회)이상/);
  if (m) return parseInt(m[1], 10);
  if (/^\d+(?:인|명|년|회)미만$/.test(flat)) return 0;
  m = flat.match(/^(\d+)(?:인|명|년|회)$/);
  if (m) return parseInt(m[1], 10);
  return 0;
}

// ── 메타데이터 ───────────────────────────────────────────────────

function parseMetadata(pdf: PdfExtraction, warnings: ParseWarnings) {
  const titleLine = pdf.pages[0]?.text.split("\n").find((l) => /입주자\s*모집공고/.test(l))?.trim();
  if (!titleLine) warnings.push("표지 제목 줄을 찾지 못함");

  const text = allText(pdf);
  const dateMatch = text.match(/모집공고일\s*[\[(]\s*(\d{4})\.\s*(\d{1,2})\.\s*(\d{1,2})\.\s*[\])]/);
  let noticeDate: string | undefined;
  if (dateMatch) {
    const [, y, m, d] = dateMatch;
    noticeDate = `${y}-${m.padStart(2, "0")}-${d.padStart(2, "0")}`;
  } else {
    warnings.push("입주자 모집공고일을 찾지 못함");
  }

  const mgmtMatch = text.match(/주택관리번호\s*\[?\s*(\d{6,})\s*\]?/);
  const housingManagementNumber = mgmtMatch?.[1];
  if (!housingManagementNumber) warnings.push("주택관리번호를 찾지 못함");

  const agency = /한국토지주택공사/.test(text) ? "한국토지주택공사(LH)" : undefined;
  if (!agency) warnings.push("시행자(사업주체)를 찾지 못함 — '한국토지주택공사' 문구가 없음");

  return { titleLine, noticeDate, housingManagementNumber, agency };
}

// ── 가구원수별 기준 중위소득 표 ──────────────────────────────────

/**
 * 실측: SH·청약홈 APT는 "도시근로자 가구원수별 가구당 월평균소득"(통계청)을
 * 참조하지만, 이 문서는 "가구원수별 기준 중위소득"(보건복지부 고시)을 참조한다 —
 * 통계 기준 자체가 다른 별개의 표라서 medianIncome2026(SH 전용)을 재사용하지 않고
 * 이 문서에서 새로 추출한다. 표(4쪽)가 pdfplumber로 깔끔하게 추출되어(실측 확인)
 * 표 기반으로 파싱한다(SH는 표 추출이 깨져서 텍스트 정규식으로 파싱했던 것과 다름).
 */
function parseMedianIncomeTable(pdf: PdfExtraction, warnings: ParseWarnings): MedianIncomeTable | undefined {
  const page = findPage(pdf, /가구원수별\s*기준\s*중위소득/);
  if (!page) {
    warnings.push("가구원수별 기준 중위소득 표가 있는 페이지를 찾지 못함");
    return undefined;
  }
  // 퍼센트 헤더 행("~30%","~50%",...,"~200%")을 앵커로 표를 찾는다 — 이 행이
  // 병합 없이 항상 13개 값을 온전히 담고 있어(실측) 가장 신뢰할 수 있는 앵커다.
  const table = page.tables.find((t) => t.some((row) => row.filter((c) => c != null && /^~\d+%$/.test(norm(c))).length >= 10));
  if (!table) {
    warnings.push("가구원수별 기준 중위소득 표를 찾았으나 퍼센트 헤더 행(~30%~~200%)을 찾지 못함");
    return undefined;
  }
  const headerRowIdx = table.findIndex((row) => row.filter((c) => c != null && /^~\d+%$/.test(norm(c))).length >= 10);
  const headerRow = table[headerRowIdx];
  const percents: (number | undefined)[] = headerRow.map((c) => {
    const m = norm(c).match(/^~(\d+)%$/);
    return m ? parseInt(m[1], 10) : undefined;
  });

  const byPercent: Record<number, Record<number, number>> = {};
  let rowsFound = 0;
  for (const row of table.slice(headerRowIdx + 1)) {
    const householdCell = row[0];
    const bucket = householdCell ? parseCountBucket(householdCell) : undefined;
    if (!bucket || bucket.min !== bucket.max) continue; // "8인" 같은 정확한 값만(합계행 등 제외)
    const household = bucket.min;
    let filled = 0;
    percents.forEach((p, idx) => {
      if (p == null) return;
      const won = parsePlainNumberCell(row[idx]);
      if (won == null) return;
      byPercent[p] = byPercent[p] ?? {};
      byPercent[p][household] = won;
      filled++;
    });
    if (filled > 0) rowsFound++;
  }

  if (rowsFound === 0) {
    warnings.push("가구원수별 기준 중위소득 표에서 데이터 행을 하나도 읽지 못함");
    return undefined;
  }
  if (rowsFound < 8) {
    warnings.push(`가구원수별 기준 중위소득 표에서 ${rowsFound}개 가구원수 행만 찾음(보통 1~8인 8개) — 표가 페이지 경계에서 잘렸을 수 있음`);
  }

  warnings.push(
    "9인 이상 가구 확장값(원문: '8인을 초과하는 가구의 기준 중위소득(100%)은 1인 증가 시마다 959,198원씩 증가')은 " +
      "100% 열에 대해서만 명시돼 있어 MedianIncomeTable.extraPerPersonAbove6(6인 기준 가정)로 정확히 표현할 수 없다 — " +
      "채우지 않음. 9인 이상 가구는 이 표만으로는 조회가 unknown으로 남는다.",
  );

  return {
    id: "mohw-median-income-2026",
    year: 2026,
    sourceNote: "보건복지부 고시 제2025-135호(2026년 기준) 가구원수별 기준 중위소득 — 강원횡성 통합공공임대주택 공고문 4쪽에서 추출.",
    byPercent,
  };
}

// ── 자산기준표(공통, 출산자녀 가산) ──────────────────────────────

/**
 * 실측: 이 표(12쪽)는 pdfplumber.extract_tables()가 헤더만 잡고 값 셀은 전부
 * None으로 놓친다(SH 51차의 ⑤-2 항목 누락과 같은 종류의 표 경계 인식 실패,
 * extract_text()에는 값이 온전히 있음 — 실측 확인). 그래서 표가 아니라 본문
 * 텍스트에서 "총자산가액 ... 이하 ... 이하 ... 이하 / 자동차가액 ... 이하 ... 이하
 * ... 이하" 문장을 정규식으로 읽는다. 우선공급·일반공급·주거약자용 세 절 모두
 * 이 값을 그대로 재인용하므로("자산기준: 총자산 345,000,000원 및 자동차
 * 45,420,000원 이하 + @%") 문서 전체에서 하나만 있으면 된다.
 */
function parseAssetThreshold(pdf: PdfExtraction, warnings: ParseWarnings): AssetThreshold | undefined {
  const flat = allText(pdf).replace(/\s+/g, " ");
  const m = flat.match(
    /출산자녀수\(태아\s*포함\)에\s*따른\s*자산기준\s*금액[\s\S]{0,120}?총자산가액\s*([\d,]+)원\s*이하\s*([\d,]+)원\s*이하\s*([\d,]+)원\s*이하\s*자동차가액\s*([\d,]+)원\s*이하\s*([\d,]+)원\s*이하\s*([\d,]+)원\s*이하/,
  );
  if (!m) {
    warnings.push("자산기준표(출산자녀수에 따른 자산기준 금액, 12쪽)를 찾지 못함 — 모든 트랙의 자산 판정을 하지 못함");
    return undefined;
  }
  const [, asset0, asset1, asset2, car0, car1, car2] = m.map(parseCommaNumber) as unknown as [never, number, number, number, number, number, number];
  const adjustments: ThresholdAdjustment[] = [
    {
      reason: "출산자녀(태아 포함) 1인",
      appliesWhen: [{ type: "newborn-children-count", min: 1, max: 1 }],
      totalAssetBonusWon: asset1 - asset0,
      vehicleValueBonusWon: car1 - car0,
    },
    {
      reason: "출산자녀(태아 포함) 2인 이상",
      appliesWhen: [{ type: "newborn-children-count", min: 2 }],
      totalAssetBonusWon: asset2 - asset0,
      vehicleValueBonusWon: car2 - car0,
    },
  ];
  return {
    id: "at-integrated-rental",
    appliesWhen: [],
    totalAssetLimitWon: asset0,
    vehicleValueLimitWon: car0,
    adjustments,
    note: "우선공급·일반공급·주거약자용 공통(12·15·20·22쪽 동일 금액 재인용 확인). 철거민 등 일부 우선공급 세부 유형은 자산요건 자체가 면제되나(16~18쪽 각주), 이 표는 그 예외를 appliesWhen에 반영하지 않는다 — mod04 알려진 갭.",
  };
}

// ── 소득기준표(세대원수×출산자녀수, 필요 시 맞벌이) ──────────────

interface IncomeRow {
  household: { min: number; max?: number };
  newborn: { min: number; max?: number };
  percent: number;
  dualIncome?: boolean;
}

/**
 * "세대원수 → 출산자녀수 → 최종 %" 행 목록을 세대원수(및 맞벌이가 있으면 맞벌이)
 * 버킷별로 묶어 IncomeThresholdTable로 만든다. 각 버킷 안에서 출산자녀 0명(또는
 * 최솟값) 행을 기준(percentOfMedianIncome)으로 삼고, 나머지 행은 그 차이만큼
 * percentagePointBonus를 주는 adjustments로 표현한다 — SH의 "출산자녀 가산"
 * 패턴(program.ts ThresholdAdjustment 코멘트)을 그대로 재사용한 것이라
 * pickApplicableAdjustment(엔진, 최초 매치 1개만 적용)를 고치지 않아도 된다.
 */
function buildIncomeThresholds(rows: IncomeRow[], idPrefix: string, groupNote: string): IncomeThresholdTable[] {
  const buckets = new Map<string, IncomeRow[]>();
  for (const r of rows) {
    const key = `${r.household.min}-${r.household.max ?? "+"}-${r.dualIncome ?? "na"}`;
    const arr = buckets.get(key) ?? [];
    arr.push(r);
    buckets.set(key, arr);
  }

  const tables: IncomeThresholdTable[] = [];
  for (const [key, bucketRows] of buckets) {
    const sorted = [...bucketRows].sort((a, b) => a.newborn.min - b.newborn.min);
    const base = sorted[0];
    const appliesWhen: RuleCondition[] = [{ type: "household-size", min: base.household.min, max: base.household.max }];
    if (base.dualIncome != null) appliesWhen.push({ type: "dual-income", value: base.dualIncome });
    const adjustments: ThresholdAdjustment[] = sorted.slice(1).map((r) => ({
      reason: `출산자녀(태아 포함) ${r.newborn.max == null ? `${r.newborn.min}명 이상` : `${r.newborn.min}명`}`,
      appliesWhen: [{ type: "newborn-children-count", min: r.newborn.min, max: r.newborn.max }],
      percentagePointBonus: r.percent - base.percent,
    }));
    tables.push({
      id: `${idPrefix}-h${key.replace(/\//g, "")}`,
      appliesWhen,
      medianIncomeTableId: "mohw-median-income-2026",
      percentOfMedianIncome: base.percent,
      adjustments: adjustments.length > 0 ? adjustments : undefined,
      note: groupNote,
    });
  }
  return tables;
}

function extractRowsFromTable(
  table: Row[],
  headerAnchorColRe: RegExp,
  cols: { household: number; newborn: number; percent: number; dualIncome?: number },
): IncomeRow[] {
  const headerRowIdx = table.findIndex((row) => row.some((c) => c != null && headerAnchorColRe.test(norm(c))));
  if (headerRowIdx < 0) return [];
  const fillCols = [cols.household, ...(cols.dualIncome != null ? [cols.dualIncome] : [])];
  const filled = forwardFill(table.slice(headerRowIdx + 1), fillCols);
  const rows: IncomeRow[] = [];
  for (const row of filled) {
    const household = parseCountBucket(row[cols.household]);
    const newborn = parseCountBucket(row[cols.newborn]);
    const percent = parsePercentCell(row[cols.percent]);
    if (!household || !newborn || percent == null) continue;
    const dualCell = cols.dualIncome != null ? norm(row[cols.dualIncome]) : undefined;
    const dualIncome = dualCell === "○" ? true : dualCell === "×" ? false : undefined;
    rows.push({ household, newborn, percent, dualIncome });
  }
  return rows;
}

/** 우선공급 소득·자산기준(15쪽) — 모든 우선공급 세부 유형이 공유하는 단일 표. */
function parsePriorityIncomeThresholds(pdf: PdfExtraction, warnings: ParseWarnings): IncomeThresholdTable[] {
  const page = findPage(pdf, /우선공급[\s\S]{0,80}?신청가능\s*소득[ㆍ·]자산기준/);
  const table = page?.tables.find((t) => t.some((row) => row.some((c) => c != null && norm(c) === "①세대원수")));
  if (!table) {
    warnings.push("우선공급 소득·자산기준표(15쪽)를 찾지 못함 — 우선공급 11개 트랙의 소득 판정을 하지 못함");
    return [];
  }
  const rows = extractRowsFromTable(table, /^①세대원수$/, { household: 1, newborn: 2, percent: 3 });
  if (rows.length === 0) {
    warnings.push("우선공급 소득·자산기준표를 찾았으나 데이터 행을 하나도 읽지 못함");
    return [];
  }
  return buildIncomeThresholds(rows, "it-priority", "우선공급 11개 세부 유형 공통(15쪽) — 일부 유형은 특정 사유(철거민 등 일부 항목 등)에서 소득요건 자체가 면제되나 이 표는 그 예외를 반영하지 않는다.");
}

/** 주거약자용 주택 소득·자산기준(22쪽) — 페이지 구조가 우선공급표와 거의 동일. */
function parseAccessibleIncomeThresholds(pdf: PdfExtraction, warnings: ParseWarnings): IncomeThresholdTable[] {
  const page = findPage(pdf, /주거약자용\s*주택공급/);
  const table = page?.tables.find((t) => t.some((row) => row.some((c) => c != null && norm(c) === "세대원수")));
  if (!table) {
    warnings.push("주거약자용 주택 소득·자산기준표(22쪽)를 찾지 못함");
    return [];
  }
  const rows = extractRowsFromTable(table, /^세대원수$/, { household: 1, newborn: 2, percent: 3 });
  if (rows.length === 0) {
    warnings.push("주거약자용 주택 소득·자산기준표를 찾았으나 데이터 행을 하나도 읽지 못함");
    return [];
  }
  return buildIncomeThresholds(rows, "it-accessible", "주거약자용 주택(22쪽) 전용.");
}

/**
 * 일반공급 소득·자산기준(20쪽) — 이 문서에서 가장 복잡한 표. "대분류"가
 * "신혼부부,한부모가족"인 행은 다시 "소분류"(한부모가족 전용/그 외)로 나뉘고,
 * "그 외" 쪽만 맞벌이(①신혼맞벌이) 축이 있다. "대분류"가 그 외 모든 계층(청년·
 * 고령자·일반)인 행은 맞벌이 축이 없다. 대분류+소분류 조합별로 별도
 * IncomeThresholdTable 묶음을 만들어 반환하며, 호출부가 트랙 성격에 맞는 묶음을
 * 골라 쓴다.
 */
function parseGeneralIncomeThresholds(
  pdf: PdfExtraction,
  warnings: ParseWarnings,
): { newlywedOther: IncomeThresholdTable[]; newlywedSingleParent: IncomeThresholdTable[]; everyoneElse: IncomeThresholdTable[] } {
  const page = findPage(pdf, /일반공급[\s\S]{0,40}?신청가능\s*소득[ㆍ·]자산기준/);
  const table = page?.tables.find((t) => t.some((row) => row.some((c) => c != null && /①신혼/.test(norm(c)))));
  if (!table) {
    warnings.push("일반공급 소득·자산기준표(20쪽)를 찾지 못함 — 일반공급 트랙(청년/고령자/일반/신혼부부·한부모가족)의 소득 판정을 하지 못함");
    return { newlywedOther: [], newlywedSingleParent: [], everyoneElse: [] };
  }
  const majorColIdx = 0;
  const minorColIdx = 1;
  const dualColIdx = 2;
  const householdColIdx = 3;
  const newbornColIdx = 4;
  const percentColIdx = 5;

  const headerRowIdx = table.findIndex((row) => row.some((c) => c != null && /①신혼/.test(norm(c))));
  const filled = forwardFill(table.slice(headerRowIdx + 1), [majorColIdx, minorColIdx, dualColIdx, householdColIdx]);

  const newlywedOtherRows: IncomeRow[] = [];
  const newlywedSingleParentRows: IncomeRow[] = [];
  const everyoneElseRows: IncomeRow[] = [];

  for (const row of filled) {
    const household = parseCountBucket(row[householdColIdx]);
    const newborn = parseCountBucket(row[newbornColIdx]);
    const percent = parsePercentCell(row[percentColIdx]);
    if (!household || !newborn || percent == null) continue;
    const major = norm(row[majorColIdx]);
    const minor = norm(row[minorColIdx]);
    const dualCell = norm(row[dualColIdx]);
    const dualIncome = dualCell === "○" ? true : dualCell === "×" ? false : undefined;
    const entry: IncomeRow = { household, newborn, percent, dualIncome };
    // 실측 주의: "신혼부부, 한부모가족을 제외한 모든 계층" 대분류 라벨도 문자열
    // 안에 "신혼부부"를 포함하고 있어(제외 대상 이름을 나열하는 문구라서)
    // includes("신혼부부")만으로 분기하면 이 라벨이 신혼부부 그룹으로 잘못
    // 섞인다 — "제외" 포함 여부를 먼저 확인해 걸러낸다.
    if (major.includes("제외")) everyoneElseRows.push(entry);
    else if (major.includes("신혼부부") && minor.includes("6세")) newlywedSingleParentRows.push(entry);
    else if (major.includes("신혼부부")) newlywedOtherRows.push(entry);
    else everyoneElseRows.push(entry);
  }

  if (newlywedOtherRows.length === 0 && newlywedSingleParentRows.length === 0 && everyoneElseRows.length === 0) {
    warnings.push("일반공급 소득·자산기준표를 찾았으나 데이터 행을 하나도 읽지 못함");
  }

  return {
    newlywedOther: buildIncomeThresholds(newlywedOtherRows, "it-general-newlywed", "일반공급 신혼부부·한부모가족(6세 이하 자녀 한부모가족 제외, 20쪽) 전용. 맞벌이 여부에 따라 +30%p 차등."),
    newlywedSingleParent: buildIncomeThresholds(newlywedSingleParentRows, "it-general-singleparent", "일반공급 6세 이하 자녀를 둔 한부모가족(20쪽) 전용."),
    everyoneElse: buildIncomeThresholds(everyoneElseRows, "it-general-other", "일반공급 청년·고령자·일반(신혼부부·한부모가족 제외, 20쪽) 공통."),
  };
}

// ── 배점표(우선공급·주거약자용) ──────────────────────────────────

/**
 * "공사 통합공공임대주택에 과거 계약사실이 있는 경우" 감점 항목. 우선공급(29쪽)·
 * 주거약자용(30쪽) 배점표 둘 다 문구가 동일해 하나로 공유한다. SH 51차의
 * si-penalty-recontract(program.ts 코멘트 참고)와 같은 설계: hasHistory가
 * false면 엔진이 자동으로 not-applicable(무감점) 처리한다.
 */
function buildRecontractPenalty(text: string, warnings: ParseWarnings): ScoreItem | undefined {
  const flat = text.replace(/\s+/g, "");
  const ok = /최근1년이내에계약한사실이있는경우\(-5점\)/.test(flat) && /최근3년이내에계약한사실이있는경우\(-3점\)/.test(flat);
  if (!ok) {
    warnings.push("'공사 통합공공임대주택에 과거 계약사실이 있는 경우' 감점 문구를 찾지 못함 — 감점 항목을 배점표에 반영하지 못함");
    return undefined;
  }
  return {
    id: "si-penalty-recontract",
    criterion: "공사 통합공공임대주택 과거 계약사실(입주자모집공고일 기준)",
    unit: "years",
    metric: { type: "prior-contract-elapsed-years" },
    tiers: [
      { minValue: 0, points: -5, label: "최근 1년 이내 계약사실이 있는 경우" },
      { minValue: 1, points: -3, label: "1년 초과 3년 이내 계약사실이 있는 경우" },
      { minValue: 3, points: 0, label: "3년 초과(감점 없음)" },
    ],
    note: "갱신계약은 제외하며, 출산·노부모부양·사망 등 가구원수 변동으로 다른 면적으로 재신청하는 경우 감점을 배제한다(29~30쪽) — 이 예외는 현재 엔진이 자동 판정하지 못하고 note로만 남긴다.",
  };
}

function simpleScoreItem(row: Row, id: string, criterion: string, unit: ScoreItem["unit"], metric: ScoreItem["metric"], pointCols: number[]): ScoreItem | undefined {
  const tiers: ScoreTier[] = [];
  const pointsByCol = [3, 2, 1, 0];
  pointCols.forEach((colIdx, i) => {
    const label = row[colIdx];
    if (label == null) return;
    tiers.push({ minValue: tierMinValueFromLabel(label), points: pointsByCol[i], label: label.replace(/\s+/g, " ").trim() });
  });
  if (tiers.length !== 4) return undefined;
  return { id, criterion, unit, metric, tiers };
}

/** 우선공급 배점표(29쪽). "해당 세대 월평균소득" 항목은 의도적으로 제외(파일 상단 코멘트 참고). */
function parsePriorityScoreRubric(pdf: PdfExtraction, warnings: ParseWarnings): ScoreRubric | undefined {
  const page = findPage(pdf, /해당\s*지역\([가-힣]+\)\s*연속\s*거주기간/);
  const table = page?.tables.find((t) => t.some((row) => row.some((c) => c != null && /주택청약종합저축납입횟수/.test(norm(c)))));
  if (!table) {
    warnings.push("우선공급 배점표(29쪽)를 찾지 못함 — 우선공급 트랙의 배점 계산을 하지 못함");
    return undefined;
  }

  const findRow = (re: RegExp) => table.find((row) => row[0] != null && re.test(norm(row[0])));
  const dependentsRow = findRow(/^.부양가족수/);
  const residencyRow = findRow(/^.해당지역/);
  const minorRow = findRow(/^.미성년자녀수/);
  const savingsRow = findRow(/^.주택청약종합저축납입횟수/);

  const items: ScoreItem[] = [];
  if (dependentsRow) {
    const item = simpleScoreItem(dependentsRow, "si-priority-dependents", "부양가족 수(신청자 본인 제외, 태아포함)", "count", { type: "dependents-count" }, [3, 4, 5, 6]);
    if (item) items.push(item);
  }
  if (residencyRow) {
    const item = simpleScoreItem(residencyRow, "si-priority-residency", "해당 지역(횡성군) 연속 거주기간", "years", { type: "regional-residency-years" }, [3, 4, 5, 6]);
    if (item) items.push(item);
  }
  if (minorRow) {
    const item = simpleScoreItem(minorRow, "si-priority-minor-children", "미성년자녀수(19세 미만, 태아포함)", "count", { type: "minor-children-count" }, [3, 4, 5, 6]);
    if (item) items.push(item);
  }
  if (savingsRow) {
    const item = simpleScoreItem(savingsRow, "si-priority-savings", "주택청약종합저축 납입횟수", "installments", { type: "savings-installments" }, [3, 4, 5, 6]);
    if (item) items.push(item);
  }
  if (items.length < 4) {
    warnings.push(`우선공급 배점표에서 4개 계산가능 항목(부양가족수/거주기간/미성년자녀수/납입횟수) 중 ${items.length}개만 파싱됨`);
  }

  const penalty = buildRecontractPenalty(allText(pdf), warnings);

  return {
    id: "sr-priority",
    // 실측 주의: custom 조건은 evaluateCondition이 항상 "needs-review"만
    // 반환해서(never "pass") appliesWhen 매칭에 못 쓴다 — pickApplicableRubric은
    // appliesWhen의 모든 조건이 "pass"여야 매칭시키기 때문에, custom을 넣으면
    // 이 rubric이 어떤 프로필에도 절대 선택되지 않는 조용한 버그가 된다. 이
    // 문서는 일반공급에 배점표 자체가 없어(5절) "일반공급 신청자에게는 이
    // 배점표가 안 나가야 한다"가 실제로 중요하므로, ScoringContext.
    // desiredSupplyMethod(신규 추가)로 판정 가능한 supply-method 조건을 쓴다.
    appliesWhen: [{ type: "supply-method", value: "우선공급" }],
    items,
    penalties: penalty ? [penalty] : undefined,
    note:
      "5개 항목 중 '해당 세대 월평균소득(출산자녀수별 구간 상이)' 항목은 이 엔진이 계산하지 못해 제외했다 — " +
      "이 rubric의 total은 최대 12점(4항목×3점)까지만 계산하며, 원문 만점(소득 항목 포함 시 15점)과 다르다. mod04 문서 참고.",
  };
}

/** 주거약자용 주택 배점표(30쪽). "장애정도"·"사회취약계층" 항목은 UserProfile.SpecialCategory와 값이 1:1로 일치해 인코딩한다. */
function parseAccessibleScoreRubric(pdf: PdfExtraction, warnings: ParseWarnings): ScoreRubric | undefined {
  const page = findPage(pdf, /사회취약계층\s*\(3점\)/);
  const table = page?.tables.find((t) => t.some((row) => row.some((c) => c != null && /사회취약계층\(3점\)/.test(norm(c)))));
  if (!table) {
    warnings.push("주거약자용 주택 배점표(30쪽)를 찾지 못함 — 주거약자용 트랙의 배점 계산을 하지 못함");
    return undefined;
  }

  const findRow = (re: RegExp) => table.find((row) => row[0] != null && re.test(norm(row[0])));
  const dependentsRow = findRow(/^.부양가족수/);
  const residencyRow = findRow(/^.해당지역/);
  const disabilityRow = findRow(/^.장애정도/);

  const items: ScoreItem[] = [];
  if (dependentsRow) {
    const item = simpleScoreItem(dependentsRow, "si-accessible-dependents", "부양가족 수(신청자 본인 제외, 태아포함)", "count", { type: "dependents-count" }, [1, 2, 3, 4]);
    if (item) items.push(item);
  }
  if (residencyRow) {
    const item = simpleScoreItem(residencyRow, "si-accessible-residency", "해당 지역(횡성군) 연속 거주기간", "years", { type: "regional-residency-years" }, [1, 2, 3, 4]);
    if (item) items.push(item);
  }
  if (disabilityRow) {
    // 열 구성이 3점/2점/1점/0점이지만 2점·0점 칸은 "-"(해당 없음)이라 3점·1점 두
    // 구간만 실제로 쓰인다(실측, 30쪽 표). matchesAnyOf는 UserProfile.SpecialCategory의
    // 기존 값("장애정도심함"/"장애정도심하지않음")과 정확히 대응한다.
    items.push({
      id: "si-accessible-disability",
      criterion: "장애정도",
      unit: "custom",
      metric: { type: "special-category-match" },
      tiers: [
        { minValue: 0, points: 3, matchesAnyOf: ["장애정도심함"] },
        { minValue: 0, points: 1, matchesAnyOf: ["장애정도심하지않음"] },
      ],
      note: "「장애인복지법 시행규칙」[별표1] 장애의 정도 구분(46~48쪽) 기준.",
    });
  } else {
    warnings.push("주거약자용 주택 배점표에서 '장애정도' 행을 찾지 못함");
  }

  items.push({
    id: "si-accessible-vulnerable",
    criterion: "사회취약계층(생계·의료급여수급자 또는 차상위계층)",
    unit: "custom",
    metric: { type: "special-category-match" },
    tiers: [{ minValue: 0, points: 3, matchesAnyOf: ["생계급여수급자", "의료급여수급자", "차상위계층"] }],
    note: "수급자증명서 등 제출자에 한해 인정(30쪽).",
  });

  const penalty = buildRecontractPenalty(allText(pdf), warnings);

  return {
    id: "sr-accessible",
    appliesWhen: [{ type: "household-status", value: "주거약자형대상" }],
    items,
    penalties: penalty ? [penalty] : undefined,
  };
}

// ── 입주자격 구분별 트랙 ─────────────────────────────────────────

interface CategoryDef {
  key: string;
  label: string;
  page: string;
  incomeGroup: "priority" | "general-other" | "general-newlywed-other" | "general-newlywed-singleparent" | "accessible";
  description: string;
}

/**
 * 실측(3~22쪽): 우선공급 11종(철거민등/국가유공자등/장기복무제대군인/북한이탈주민등/
 * 다자녀가구등/장애인/비주택거주자등/급여수급자등/청년/신혼부부등/고령자) +
 * 일반공급(청년/고령자/신혼부부·한부모가족/일반) + 주거약자용 = 16개 트랙.
 * 각 카테고리의 세부 법령 근거(㉮㉯㉰…)는 매우 길고 기관추천·소명서류 요건이
 * 섞여 있어 RuleCondition으로 분해하지 않고 custom(요약) + 원문 페이지로만
 * 남긴다 — mod01 원칙(확신 없는 자동 추론보다 사람 확인)을 그대로 따른 것.
 */
const PRIORITY_CATEGORIES: CategoryDef[] = [
  { key: "철거민등", label: "우선공급 - 철거민 등", page: "16쪽", incomeGroup: "priority", description: "공공주택사업·재개발·도시계획시설사업 등으로 철거되는 주택의 소유자·세입자 등(㉮~㉷, 16쪽). 세부 사유별로 소득·자산·무주택 요건 일부가 면제될 수 있음(원문 확인 필요)." },
  { key: "국가유공자등", label: "우선공급 - 국가유공자 등", page: "17쪽", incomeGroup: "priority", description: "국가유공자·보훈보상대상자·5·18민주유공자 등으로 국가보훈부장관이 입주 필요를 인정한 사람(17쪽). 국가보훈부 추천 필요." },
  { key: "장기복무제대군인", label: "우선공급 - 장기복무 제대군인", page: "17쪽", incomeGroup: "priority", description: "「제대군인지원에 관한 법률」상 장기복무 제대군인으로 국가보훈부장관이 입주 필요를 인정한 사람(17쪽). 국가보훈부 추천 필요." },
  { key: "북한이탈주민등", label: "우선공급 - 북한이탈주민 등", page: "17~18쪽", incomeGroup: "priority", description: "북한이탈주민·납북피해자·중소기업근로자·비정규직근로자·가정폭력/성폭력피해자·아동위탁가정·범죄피해자·탄광근로자·파독근로자·영구임대 퇴거자·일본군위안부피해자·소년소녀가정·해외거주재외동포·등록포로 등(17~18쪽, 세부 사유별 소관기관 상이)." },
  { key: "다자녀가구등", label: "우선공급 - 다자녀가구 등", page: "18쪽", incomeGroup: "priority", description: "미성년자녀 2명 이상, 65세 이상 직계존속 1년 이상 부양자, 지원대상 한부모가족 등(18쪽)." },
  { key: "장애인", label: "우선공급 - 장애인", page: "18쪽", incomeGroup: "priority", description: "「장애인복지법」 제32조에 따라 장애인등록증이 발급된 사람(지적·정신·심한 뇌병변장애인은 배우자 포함, 18쪽)." },
  { key: "비주택거주자등", label: "우선공급 - 비주택거주자 등", page: "18쪽", incomeGroup: "priority", description: "비닐간이공작물·쪽방·고시원·노숙인시설 등 거주자, 최저주거기준 미달 거주자, 무허가건축물 세입자 등(18쪽, 관할 시장·군수·구청장 추천 필요)." },
  { key: "급여수급자등", label: "우선공급 - 기초생활보장제도 급여수급자 등", page: "19쪽", incomeGroup: "priority", description: "「국민기초생활 보장법」상 생계급여·의료급여·주거급여 수급권자 또는 수급자(19쪽)." },
  { key: "청년-우선", label: "우선공급 - 청년", page: "19쪽", incomeGroup: "priority", description: "18~39세 미혼자(1986.08.29.~2008.08.28. 출생) 또는 아동복지시설·청소년복지시설 퇴소 5년 이내인 사람(19쪽). 소득·자산은 신청자 본인만 검증(세대주인 경우 세대 전체)." },
  { key: "신혼부부등-우선", label: "우선공급 - 신혼부부·한부모가족", page: "19쪽", incomeGroup: "priority", description: "혼인기간 7년 이내, 예비신혼부부, 6세 이하 자녀를 둔 혼인가구·한부모가족(19쪽)." },
  { key: "고령자-우선", label: "우선공급 - 고령자", page: "19쪽", incomeGroup: "priority", description: "65세 이상(1961.08.28. 이전 출생, 19쪽)." },
];

const GENERAL_CATEGORIES: CategoryDef[] = [
  { key: "청년-일반", label: "일반공급 - 청년", page: "21쪽", incomeGroup: "general-other", description: "18~39세 미혼자(21쪽). 소득·자산은 신청자 본인만 검증(세대주인 경우 세대 전체)." },
  { key: "고령자-일반", label: "일반공급 - 고령자", page: "21쪽", incomeGroup: "general-other", description: "65세 이상(21쪽)." },
  { key: "일반", label: "일반공급 - 일반", page: "21쪽", incomeGroup: "general-other", description: "위 어느 계층에도 속하지 않는 무주택세대구성원(21쪽)." },
  { key: "신혼부부등-일반-그외", label: "일반공급 - 신혼부부·한부모가족(6세 이하 자녀 둔 한부모가족 제외)", page: "20~21쪽", incomeGroup: "general-newlywed-other", description: "혼인기간 7년 이내, 예비신혼부부, 6세 이하 자녀를 둔 혼인가구(21쪽). 맞벌이(부부 모두 소득 있음)면 소득기준 +30%p." },
  { key: "한부모가족-일반", label: "일반공급 - 6세 이하 자녀를 둔 한부모가족", page: "20~21쪽", incomeGroup: "general-newlywed-singleparent", description: "이혼·사별 등으로 6세 이하 자녀(2019.08.29. 이후 출생)를 둔 한부모가족(21쪽). 맞벌이 우대 미적용." },
];

function buildTrack(def: CategoryDef, incomeIds: string[], assetId: string | undefined, warnings: ParseWarnings): EligibilityTrack {
  if (incomeIds.length === 0) {
    warnings.push(`[${def.label}] 적용할 소득기준표를 찾지 못해 이 트랙은 소득 판정이 unknown으로 남는다.`);
  }
  const conditions: RuleCondition[] = [
    { type: "household-status", value: "무주택세대구성원" },
    { type: "custom", description: def.description },
  ];
  return {
    id: `et-${def.key}`,
    label: def.label,
    rank: 1,
    conditions,
    incomeThresholdIds: incomeIds,
    assetThresholdId: assetId,
    note: `원문 ${def.page} 참고. rank는 이 문서에 순위(1~4순위) 개념이 없어 placeholder로 1을 둔다 — 실제 경쟁 시 선정순서는 8. 입주자 선정방법(29~30쪽)에 별도로 정의되며, 이 엔진은 계산하지 않는다(mod04 알려진 갭).`,
  };
}

// ── 오케스트레이션 ───────────────────────────────────────────────

export function parseIntegratedPublicRentalNotice(pdf: PdfExtraction): ParsedPublicRentalNotice {
  const warnings: ParseWarnings = [];
  const meta = parseMetadata(pdf, warnings);
  const medianIncomeTable = parseMedianIncomeTable(pdf, warnings);
  const assetThreshold = parseAssetThreshold(pdf, warnings);
  const priorityIncome = parsePriorityIncomeThresholds(pdf, warnings);
  const accessibleIncome = parseAccessibleIncomeThresholds(pdf, warnings);
  const generalIncome = parseGeneralIncomeThresholds(pdf, warnings);
  const priorityRubric = parsePriorityScoreRubric(pdf, warnings);
  const accessibleRubric = parseAccessibleScoreRubric(pdf, warnings);

  const incomeGroupIds: Record<CategoryDef["incomeGroup"], string[]> = {
    priority: priorityIncome.map((t) => t.id),
    "general-other": generalIncome.everyoneElse.map((t) => t.id),
    "general-newlywed-other": generalIncome.newlywedOther.map((t) => t.id),
    "general-newlywed-singleparent": generalIncome.newlywedSingleParent.map((t) => t.id),
    accessible: accessibleIncome.map((t) => t.id),
  };

  const eligibilityTracks: EligibilityTrack[] = [
    ...PRIORITY_CATEGORIES.map((def) => buildTrack(def, incomeGroupIds[def.incomeGroup], assetThreshold?.id, warnings)),
    ...GENERAL_CATEGORIES.map((def) => buildTrack(def, incomeGroupIds[def.incomeGroup], assetThreshold?.id, warnings)),
    {
      id: "et-주거약자용",
      label: "주거약자용 주택",
      rank: 1,
      conditions: [
        { type: "household-status", value: "주거약자형대상" },
        { type: "household-status", value: "무주택세대구성원" },
        { type: "custom", description: "고령자(65세 이상)·장애인·상이등급 1~7급 국가유공자 등(22쪽)." },
      ],
      incomeThresholdIds: incomeGroupIds.accessible,
      assetThresholdId: assetThreshold?.id,
      note: "원문 22쪽 참고.",
    },
  ];

  const tieBreakers: TieBreaker[] = [
    {
      type: "custom",
      description:
        "이 엔진이 계산하지 않는 다단계 선정절차(원문 29~30쪽 요약): 우선공급은 ①2세 미만 자녀 있는 신청자 → ②배점 합계 → ③추첨 순(장애인은 5단계). " +
        "주거약자용은 ①배점 합계 → ②추첨. 일반공급은 신생아 우선추첨(2세 미만 자녀) → 잔여 추첨(소득구간별 법정비율 준수). " +
        "이 앱은 '내 배점 합계'까지만 보여주고 '당첨권 여부'는 계산하지 않는다.",
    },
    { type: "random-lottery" },
  ];

  const program: HousingProgram = {
    id: `lh-integrated-rental-${meta.housingManagementNumber ?? "unknown"}`,
    agency: meta.agency ?? "미확인 — 이 문서에서 사업주체를 자동으로 인식하지 못함(원문 확인 필요)",
    title: meta.titleLine ?? "통합공공임대주택 입주자 모집공고(제목 미확인)",
    noticeDate: meta.noticeDate ?? "unknown",
    supplyType: "통합공공임대주택",
    // 실측: 이 문서엔 "1~4순위" 개념이 없고, 우선공급/주거약자용은 "카테고리 우선
    // 그룹(예: 2세미만 자녀) → 배점 → 추첨" 순, 일반공급은 배점표 자체가 없다
    // (신생아 우선추첨 → 잔여 추첨). 기존 4종 kind 중 어느 것도 정확히 맞지
    // 않지만, "일부 우선 그룹이 먼저 정해지고 그 안에서 배점으로 가른다"는 점이
    // SH의 priority-tier+score와 가장 가깝다고 판단했다(rankingModel은 어느
    // engine 코드도 소비하지 않는 서술용 필드라 계산 위험은 없다 — mod04 문서 참고).
    rankingModel: { kind: "priority-tier+score" },
    incomeThresholds: [...priorityIncome, ...accessibleIncome, ...generalIncome.everyoneElse, ...generalIncome.newlywedOther, ...generalIncome.newlywedSingleParent],
    assetThresholds: assetThreshold ? [assetThreshold] : [],
    eligibilityTracks,
    scoreRubrics: [priorityRubric, accessibleRubric].filter((r): r is ScoreRubric => !!r),
    tieBreakers,
    verifiedBy: "rule-parsed",
    parseWarnings: warnings,
    sourceNote:
      "이 프로그램 데이터는 '자격 판정(신청 가능 여부)'과 '배점 계산(부양가족수·거주기간·미성년자녀수·납입횟수 4항목, 최대 12점)'까지만 다룬다. " +
      "소득연계형 임대료(35~90%, 당첨 후 실제 부담액) 및 다단계 선정절차(당첨권 여부)는 이 스키마의 범위 밖이다 — docs/mod04-public-rental-housing-format.md 참고.",
  };

  return { program, medianIncomeTable, warnings };
}
