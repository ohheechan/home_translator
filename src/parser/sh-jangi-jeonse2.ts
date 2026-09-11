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
} from "../types/program";
import { allText, findPage, parseCommaNumber, type PdfExtraction, type ParseWarnings } from "./types";

/**
 * Tier A(부분) 규칙기반 파서 — SH "장기전세주택2(미리내집)" 전용
 * (docs/mod01-document-handling-tiers.md, docs/mod05-sh-jangi-jeonse2-format.md 참고).
 *
 * "장기전세주택2(미리내집)"은 기존 sh-jangi-jeonse.ts가 다루는 "장기전세주택(1)"과
 * 완전히 별개의 SH 상품이다(별도 회차 체계, 별도 자격요건·배점표) — 두 파서는 서로
 * 독립적으로 동작해야 하며, 이 파일은 sh-jangi-jeonse.ts를 전혀 참조하지 않는다
 * (그 파일의 회차탐지 정규식이 "장기전세주택2"를 오매칭했던 실제 프로덕션 버그의
 * 재발 방지 차원에서, 두 파서의 id 네임스페이스와 로직을 의도적으로 완전히 분리).
 *
 * 실측(제8차, 2026.8.21. 공고, 13~21쪽)으로 확인된 이 상품의 구조적 차이:
 *  - 전체 상품이 "신혼부부(혼인 7년 이내, 2019.8.22. 이후 신고)/예비신혼부부" 전용이다.
 *    이건 트랙별 조건이 아니라 상품 전체의 공통 전제(13쪽)라, custom 조건으로 모든
 *    트랙에 공통으로 붙인다 — 아래 buildMaritalGate 코멘트 참고.
 *  - 소득기준은 SH1처럼 순위별 11단계 %표가 아니라 "면적(60㎡ 이하/초과) × 맞벌이
 *    여부"만으로 갈리는 단일 게이트(120/150%, 맞벌이 180/200%, 13·16·17쪽)다.
 *  - 순위(1~4순위) 개념 자체가 없다 — "배점기준표(20쪽)의 가·감점 합산 점수"만으로
 *    한 풀 안에서 경쟁한다(19쪽). RankingModel을 "priority-tier+score"가 아니라
 *    "point-based"로 잡은 이유.
 *  - 배점항목이 2개(서울시 연속거주기간, 청약종합저축 납입횟수)뿐이라 SH1의 "①로
 *    시작하는 표 + extract_tables()" 앵커 방식이 통하지 않는다(이 문서는 라벨 열과
 *    최하 점수 열 둘 다 표 추출에서 빠짐 — 아래 parseScoreRubric 코멘트 참고). 그래서
 *    표가 아니라 본문 텍스트 정규식으로 직접 뽑는다(mod04가 자산기준표에 썼던
 *    방식과 같은 종류의 대응).
 *  - "우선배정"(19·21쪽, 소득기준 충족자에게 공급호수 40% 이내 우선 배정, 나머지는
 *    전산추첨)은 이 파서가 계산하지 않는다 — "내 배점/순위"까지만 내고 "그래서
 *    당첨권에 드는지"는 배정 시뮬레이터의 일이라는 program.ts의 RankingModel
 *    코멘트(SH1과 동일한 스코프 한계)를 그대로 따른다.
 *
 * SH1과 같은 원칙: 못 찾거나 애매하면 절대 추측하지 않고 warnings에 적고 그 필드는
 * 비워둔다. warnings가 하나라도 있으면 Tier B(사람 확인 필요)로 취급해야 한다.
 */

export interface ParsedShJangiJeonse2 {
  program: HousingProgram;
  medianIncomeTable: MedianIncomeTable | undefined;
  warnings: ParseWarnings;
}

// ── 메타데이터 ───────────────────────────────────────────────────

function parseMetadata(pdf: PdfExtraction, warnings: ParseWarnings) {
  const text = allText(pdf);

  // "장기전세주택2"만 매치 — sh-jangi-jeonse.ts의 "장기전세주택(1)" 회차와 절대
  // 겹치지 않도록 이 파서는 반드시 뒤에 숫자 "2"가 붙는 경우만 인식한다(실측:
  // 표지·목차·매 페이지 헤더에 전부 "제8차 장기전세주택2(미리내집)"으로 일관됨).
  const roundMatch = text.match(/제\s*(\d+)\s*차\s*장기전세주택2/);
  const round = roundMatch ? parseInt(roundMatch[1], 10) : undefined;
  if (round == null) warnings.push("공고 회차(제N차 장기전세주택2)를 찾지 못함");

  // 실측: 이 문서는 "입주자 모집 공고일은 YYYY.M.D."가 아니라 "입주자 모집
  // 공고일(YYYY. M. D.)" 괄호 표기를 여러 곳(13·15·19쪽 등)에서 공통으로 쓴다.
  const dateMatch = text.match(/입주자\s*모집\s*공고일\s*\(\s*(\d{4})\.\s*(\d{1,2})\.\s*(\d{1,2})\.\s*\)/);
  let noticeDate: string | undefined;
  if (dateMatch) {
    const [, y, m, d] = dateMatch;
    noticeDate = `${y}-${m.padStart(2, "0")}-${d.padStart(2, "0")}`;
  } else {
    warnings.push("입주자 모집 공고일을 찾지 못함");
  }

  const houseNoMatch = text.match(/주택관리번호\s*[:：]\s*\(85㎡이하\)\s*(\d+)\s*\(85㎡초과\)\s*(\d+)/);
  if (!houseNoMatch) warnings.push("주택관리번호(85㎡이하/초과)를 찾지 못함(정보성 필드, 자격판정에는 영향 없음)");

  return { round, noticeDate };
}

// ── 소득기준(면적×맞벌이 단일 게이트) ────────────────────────────

/**
 * "가구원수별 가구당\n7,039,524원 이하 9,802,115원 이하 10,562,642원 이하
 * 11,192,382원 이하\n월평균 소득의 120%" 처럼, 이 문서는 금액이 "월평균 소득의 N%"
 * 라벨보다 먼저 나온다(실측: pdfplumber가 표의 시각적 열 순서가 아니라 셀이 쪼개진
 * 순서대로 텍스트를 이어붙여서 "가구원수별 가구당" + 금액들 + "월평균 소득의 N%"
 * 순서가 됨). 그리고 extract_tables() 결과는 이 행의 마지막(5인가구) 열을 통째로
 * 빠뜨린다(실측 확인 — extract_text()엔 4개 다 있는데 extract_tables()엔 3개뿐).
 * 표가 아니라 본문 텍스트에서 두 필드를 한 정규식으로 함께 뽑는다.
 */
function parseIncomeRows(text: string): { percent: number; values: number[] }[] {
  const re = /가구원수별\s*가구당\s*((?:[\d,]+원\s*이하\s*)+)월평균\s*소득의\s*(\d+)%/g;
  const rows: { percent: number; values: number[] }[] = [];
  for (const m of text.matchAll(re)) {
    const tokens = m[1].match(/[\d,]+원/g) ?? [];
    rows.push({ percent: parseInt(m[2], 10), values: tokens.map((t) => parseCommaNumber(t.replace("원", ""))) });
  }
  return rows;
}

interface AreaIncomeGate {
  areaCond: RuleCondition; // area-range
  basePercent: number;
  dualPercent: number;
}

/** 60㎡ 이하/초과 각각의 "소득 및 자산 등 보유 기준" 섹션에서 기본/맞벌이 % 게이트를 뽑는다. */
function parseIncomeGates(
  pdf: PdfExtraction,
  warnings: ParseWarnings,
): { gates: AreaIncomeGate[]; byPercent: Record<number, Record<number, number>> } {
  const gates: AreaIncomeGate[] = [];
  const byPercent: Record<number, Record<number, number>> = {};

  const sections: { marker: RegExp; areaCond: RuleCondition; label: string }[] = [
    { marker: /전용면적\s*60㎡\s*이하.{0,10}주택\s*신청\s*시/, areaCond: { type: "area-range", maxM2: 60 }, label: "60㎡ 이하" },
    {
      marker: /전용면적\s*60㎡\s*초과.{0,10}주택\s*신청\s*시/,
      areaCond: { type: "area-range", minM2: 60, minExclusive: true },
      label: "60㎡ 초과",
    },
  ];

  for (const section of sections) {
    const page = findPage(pdf, section.marker);
    if (!page) {
      warnings.push(`"${section.label}" 소득 및 자산 보유 기준 섹션을 찾지 못함`);
      continue;
    }
    const text = page.text;
    // 이 섹션엔 항상 "가구원수별 가구당 ... 월평균 소득의 N%" 행이 정확히 2개
    // 나온다 — 첫 번째가 기본 기준, 두 번째가 그 앞의 "(맞벌이인 경우)" 표시가 붙은
    // 맞벌이 기준(16·17쪽 공통 확인). 문구 자체가 아니라 등장 순서로 구분한다.
    const rows = parseIncomeRows(text);
    const [baseRow, dualRow] = rows;

    if (!baseRow || !dualRow || baseRow.values.length === 0 || dualRow.values.length === 0) {
      warnings.push(`"${section.label}" 소득기준(기본/맞벌이 %, 가구원수별 금액) 행을 2개 찾지 못함(찾은 개수: ${rows.length})`);
      continue;
    }
    if (baseRow.values.length !== dualRow.values.length) {
      warnings.push(
        `"${section.label}" 소득기준 기본(${baseRow.values.length}개)/맞벌이(${dualRow.values.length}개) 가구원수 값 개수가 다름`,
      );
    }
    // 실측(16·17쪽): 표 헤더가 항상 "2인 가구, 3인 가구, 4인 가구, 5인 가구" 4열
    // 고정이라 1인가구·6인 이상 가구 값은 이 문서에 아예 없다(1인가구 신혼부부는
    // 구조상 있을 수 없어 표에서 제외된 것으로 보이나, 확실하지 않으므로 추측하지
    // 않고 표에 실제로 있는 2~5인만 채운다 — 6인 이상은 자연히 unknown으로 남는다).
    const startHousehold = 2;
    const baseRowValues: Record<number, number> = {};
    baseRow.values.forEach((v, i) => (baseRowValues[startHousehold + i] = v));
    const dualRowValues: Record<number, number> = {};
    dualRow.values.forEach((v, i) => (dualRowValues[startHousehold + i] = v));
    byPercent[baseRow.percent] = baseRowValues;
    byPercent[dualRow.percent] = dualRowValues;

    gates.push({ areaCond: section.areaCond, basePercent: baseRow.percent, dualPercent: dualRow.percent });
  }

  return { gates, byPercent };
}

// ── 자산기준(4단계: 출산자녀 시점별) ──────────────────────────────

// 실측(13쪽 "총자산가액 기준"/"자동차가액 기준", 16·17쪽과 값 교차 확인 — 전용면적에
// 관계없이 공통 1벌). sh-jangi-jeonse.ts의 신생아 가산(①②③) appliesWhen과 조건
// 구조가 동일(같은 SH 정책 문구 "2023.3.28. 이후 출생(태아 포함)"를 그대로 씀)이라
// RuleCondition 조합 자체는 재사용 가능한 패턴이지만, 파일을 분리 유지하기 위해
// 여기서 다시 선언한다(sh-jangi-jeonse.ts를 건드리지 않기 위함).
const NEWBORN_APPLIES_WHEN: RuleCondition[][] = [
  [
    { type: "newborn-children-count", min: 1, max: 1 },
    { type: "pre-existing-minor-child", value: false },
  ],
  [{ type: "newborn-children-count", min: 2 }],
  [
    { type: "newborn-children-count", min: 1, max: 1 },
    { type: "pre-existing-minor-child", value: true },
  ],
];
const NEWBORN_REASONS = [
  "⑴ 2023.3.28. 이후 출생(태아 포함)한 자녀가 1명만 있는 경우",
  "⑵ 2023.3.28. 이후 출생(태아 포함)한 자녀가 2명 이상인 경우",
  "⑶ 2023.3.28. 이후 출생 자녀 1명 + 2023.3.27. 이전 출생 미성년자녀가 함께 있는 경우",
];

interface AssetParseResult {
  base: { totalAssetLimitWon: number; vehicleValueLimitWon: number };
  adjustments: ThresholdAdjustment[];
}

/** "⑴...만원 / ⑵...만원 / ⑶...만원 / ⑷...만원" 4단계를 순서대로 뽑는다. */
function parseFourTierManwon(section: string): [number, number, number, number] | undefined {
  const m = section.match(
    /⑴[^\n]*?[:：]\s*([\d,]+)만원[\s\S]*?⑵[^\n]*?[:：]\s*([\d,]+)만원[\s\S]*?⑶[^\n]*?[:：]\s*([\d,]+)만원[\s\S]*?⑷[^\n]*?[:：]\s*([\d,]+)만원/,
  );
  if (!m) return undefined;
  return [parseCommaNumber(m[1]), parseCommaNumber(m[2]), parseCommaNumber(m[3]), parseCommaNumber(m[4])];
}

function parseAssetThreshold(pdf: PdfExtraction, warnings: ParseWarnings): AssetParseResult | undefined {
  // 13쪽 "총자산가액 기준"/"자동차가액 기준" 절이 ⑴~⑷가 표가 아니라 문단 안에
  // 깔끔하게 한 줄씩 나열돼 있어(16·17쪽의 "총자산"/"자동차" 행 라벨이 문단 중간에
  // 끼어드는 형태보다 훨씬 안정적인 앵커) 이쪽을 우선 사용한다.
  const page = findPage(pdf, /총자산가액\s*기준/);
  if (!page) {
    warnings.push("'총자산가액 기준' 섹션을 찾지 못함");
    return undefined;
  }
  const text = page.text;
  // 주의: "총자산가액"/"자동차가액"이라는 단어 자체는 이 섹션 헤더("총자산가액 기준")
  // 앞의 설명 문장("...보유하고 있는 총자산가액 합산액 및 자동차가액이 기준
  // 이하일 것")에도 먼저 등장한다(실측, 13쪽) — 그냥 indexOf로 찾으면 그 설명
  // 문장에서 멈춰버려 ⑴~⑷ 목록을 놓친다. 반드시 "기준"까지 붙은 섹션 헤더로 찾는다.
  const totalStart = text.search(/총자산가액\s*기준/);
  const vehicleStart = text.search(/자동차가액\s*기준/);
  if (totalStart < 0 || vehicleStart < 0 || vehicleStart <= totalStart) {
    warnings.push("'총자산가액 기준'/'자동차가액 기준' 섹션 경계를 찾지 못함");
    return undefined;
  }
  const totalSection = text.slice(totalStart, vehicleStart);
  const vehicleSection = text.slice(vehicleStart);

  const totalVals = parseFourTierManwon(totalSection);
  const vehicleVals = parseFourTierManwon(vehicleSection);
  if (!totalVals || !vehicleVals) {
    warnings.push("총자산/자동차가액 4단계(⑴~⑷) 금액을 모두 파싱하지 못함");
    return undefined;
  }

  const toWon = (manwon: number) => manwon * 10_000;
  const [t1, t2, t3, t4] = totalVals.map(toWon);
  const [v1, v2, v3, v4] = vehicleVals.map(toWon);

  const adjustments: ThresholdAdjustment[] = [
    { reason: NEWBORN_REASONS[0], appliesWhen: NEWBORN_APPLIES_WHEN[0], totalAssetBonusWon: t1 - t4, vehicleValueBonusWon: v1 - v4 },
    { reason: NEWBORN_REASONS[1], appliesWhen: NEWBORN_APPLIES_WHEN[1], totalAssetBonusWon: t2 - t4, vehicleValueBonusWon: v2 - v4 },
    { reason: NEWBORN_REASONS[2], appliesWhen: NEWBORN_APPLIES_WHEN[2], totalAssetBonusWon: t3 - t4, vehicleValueBonusWon: v3 - v4 },
  ];

  return { base: { totalAssetLimitWon: t4, vehicleValueLimitWon: v4 }, adjustments };
}

// ── 배점표(2항목) + 감점 ───────────────────────────────────────────

/**
 * 이 문서의 "가점 기준" 표는 pdfplumber extract_tables()가 라벨 열(①/②)과 1점
 * 열(최하 구간)을 둘 다 통째로 None 처리한다(실측 확인 — extract_text()엔 전부
 * 있는데 extract_tables()엔 없음, sh-jangi-jeonse.ts의 ⑤-2 누락·mod04의 자산기준표
 * 누락과 같은 유형의 표 경계 인식 실패). 그래서 표가 아니라 본문 텍스트에서
 * "N년/회 이상" 값들을 직접 모으고, 그 값들 중 가장 작은 값에 대해 "N년/회 미만"
 * 문구가 실제로 존재하는지까지 확인한 뒤에만 최하 구간(1점, minValue 0)을 채운다 —
 * 텍스트에 없는데 0으로 추측해 채우는 게 아니라, 텍스트에 있는 걸 표 대신 직접 읽는
 * 것이다.
 */
function deriveTiersFromText(
  section: string,
  unit: "년" | "회",
  headerPoints: number[],
  criterionLabel: string,
  warnings: ParseWarnings,
): ScoreTier[] | undefined {
  const geRe = new RegExp(`(\\d+)${unit}\\s*이상`, "g");
  const distinct = [...new Set([...section.matchAll(geRe)].map((m) => parseInt(m[1], 10)))].sort((a, b) => b - a);

  if (distinct.length !== headerPoints.length - 1) {
    warnings.push(
      `"${criterionLabel}" 배점 구간에서 "${unit} 이상" 값을 ${distinct.length}개 찾음(기대: ${headerPoints.length - 1}개) — 스킵됨`,
    );
    return undefined;
  }

  const tiers: ScoreTier[] = distinct.map((v, i) => ({ minValue: v, points: headerPoints[i], label: `${v}${unit} 이상` }));

  const lowest = distinct[distinct.length - 1];
  const ltRe = new RegExp(`${lowest}${unit}\\s*미만`);
  if (!ltRe.test(section)) {
    warnings.push(
      `"${criterionLabel}" 최하 구간(${lowest}${unit} 미만)을 원문에서 확인하지 못해 이 구간은 채우지 않음 — ` +
        `해당 값 미만 신청자는 배점 계산 시 unknown으로 처리됨(사람 확인 필요).`,
    );
    return tiers;
  }
  tiers.push({ minValue: 0, points: headerPoints[headerPoints.length - 1], label: `${lowest}${unit} 미만` });
  return tiers;
}

function parseScoreRubric(pdf: PdfExtraction, warnings: ParseWarnings): ScoreRubric[] {
  const page = findPage(pdf, /▶\s*가점\s*기준/);
  if (!page) {
    warnings.push("'가점 기준' 배점표 섹션을 찾지 못함");
    return [];
  }
  const text = page.text;

  const idx1 = text.indexOf("① 공급 신청자의 서울특별시");
  const idx2 = text.indexOf("② 공급 신청자의 주택청약종합저축");
  const idxPenalty = text.search(/▶\s*감점기준/);
  if (idx1 < 0 || idx2 < 0 || idx2 <= idx1) {
    warnings.push("배점표 항목(①서울시 연속거주기간/②청약종합저축 납입횟수) 텍스트 경계를 찾지 못함");
    return [];
  }
  const section1 = text.slice(idx1, idx2);
  const section2 = idxPenalty > idx2 ? text.slice(idx2, idxPenalty) : text.slice(idx2);

  const items: ScoreItem[] = [];

  const tiers1 = deriveTiersFromText(section1, "년", [5, 4, 3, 2, 1], "서울특별시 연속 거주기간", warnings);
  if (tiers1) {
    items.push({
      id: "si-jangi2-seoul-residency",
      criterion: "공급 신청자의 서울특별시 연속 거주기간",
      unit: "years",
      metric: { type: "seoul-residency-years" },
      tiers: tiers1,
    });
  }

  const tiers2 = deriveTiersFromText(section2, "회", [5, 4, 3, 2, 1], "주택청약종합저축 납입 횟수", warnings);
  if (tiers2) {
    items.push({
      id: "si-jangi2-savings-installments",
      criterion: "공급 신청자의 주택청약종합저축(청약저축) 납입 횟수",
      unit: "installments",
      metric: { type: "savings-installments" },
      tiers: tiers2,
    });
  }

  if (items.length === 0) {
    warnings.push("배점표 항목을 하나도 추출하지 못함");
    return [];
  }

  const penalty = parsePenalty(pdf, warnings);
  const rubric: ScoreRubric = {
    id: "sr-jangi2",
    appliesWhen: [],
    items,
    penalties: penalty ? [penalty] : undefined,
    note: "Tier A 파서 자동 추출(가점 2항목, 최대 10점). 우선배정(19·21쪽)·40% 물량배분은 범위 밖(program.ts RankingModel 코멘트 참고).",
  };
  return [rubric];
}

/** 재계약 감점(-6/-4/-2). sh-jangi-jeonse.ts의 같은 항목과 문구·점수 구조가 동일하게
 *  확인됐지만(20쪽), 그 파일을 건드리지 않기 위해 이 파일에 독립적으로 둔다. */
function parsePenalty(pdf: PdfExtraction, warnings: ParseWarnings): ScoreItem | undefined {
  const page = findPage(pdf, /장기전세주택\s*임대차계약\s*사실이\s*있는\s*경우/);
  if (!page) {
    warnings.push("재계약 감점 기준 섹션을 찾지 못함");
    return undefined;
  }
  const text = page.text.replace(/\s+/g, " ");
  const m6 = text.match(/3년\s*이내에.{0,40}?-6점/);
  const m4 = text.match(/5년\s*이내에.{0,40}?-4점/);
  const m2 = text.match(/가목\s*및\s*나목\s*이외.{0,60}?-2점/);
  if (!m6 || !m4 || !m2) {
    warnings.push("재계약 감점 -6/-4/-2점 문구를 모두 찾지 못함");
    return undefined;
  }
  return {
    id: "si-jangi2-penalty-recontract",
    criterion: "장기전세주택 재계약 이력",
    unit: "years",
    metric: { type: "prior-contract-elapsed-years" },
    tiers: [
      { minValue: 0, points: -6, label: "당첨자 발표일 기준 3년 이내 재계약 이력" },
      { minValue: 3, points: -4, label: "3년 이상 5년 이내 재계약 이력" },
      { minValue: 5, points: -2, label: "5년 초과 재계약 이력" },
    ],
  };
}

// ── 신청자격(EligibilityTrack): 면적 × 유형(일반/주거약자) ─────────

/**
 * 이 문서는 SH1과 달리 "공사건설형/매입형" 같은 공급방식 분기가 없다(8·10쪽
 * 공급현황 표의 "서울시 매입형" 표기는 물량 목록의 구분일 뿐, 신청자격(13쪽)이
 * 공급방식별로 갈리지 않는다 — 실측 확인, "매입형"이라는 단어가 13~21쪽 신청자격·
 * 입주자선정 섹션 전체에 단 한 번도 등장하지 않음). 대신 "일반"과 "주거약자형"이
 * 별도 유형(호수)으로 존재한다(8·10쪽 공급현황 표의 "유형" 열, 17쪽 "나. 주거약자형
 * 주택 신청자 한정 추가 자격기준"). 주거약자형은 기존 household-status
 * "주거약자형대상" 값(program.ts, base.accessibleHousingTarget)으로 그대로 표현
 * 가능해 스키마 변경이 필요 없었다.
 *
 * 순위(1~4순위) 개념이 없으므로(RankingModel: point-based) 모든 트랙의 rank는
 * 1로 고정한다 — EligibilityTrack.rank가 필수 필드라 값은 채워야 하지만, 이
 * 상품에서는 "순위 우선순위"로 쓰이지 않는다(스코어만으로 경쟁).
 */
/**
 * 실측 수정(자체 검증 중 발견): "혼인 신고를 한 날로부터 7년 이내"의 절대 기준일
 * (예: "2019. 8. 22. 이후")은 공고일(회차)마다 달라지는 값인데도 처음 구현에서는
 * 8차 공고문에서 읽은 값을 문자열로 하드코딩해뒀다 — 다음 회차 문서를 이 파서로
 * 분석하면 실제로는 다른 날짜인데 8차 날짜가 그대로 표시되는 조용한 오류가 된다.
 * 그래서 이 날짜를 텍스트에서 직접 정규식으로 뽑아 매 문서마다 다시 계산한다
 * (13쪽 "혼인 신고를 한 날로부터 7년 이내(YYYY. M. D. 이후..."). 못 찾으면 날짜
 * 없이 "7년 이내"만 남기고 warnings에 남긴다 — 추측으로 채우지 않는다.
 */
function buildMaritalGate(pdf: PdfExtraction, warnings: ParseWarnings): RuleCondition {
  const text = allText(pdf);
  const m = text.match(/혼인\s*신고를\s*한\s*날로부터\s*7년\s*이내\s*\(\s*(\d{4})\.\s*(\d{1,2})\.\s*(\d{1,2})\.\s*이후/);
  const cutoffNote = m ? `${m[1]}.${m[2].padStart(2, "0")}.${m[3].padStart(2, "0")}. 이후 신고, ` : "";
  if (!m) {
    warnings.push(
      "혼인신고일 7년 이내 기준의 절대 기준일(YYYY.M.D. 이후)을 원문에서 찾지 못함 — " +
        "신청자격 안내에서 '7년 이내'라고만 표시되고 구체적 기준일은 빠짐(사람 확인 필요).",
    );
  }
  return {
    type: "custom",
    description:
      `이 상품은 신혼부부(「가족관계의 등록 등에 관한 법률」에 따라 혼인 신고를 한 날로부터 7년 이내, ` +
      `${cutoffNote}당일포함) 또는 예비신혼부부만 신청 가능합니다(13쪽 ①-㉮/①-㉯). ` +
      "BaseProfile.maritalStatus는 미혼/예비신혼/기혼만 구분하고 혼인신고일을 담지 않아 " +
      "'혼인 7년 이내'인지는 지금 스키마로 기계적으로 판정할 수 없습니다 — 신청자가 공고문 원문으로 직접 확인해야 합니다.",
  };
}

function incomeIdFor(
  incomeThresholdsById: Map<string, IncomeThresholdTable>,
  medianIncomeTableId: string,
  percent: number,
  dual: boolean,
  areaCond: RuleCondition,
): string {
  const id = `it-jangi2-${percent}${dual ? "-dual" : ""}`;
  if (!incomeThresholdsById.has(id)) {
    incomeThresholdsById.set(id, {
      id,
      appliesWhen: [areaCond, { type: "dual-income", value: dual }],
      medianIncomeTableId,
      percentOfMedianIncome: percent,
    });
  }
  return id;
}

function buildEligibilityTracks(
  gates: AreaIncomeGate[],
  medianIncomeTableId: string,
  assetThresholdId: string | undefined,
  maritalGate: RuleCondition,
): { tracks: EligibilityTrack[]; incomeThresholds: IncomeThresholdTable[] } {
  const tracks: EligibilityTrack[] = [];
  const incomeThresholdsById = new Map<string, IncomeThresholdTable>();

  const areaLabel = (c: RuleCondition): string => {
    if (c.type !== "area-range") return "";
    if (c.maxM2 != null && c.minM2 == null) return `${c.maxM2}㎡이하`;
    if (c.minM2 != null && c.maxM2 == null) return `${c.minM2}㎡초과`;
    return "면적 미상";
  };

  let n = 0;
  for (const gate of gates) {
    const incomeIds = [
      incomeIdFor(incomeThresholdsById, medianIncomeTableId, gate.basePercent, false, gate.areaCond),
      incomeIdFor(incomeThresholdsById, medianIncomeTableId, gate.dualPercent, true, gate.areaCond),
    ];

    for (const variant of ["일반형", "주거약자형"] as const) {
      n++;
      const conditions: RuleCondition[] = [gate.areaCond, maritalGate];
      if (variant === "주거약자형") {
        conditions.push({ type: "household-status", value: "주거약자형대상" });
      }
      tracks.push({
        id: `et-jangi2-${n}`,
        label: `${variant} · ${areaLabel(gate.areaCond)}`,
        rank: 1,
        conditions,
        incomeThresholdIds: incomeIds,
        assetThresholdId,
        note:
          variant === "주거약자형"
            ? "주거약자형 주택 신청자는 17쪽 ①~⑦ 추가자격 중 1개 이상을 더 충족해야 하나, 세부 사유(고령자/장애인/국가유공자 등)는 카테고리 단위로 자동 판정하지 않고 원문 확인이 필요합니다."
            : undefined,
      });
    }
  }

  return { tracks, incomeThresholds: [...incomeThresholdsById.values()] };
}

// ── 오케스트레이션 ───────────────────────────────────────────────

export function parseShJangiJeonse2(pdf: PdfExtraction, medianIncomeTableId?: string): ParsedShJangiJeonse2 {
  const warnings: ParseWarnings = [];

  const { round, noticeDate } = parseMetadata(pdf, warnings);
  const id = round != null ? `sh-jangi-jeonse2-${round}` : "sh-jangi-jeonse2-unknown";
  // SH1의 kostat-urban-worker-* id와 일부러 겹치지 않게 한다 — 이 문서는 %구간이
  // 120/150/180/200뿐이라(SH1은 11구간) 같은 id를 재사용하면 두 파서 결과를 함께
  // 쓸 때 서로 다른 부분표가 같은 id로 충돌할 위험이 있다(program.ts MedianIncomeTable
  // 코멘트의 "매년 갱신되는 공유 자료"라는 전제와 달리, 이 파서는 자기 문서에서 실제로
  // 확인된 %구간만 채우는 부분표이기 때문).
  const incomeTableId = medianIncomeTableId ?? `kostat-urban-worker-jangi2-${noticeDate?.slice(0, 4) ?? "unknown"}`;

  const { gates, byPercent } = parseIncomeGates(pdf, warnings);
  const medianIncomeTable: MedianIncomeTable | undefined =
    Object.keys(byPercent).length > 0
      ? {
          id: incomeTableId,
          year: noticeDate ? parseInt(noticeDate.slice(0, 4), 10) : new Date().getFullYear(),
          sourceNote:
            "Tier A 파서가 공고문의 <소득 및 자산 등 보유 기준>(16·17쪽)에서 추출(통계청 도시근로자 가구 월평균소득 기준). " +
            "이 문서에 실제로 등장하는 %구간(120/150/180/200)만 채워진 부분표 — SH 장기전세(1)의 11구간 전체표와는 별개.",
          byPercent,
        }
      : undefined;

  const assetResult = parseAssetThreshold(pdf, warnings);
  let assetThresholdId: string | undefined;
  const assetThresholds: AssetThreshold[] = [];
  if (assetResult) {
    assetThresholdId = "at-jangi2-common";
    assetThresholds.push({
      id: assetThresholdId,
      appliesWhen: [],
      totalAssetLimitWon: assetResult.base.totalAssetLimitWon,
      vehicleValueLimitWon: assetResult.base.vehicleValueLimitWon,
      adjustments: assetResult.adjustments,
      note: "Tier A 파서 자동 추출(자산기준 공통 + 출산자녀 가산, 13쪽). 소득기준(②)과 달리 이 문서는 출산자녀에 따른 소득% 가산이 없음(32~33쪽은 입주 후 혜택일 뿐 신청 게이트가 아님).",
    });
  }

  const scoreRubrics = parseScoreRubric(pdf, warnings);

  const maritalGate = buildMaritalGate(pdf, warnings);
  const { tracks: eligibilityTracks, incomeThresholds } = buildEligibilityTracks(
    gates,
    incomeTableId,
    assetThresholdId,
    maritalGate,
  );
  if (gates.length === 0) {
    warnings.push("소득기준 게이트(면적×맞벌이)를 하나도 찾지 못해 신청자격 트랙을 만들지 못함");
  }

  const program: HousingProgram = {
    id,
    agency: "서울주택도시개발공사(SH)",
    title: round != null ? `제${round}차 장기전세주택2(미리내집) 입주자모집공고` : "장기전세주택2(미리내집) 입주자모집공고(회차 미확인)",
    noticeDate: noticeDate ?? "unknown",
    supplyType: "장기전세주택2(미리내집)",
    // 19쪽: "가점 및 감점을 합산한 순위... 동일한 점수인 경우에는 전산추첨" — 순위
    // 티어 없이 배점 합산 하나로만 경쟁하는 방식이라 point-based가 맞다. 우선배정
    // 40%/전산추첨 60% 물량배분 자체는 program.ts RankingModel 코멘트가 이미 밝힌
    // "배정 시뮬레이터는 범위 밖" 한계와 같은 종류라 여기서 kind를 새로 만들지 않았다.
    rankingModel: { kind: "point-based", maxScore: 10 },
    incomeThresholds,
    assetThresholds,
    eligibilityTracks,
    scoreRubrics,
    tieBreakers: [{ type: "random-lottery" }],
    verifiedBy: "rule-parsed",
    parseWarnings: warnings,
  };

  return { program, medianIncomeTable, warnings };
}
