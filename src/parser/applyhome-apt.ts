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

export type ApplyhomeSubtype = "full-notice" | "musuni-notice" | "sinhonhuimang-fcfs-notice" | "unknown";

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

  // 실측(울산다운2 A-9블록 신혼희망타운 추가 입주자모집공고, LH, 2026-09-10): 이
  // 서브타입은 titleLine 기반 탐지를 못 쓴다 — 표지 제목 배너가 볼드 효과를 위해
  // 글자를 15~17회씩 겹쳐 그려서 pdfplumber가 "울울울울...산산산산..." 식으로
  // 중복 추출하는 바람에, 위 titleLine(`/입주자모집공고/` 첫 매치 줄)이 표지가 아니라
  // 본문의 엉뚱한 문장으로 잡힌다(아래 extractSinhonhuimangTitle 코멘트 참고). 그래서
  // 표지 대신 본문 전체에서 이 상품의 핵심 앵커 두 개(신혼희망타운 + "~에 한해
  // 선착순 동호지정이 가능")가 함께 있는지로 판별한다. 표본 1건이라 다른 LH
  // 상품(행복주택 등)의 선착순 공고도 같은 문구를 쓰는지는 확인되지 않았음 — 그래서
  // 일부러 "신혼희망타운" 문구까지 같이 요구해 범위를 좁혔다(과잉 일반화 방지).
  if (/신혼희망타운/.test(text) && /에\s*한해\s*선착순\s*동호지정이\s*가능/.test(text)) {
    return "sinhonhuimang-fcfs-notice";
  }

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
      // 실측 정정(yeoju-thesharp, 2026-09-07): 브라운스톤·천안은 이 헤더 셀이 정확히
      // "약식표기"인데, 더샵 여주역더퍼스트는 같은 셀 안에 "약식표기\n(타입)"처럼 부가
      // 설명이 줄바꿈으로 붙어 있다. 원래 정확일치(^약식표기$) 정규식은 이 변형을 못
      // 잡아서 표 자체를 못 찾고(헤더 탐지 조건에도 쓰였음) supplyUnits가 통째로
      // 0개로 나오는 조용한 실패가 있었다 — prefix 매칭으로 완화했다.
      const headerRowIdx = table.findIndex(
        (row) => findColIdx(row, /^주택관리번호$/) >= 0 && findColIdx(row, /^약식표기/) >= 0,
      );
      if (headerRowIdx < 0) continue;
      const row0 = table[headerRowIdx];
      const row1 = table[headerRowIdx + 1] ?? [];
      const modelNoIdx = findColIdx(row0, /^모델$/);
      const modelCodeIdx = findColIdx(row0, /주택형/);
      const compactIdx = findColIdx(row0, /^약식표기/);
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

  // 실측 정정(uiwang-skview-musuni, 2026-09-07): mod02 최초 버전은 "수도권(서울특별시,
  // 경기도, 인천광역시)"처럼 3개 지역명이 괄호 안에 나열된 형태 + "인 성년자" 문구가
  // 항상 있다고 가정하고 정확히 그 문구만 매칭했다. 의왕역 SK VIEW 무순위는 지역명을
  // 나열하지 않고 그냥 "수도권에 거주하는 무주택세대구성원"이라고만 쓰고 "성년자" 언급도
  // 없다 — 그대로였다면 실제로 자격요건이 같은데도 매번 경고를 냈을 것이다. 지역명을
  // 하드코딩하지 않고 실제 문구에서 캡처하도록 일반화했다("성년자" 유무는 그대로 열어둠).
  const anchorRe = /무순위\(사후\)\s*입주자모집공고일\s*현재\s*([^\n]+?)\s*에\s*거주하는\s*무주택세대구성원(인\s*성년자)?/;
  const anchorMatch = text.match(anchorRe);
  const residencyRegionText = anchorMatch?.[1]?.trim();
  if (!anchorMatch) {
    warnings.push(
      "'무순위(사후) 입주자모집공고일 현재 (지역)에 거주하는 무주택세대구성원' 자격요건 문장을 찾지 못함 — 이 공고문이 실제로 같은 자격요건인지 사람이 원문을 확인해야 함",
    );
  }
  const savingsAccountFree = /청약통장\s*가입\s*여부와\s*무관하게\s*신청가능/.test(text);
  if (!savingsAccountFree) {
    warnings.push("'청약통장 가입 여부와 무관하게 신청가능' 문구를 찾지 못함 — 통장 자격요건이 이 공고에도 있을 수 있으니 확인 필요");
  }

  const conditions: RuleCondition[] = [
    { type: "residency", region: residencyRegionText ?? "공고문에서 거주지역 요건을 자동으로 확인하지 못함(원문 확인 필요)" },
    { type: "household-status", value: "무주택세대구성원" },
    { type: "custom", description: "성년자(만19세 이상)일 것 — 스키마에 나이 하한 조건 타입이 없어 custom으로 표현" },
  ];

  const supplyUnits = parseMusuniSupplyUnits(pdf, warnings);
  const agency = parseAgency(pdf, warnings);

  const program: HousingProgram = {
    id: "applyhome-apt-musuni-unknown",
    agency: agency ?? "미확인 — 이 문서의 사업주체 표 구조를 자동으로 인식하지 못함(원문 확인 필요)",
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

// ── 신혼희망타운 선착순(추가) 공고 서브타입 ──────────────────────────

/**
 * 실측(울산다운2 A-9블록 신혼희망타운 추가 입주자모집공고, LH, 2026-09-10): 이
 * 문서 표지의 제목 배너는 pdfplumber 추출 시 글자마다 15~17회 연속 중복 추출된다
 * (표제 줄은 "울"이 정확히 17회 연속, 부제 줄은 "선"이 15회 연속 — 줄마다 배수가
 * 다르다. 볼드 효과를 내려고 PDF가 같은 글자 획을 여러 번 겹쳐 그리는 방식으로
 * 보인다). 공백은 중복되지 않는다(실측 확인).
 *
 * 단순히 "3회 이상 연속되면 1개로 접기"는 틀린다 — 실측: "공공분양"의 "공공"은
 * 원문에 실제로 2번 연속(정상적인 겹말)인데, 렌더링 중복까지 겹쳐 "공"이 34회
 * (17×2) 연속으로 나온다. 이걸 무조건 1개로 접으면 "공분양"이 되어 원문이
 * 손상된다. 대신 같은 문자의 연속 반복 횟수(run-length)를 전부 세어, 그중
 * "복수(2회 이상)"인 run들의 최솟값을 이 줄의 "렌더링 배수"로 보고(정상적으로
 * 1번만 나오는 글자는 배수만큼, 원문에서 2번 겹치는 글자는 배수의 2배만큼
 * 나온다는 원리 — 실측으로 확인된 최솟값이 항상 배수 자체였음), 각 run을 그
 * 배수로 나눈 몫만큼만 복원한다. 반복 run이 전혀 없는 줄(배수 정보 없음)은
 * 원문 그대로 돌려줘 정상 문장을 손상시키지 않는다.
 */
function collapseRepeatedGlyphs(line: string): string {
  const runs: { ch: string; count: number }[] = [];
  for (const ch of line) {
    const last = runs[runs.length - 1];
    if (last && last.ch === ch) last.count++;
    else runs.push({ ch, count: 1 });
  }
  const multiCounts = runs.filter((r) => r.count > 1).map((r) => r.count);
  if (multiCounts.length === 0) return line;
  const factor = Math.min(...multiCounts);
  return runs.map((r) => r.ch.repeat(Math.max(1, Math.round(r.count / factor)))).join("");
}

/**
 * 위 아티팩트 때문에 detectApplyhomeSubtype/parseMusuniNotice가 쓰는 일반적인
 * "titleLine = 첫 번째로 '입주자모집공고'를 포함하는 줄" 방식은 이 문서에서
 * 표지가 아니라 본문의 엉뚱한 문장을 집어온다(그 문장에도 '입주자모집공고일'이
 * 포함돼 있어서). 대신 "접었을 때 원래 길이의 1/3 이하로 줄고, 접은 결과에
 * '입주자모집공고'가 포함된 줄"만 표지 제목 후보로 본다. 표지 제목이 부제(예:
 * "(선착순 동호지정, ...)")까지 포함해 두 줄로 나뉘어 있으면(실측: 이 문서가 그럼)
 * 바로 다음 줄도 같은 아티팩트를 보이는 경우 이어붙인다.
 */
function extractSinhonhuimangTitle(pdf: PdfExtraction, warnings: ParseWarnings): string | undefined {
  const lines = pdf.pages[0]?.text.split("\n") ?? [];
  const isCompressedArtifact = (raw: string, collapsed: string) => raw.length > 15 && collapsed.length * 3 < raw.length;

  for (let i = 0; i < lines.length; i++) {
    const collapsed = collapseRepeatedGlyphs(lines[i]);
    if (!isCompressedArtifact(lines[i], collapsed) || !/입주자모집공고/.test(collapsed)) continue;
    let title = collapsed.trim();
    const next = lines[i + 1];
    if (next) {
      const nextCollapsed = collapseRepeatedGlyphs(next);
      if (isCompressedArtifact(next, nextCollapsed)) title += nextCollapsed.trim();
    }
    return title;
  }
  warnings.push(
    "표지 제목 배너를 찾지 못함 — 이 문서는 표지 제목이 글자 중복 렌더링(볼드 효과 추정)으로 추출되어 일반 탐지 로직이 못 찾을 수 있음(원문 1쪽 확인 필요)",
  );
  return undefined;
}

type SinhonhuimangCategoryKey = "신혼부부" | "예비신혼부부" | "한부모가족";

/**
 * "Ⅱ 신청자격, 무주택세대구성원 및 주택소유여부 판정 기준 → 1. 신청자격" 절의
 * ①~③ 자격 정의 문단을 원문 그대로(요약·재서술 없이) 추출한다.
 *
 * 이번 실측의 핵심 발견: 표지(1쪽)의 "소득 및 자산요건, 거주지역, 신청자의
 * 청약저축 가입여부, 과거당첨사실여부를 불문합니다"라는 문구만 보면 "제약이
 * 거의 없다"고 착각하기 쉽지만, 이건 "이 네 가지는 안 본다"는 뜻일 뿐이다.
 * 실제로는 "혼인 중(7년 이내 또는 6세 이하 자녀)이거나, 혼인 예정(예비신혼부부)
 * 이거나, 한부모가족이어야 한다"는 이 상품(신혼희망타운) 고유의 핵심 자격이
 * 본문 Ⅱ장에 별도로 존재하며, 표지 문구는 이 핵심 자격을 전혀 대체하지 않는다.
 * 그래서 이 세 문단은 custom 조건으로라도 반드시 남겨야 한다 — 스키마가 혼인
 * 기간·자녀 나이 같은 세부조건을 구조화해서 계산할 방법이 아직 없어(엔진에도
 * 대응 프로필 필드가 없음) 원문 인용 그대로를 담는다.
 */
function parseSinhonhuimangCategories(
  text: string,
  warnings: ParseWarnings,
): Partial<Record<SinhonhuimangCategoryKey, string>> {
  const m1 = text.match(/①\s*신혼부부\s*[:：]/);
  const m2 = text.match(/②\s*예비신혼부부\s*[:：]/);
  const m3 = text.match(/③\s*한부모가족\s*[:：]/);
  if (m1?.index == null || m2?.index == null || m3?.index == null) {
    warnings.push(
      "①신혼부부/②예비신혼부부/③한부모가족 자격 정의 문단(Ⅱ.1 신청자격)을 찾지 못함 — 이 상품의 핵심 자격조건(소득·자산과 별개로 존재)을 하나도 구조화하지 못함, 사람 확인 필요",
    );
    return {};
  }
  const endMatch = text.slice(m3.index).match(/■\s*유의사항/);
  const endIdx = endMatch?.index != null ? m3.index + endMatch.index : m3.index + 1500;

  // 실측: ③ 한부모가족 문단이 페이지 경계(6쪽→7쪽)를 넘어가는데, allText()가
  // 페이지 텍스트를 그냥 이어붙이다 보니 6쪽 하단의 페이지 번호 각주("- 6 -")가
  // 인용문 중간에 그대로 끼어든다 — 원문 인용의 정확성을 해치므로 제거한다.
  const clean = (s: string) => s.replace(/-\s*\d{1,3}\s*-/g, " ").replace(/\s+/g, " ").trim();
  return {
    신혼부부: clean(text.slice(m1.index, m2.index)),
    예비신혼부부: clean(text.slice(m2.index, m3.index)),
    한부모가족: clean(text.slice(m3.index, endIdx)),
  };
}

/**
 * 이 서브타입의 공급대상 표는 mod02 기존 두 표(정식공고의 "주택관리번호/약식표기/
 * 총공급세대수", 무순위의 "모델/약식표기/잔여세대수")와 열 구성이 전혀 다르다
 * (실측: "블록/주택형/타입/발코니유형/세대당 주택면적(㎡)[세부 4열]/공유대지면적/
 * 공급세대수[합계·기계약·금회공급 3열]/최고층수/1층세대수/입주지정기간"). 그래서
 * 기존 parseSupplyUnits/parseMusuniSupplyUnits를 재사용하지 않고 이 표 전용으로
 * 새로 짰다. 핵심은 "금회공급"(공공분양) 열 — "합계"(전체 세대)에서 "기계약"(이미
 * 계약된 세대)을 뺀, 이번에 실제로 공급하는 잔여세대수다(뒤에 나오는 musuni의
 * "잔여세대수"와 개념은 같은데 표 안에 3열로 나뉘어 계산돼 있는 점이 다름).
 * 실측 검증: 개별 주택형별 금회공급 합(183+136+43+0+0+0=362)이 "합계"행의
 * 금회공급(362)과 정확히 일치했다(59T1/T2/T3는 이번 회차 배정 0세대라 "-"로 표시됨,
 * 55AH/55BH는 벽두께만 다른 구조변형이라 55A/55B와 세대수를 공유하고 별도 행에는
 * 세대수 자체가 없음 — 헤더 3행 안에서 "금회공급" 열 값이 없는 행은 건너뛴다).
 */
function parseSinhonhuimangSupplyUnits(pdf: PdfExtraction, warnings: ParseWarnings): ApplyhomeSupplyUnit[] {
  let header:
    | {
        page: number;
        table: (string | null)[][];
        modelCodeIdx: number;
        typeIdx: number;
        areaIdx: number;
        thisRoundIdx: number;
        dataStartRowIdx: number;
      }
    | undefined;

  for (const page of pdf.pages) {
    for (const table of page.tables) {
      const headerRowIdx = table.findIndex((row) => findColIdx(row, /^주택형$/) >= 0 && findColIdx(row, /^타입$/) >= 0);
      if (headerRowIdx < 0) continue;
      const headerRow = table[headerRowIdx];
      const modelCodeIdx = findColIdx(headerRow, /^주택형$/);
      const typeIdx = findColIdx(headerRow, /^타입$/);

      // "금회공급"·"주거전용" 서브헤더는 헤더행 바로 아래 몇 행 이내에 있다(3단
      // 중첩 헤더: 합계/기계약/금회공급 → 그 아래 주거전용/주거공용/... 순) — 정확한
      // 오프셋을 가정하지 않고 몇 행을 훑어 찾는다.
      let thisRoundIdx = -1;
      let areaIdx = -1;
      let dataStartRowIdx = headerRowIdx + 1;
      for (let i = headerRowIdx; i < Math.min(headerRowIdx + 4, table.length); i++) {
        const row = table[i];
        if (thisRoundIdx < 0) {
          const r = findColIdx(row, /^금회공급/);
          if (r >= 0) thisRoundIdx = r;
        }
        if (areaIdx < 0 && findColIdx(row, /^주거전용$/) >= 0) {
          areaIdx = findColIdx(row, /^주거전용$/);
          dataStartRowIdx = i + 1;
        }
      }
      if (thisRoundIdx < 0) continue; // "타입"이라는 단어를 쓰는 다른 표일 수 있음 — 못 찾으면 다음 표로

      header = { page: page.pageNumber, table, modelCodeIdx, typeIdx, areaIdx, thisRoundIdx, dataStartRowIdx };
      break;
    }
    if (header) break;
  }

  if (!header) {
    warnings.push("공급대상 표(주택형/타입/금회공급 등)를 찾지 못함 — 표 헤더 문구가 이 문서에서 다를 수 있음");
    return [];
  }
  if (header.areaIdx < 0) {
    warnings.push("공급대상 표에서 '주거전용' 면적 열을 찾지 못해 전용면적 없이 세대수만 추출됨");
  }

  const units: ApplyhomeSupplyUnit[] = [];
  let sumThisRound = 0;
  let declaredThisRound: number | undefined;

  for (const row of header.table.slice(header.dataStartRowIdx)) {
    const modelCodeCell = row[header.modelCodeIdx];
    if (modelCodeCell != null && /^합\s*계$/.test(modelCodeCell.trim())) {
      declaredThisRound = parseUnitCount(row[header.thisRoundIdx]);
      continue;
    }
    const typeCell = row[header.typeIdx];
    if (!typeCell) continue; // 빈 줄이거나 셀 병합으로 데이터가 없는 행 — 조용히 건너뜀
    const thisRound = parseUnitCount(row[header.thisRoundIdx]);
    // null(값 자체가 없음, "-" 아님)이면 55AH/55BH처럼 벽두께만 다른 구조변형
    // 행이라 별도 물량이 없다는 뜻 — 조용히 건너뛴다("-"는 0세대로 정상 포함).
    if (thisRound == null) continue;
    const exclusiveAreaM2 = header.areaIdx >= 0 && row[header.areaIdx] ? parseFloat(row[header.areaIdx]!) : undefined;
    units.push({
      unitTypeNo: typeCell.trim(),
      modelCode: modelCodeCell?.trim() ?? typeCell.trim(),
      compactLabel: typeCell.trim(),
      exclusiveAreaM2,
      totalUnits: thisRound,
    });
    sumThisRound += thisRound;
  }

  if (units.length === 0) {
    warnings.push(`공급대상 표(${header.page}쪽)를 찾았지만 주택형 데이터 행을 하나도 읽지 못함`);
  } else if (declaredThisRound != null && declaredThisRound !== sumThisRound) {
    warnings.push(
      `공급대상 표 합계 검증 실패: 표의 "합계" 행 금회공급(${declaredThisRound}세대)과 주택형별 금회공급 합(${sumThisRound}세대)이 다름 — 표 추출이 일부 행을 놓쳤을 수 있음`,
    );
  }
  return units;
}

/**
 * LH 신혼희망타운 "선착순 동호지정" 추가(잔여세대) 공고 파서.
 * docs/mod02-applyhome-apt-format.md 서브타입 3 참고.
 *
 * 표본 1건(울산다운2 A-9블록, LH 부산울산지역본부)만 확보한 상태 — SH·정식공고
 * 처럼 여러 건 교차검증되지 않았다. "확인됨"이라 적은 것도 전부 이 문서 하나에서
 * 직접 읽은 사실이고, 다른 LH 신혼희망타운 선착순 공고에도 그대로인지는 불명.
 *
 * 무순위(사후) 공고(parseMusuniNotice)와 겉보기엔 비슷하다("소득·자산·거주지역·
 * 청약저축 불문") — 하지만 근본적으로 다른 두 가지가 있다: (1) 순위/배점이 없는
 * 대신 "무작위 추첨"이 아니라 "선착순"(먼저 신청한 사람이 그냥 배정받음) 방식이고
 * (2) "신혼부부/예비신혼부부/한부모가족" 중 하나여야 한다는, 표지 문구만 봐서는
 * 드러나지 않는 이 상품 고유의 핵심 자격이 본문에 별도로 있다(위 parseSinhonhuimangCategories
 * 코멘트 참고) — 무순위 공고는 이런 자격 제한이 전혀 없었다.
 */
export function parseSinhonhuimangFcfsNotice(pdf: PdfExtraction): { program: HousingProgram; supplyUnits: ApplyhomeSupplyUnit[] } {
  const warnings: ParseWarnings = [];
  const text = allText(pdf);
  const flat = text.replace(/\s+/g, " ");

  const title = extractSinhonhuimangTitle(pdf, warnings) ?? "신혼희망타운(공공분양) 추가 입주자모집공고(선착순, 제목 미확인)";

  // 실측: 본문 곳곳에 "입주자모집공고일(2026.08.14.)"이 괄호 형태로 반복 인용된다
  // (Ⅱ장 신청자격 문장, Ⅲ장 계약서류 안내 등 4회 이상) — 전부 같은 날짜라 첫
  // 매치를 신뢰할 수 있다. 표지 배너(위 extractSinhonhuimangTitle 코멘트의 중복
  // 렌더링 아티팩트)에 있는 "이 주택의 입주자모집공고일은 YYYY.MM.DD.이며"쪽 앵커는
  // 쓰지 않는다(이 문서는 배너가 아니라 본문에서만 신뢰할 수 있는 날짜를 준다).
  const dateMatch = text.match(/입주자모집공고일\((\d{4})\.(\d{1,2})\.(\d{1,2})\.\)/);
  let noticeDate: string | undefined;
  if (dateMatch) {
    const [, y, m, d] = dateMatch;
    noticeDate = `${y}-${m.padStart(2, "0")}-${d.padStart(2, "0")}`;
  } else {
    warnings.push("입주자모집공고일을 찾지 못함(앵커: '입주자모집공고일(YYYY.MM.DD.)')");
  }

  if (!/에\s*한해\s*선착순\s*동호지정이\s*가능/.test(flat)) {
    warnings.push("'~에 한해 선착순 동호지정이 가능' 문구를 찾지 못함 — 이 공고문이 실제로 선착순 방식인지 재확인 필요");
  }

  // 실측: "소득 및 자산요건, 거주지역, 신청자의 청약저축 가입여부, 과거당첨사실여부를
  // 불문" 문장이 표지(1쪽)와 본문(Ⅱ.1 신청자격, 문장 끝 "다만, ~") 두 곳에 글자
  // 그대로 반복된다 — 줄바꿈 위치만 문서마다 다를 수 있어 공백을 접은 flat에서 찾는다.
  if (!/소득\s*및\s*자산요건,\s*거주지역,\s*신청자의\s*청약저축\s*가입여부,\s*과거당첨사실여부를\s*불문/.test(flat)) {
    warnings.push(
      "'소득 및 자산요건, 거주지역, 청약저축 가입여부, 과거당첨사실여부를 불문' 문구를 찾지 못함 — 소득/자산/거주지역/통장 요건이 실제로 없는지 재확인 필요",
    );
  }

  const categories = parseSinhonhuimangCategories(text, warnings);
  const agency = parseAgency(pdf, warnings);
  const supplyUnits = parseSinhonhuimangSupplyUnits(pdf, warnings);

  const locationMatch = text.match(/[■❚]\s*공급위치\s*[:：]\s*([^\n]+)/);
  const supplyLocation = locationMatch?.[1]?.trim();
  if (!supplyLocation) warnings.push("공급위치를 찾지 못함");

  const ageCustom: RuleCondition = {
    type: "custom",
    description: "만 19세 이상 성년자일 것 — 스키마에 나이 하한 조건 타입이 없어 custom으로 표현",
  };

  const buildTrack = (
    id: string,
    label: SinhonhuimangCategoryKey,
    householdNote: string,
  ): HousingProgram["eligibilityTracks"][number] => {
    const categoryText = categories[label];
    const conditions: RuleCondition[] = [{ type: "household-status", value: "무주택세대구성원" }, ageCustom];
    conditions.push(
      categoryText
        ? { type: "custom", description: `[${label} 자격기준, 원문 인용] ${categoryText}` }
        : { type: "custom", description: `${label} 자격기준 문단을 원문에서 찾지 못함 — 사람 확인 필요` },
    );
    return {
      id,
      label,
      rank: 1,
      conditions,
      note:
        `${householdNote} 거주지역·소득·자산·청약저축 가입여부·과거당첨사실여부는 불문(원문 확인됨). ` +
        "순위 개념이 없는 선착순 방식이라 rank=1은 placeholder — 실제로는 자격 충족자가 계약창구에 방문한 순서대로 동·호수를 배정받는다.",
    };
  };

  const eligibilityTracks = [
    buildTrack("et-sinhonbubu", "신혼부부", "무주택세대구성원 정의는 일반적인 정의(가~마목)를 그대로 따름."),
    buildTrack(
      "et-yebi-sinhonbubu",
      "예비신혼부부",
      "무주택 판정 대상이 '혼인으로 구성될 세대'(입주 시 등재될 세대원 전원, 원문 확인)로 확장되는 특례가 있음 — household-status 값 자체는 재사용하되 판정 대상 정의가 다르다는 점에 유의.",
    ),
    buildTrack("et-hanbumo-gajok", "한부모가족", "무주택세대구성원 정의는 일반적인 정의(가~마목)를 그대로 따름."),
  ];

  const program: HousingProgram = {
    id: "applyhome-apt-sinhonhuimang-fcfs-unknown",
    agency: agency ?? "미확인 — 이 문서의 사업주체 표 구조를 자동으로 인식하지 못함(원문 확인 필요)",
    title,
    noticeDate: noticeDate ?? "unknown",
    supplyType: "신혼희망타운(공공분양) 선착순",
    rankingModel: { kind: "first-come-first-served" },
    incomeThresholds: [],
    assetThresholds: [],
    eligibilityTracks,
    scoreRubrics: [],
    tieBreakers: [
      {
        type: "custom",
        description: "동시 접수 시 계약 창구 방문 순서(선착순)로 결정 — 스키마에 '도착 순서'라는 TieBreaker 종류가 없어 custom으로 표현",
      },
    ],
    verifiedBy: "rule-parsed",
    parseWarnings: warnings,
    sourceNote:
      `공급위치: ${supplyLocation ?? "미확인"}. 표본 1건(울산다운2 A-9블록, LH)만 확인 — 다른 LH 신혼희망타운 선착순(잔여세대) ` +
      "공고문에도 이 구조가 그대로인지는 미검증. 문의처는 원문 1쪽 '구분/연락처' 표 기준 052-711-0014(LH울산사업본부 " +
      "보상판매팀)로 확인되며, 공용 extractContactPhones()는 신혼희망타운 전용 모기지 관련 은행/기관 전화번호(우리은행 등)도 " +
      "☎ 표시 때문에 같이 잡을 수 있어 실제 문의처인지 사람이 확인해야 함.",
  };

  return { program, supplyUnits };
}

// ── "정식 공고" — 공통 유의사항에서 특별공급 그룹별 자격요건 추출 ──────

interface SavingsSpec {
  minMembershipMonths?: number;
  requiresRank1?: boolean;
}

type SpecialSupplyKey = "기관추천" | "다자녀가구" | "신혼부부" | "노부모부양" | "생애최초" | "신생아";
const ALL_SPECIAL_KEYS: SpecialSupplyKey[] = ["기관추천", "다자녀가구", "신혼부부", "노부모부양", "생애최초", "신생아"];

/**
 * 실측 정정(cheonan-ipark-city3·yeoju-thesharp 2건 추가 검증, 2026-09-07): mod02
 * 최초 버전은 브라운스톤 월곡 센트럴 1건만 보고 "무주택 요건이 기관추천/다자녀가구/
 * 신혼부부(그룹A) vs 노부모부양/생애최초/신생아(그룹B) 3+3으로 고정 분리된다"고
 * 적었는데, 이번에 확보한 2건 모두 "기관추천/다자녀가구/신혼부부/생애최초/신생아 =
 * 무주택세대구성원, 노부모부양만 = 무주택세대주"(5+1)로 나와 그 가정이 깨졌다.
 * 즉 무주택 요건 구분은 공고문마다 달라지는 값이라 절대 고정 매핑으로 하드코딩하면
 * 안 되고, 매 문서에서 아래처럼 실제 문장을 파싱해 타입별로 동적으로 결정해야 한다.
 *
 * 반면 청약통장 요건 그룹(아래 parseSpecialSupplyGroups)은 3건 모두 "기관추천/
 * 다자녀가구/신혼부부" vs "노부모부양/생애최초/신생아"로 동일해서, 무주택 요건과
 * 청약통장 요건은 서로 독립적인 축이라는 뜻이다 — 하나의 그룹 분류로 묶어 쓰면 안 된다.
 *
 * 앵커 문장 "■ 최초 입주자모집공고일 현재 특별공급 유형별로 무주택세대구성원 또는
 * 무주택세대주 요건을 갖추어야 합니다."는 3건 모두 글자 그대로 동일하게 존재해
 * 신뢰할 수 있는 공통 앵커로 확인됨. 그 직후 "- A/B/C : 무주택세대구성원 요건" /
 * "- D : 무주택세대주 요건" 두 목록 중 어느 쪽이 먼저 나오든, 각 특별공급 유형
 * 이름이 등장하는 위치가 두 "요건" 라벨 중 어느 것보다 앞에 있는지로 소속을 판정한다
 * (라벨 순서에 의존하지 않음 — 향후 순서가 바뀐 문서가 나와도 견딤).
 */
function parseHouseholdStatusByType(
  text: string,
  warnings: ParseWarnings,
): Partial<Record<SpecialSupplyKey, "무주택세대구성원" | "무주택세대주">> {
  const flat = text.replace(/\s+/g, " ");
  const anchorRe =
    /최초\s*입주자모집공고일\s*현재\s*특별공급\s*유형별로\s*무주택세대구성원\s*또는\s*무주택세대주\s*요건을\s*갖추어야\s*합니다/;
  const anchorMatch = flat.match(anchorRe);
  if (!anchorMatch || anchorMatch.index == null) {
    warnings.push(
      "'특별공급 유형별로 무주택세대구성원 또는 무주택세대주 요건을 갖추어야 합니다' 문장을 찾지 못해 무주택 요건 구분을 확인하지 못함 — 전체 특별공급 트랙에 household-status 조건을 반영하지 못함",
    );
    return {};
  }
  const windowStart = anchorMatch.index + anchorMatch[0].length;
  const window = flat.slice(windowStart, windowStart + 500);
  const idxComp = window.indexOf("무주택세대구성원 요건");
  const idxHouse = window.indexOf("무주택세대주 요건");
  const anchors: { idx: number; label: "무주택세대구성원" | "무주택세대주" }[] = [];
  if (idxComp >= 0) anchors.push({ idx: idxComp, label: "무주택세대구성원" });
  if (idxHouse >= 0) anchors.push({ idx: idxHouse, label: "무주택세대주" });
  anchors.sort((a, b) => a.idx - b.idx);
  if (anchors.length === 0) {
    warnings.push("무주택세대구성원 요건/무주택세대주 요건 목록 문장을 찾지 못함 — 무주택 요건 구분을 확인하지 못함");
    return {};
  }

  const result: Partial<Record<SpecialSupplyKey, "무주택세대구성원" | "무주택세대주">> = {};
  for (const key of ALL_SPECIAL_KEYS) {
    const idx = window.indexOf(key);
    const matched = idx >= 0 ? anchors.find((a) => idx < a.idx) : undefined;
    if (!matched) {
      warnings.push(`${key} 특별공급의 무주택 요건(세대구성원/세대주 구분)을 문서에서 확인하지 못함 — 사람 확인 필요`);
      continue;
    }
    result[key] = matched.label;
  }
  return result;
}

/**
 * 청약통장 요건은 "기관추천/다자녀가구/신혼부부"(그룹A, 6개월대)와 "노부모부양/
 * 생애최초/신생아"(그룹B, 1순위 수준 요건) 두 묶음으로 나뉜다 — 브라운스톤 월곡
 * 센트럴(11쪽)·천안 아이파크 시티 3단지·더샵 여주역더퍼스트 3건 모두에서 이 묶음
 * 자체는 동일하게 확인됨(달라지는 건 요건 안의 개월수뿐 — 6/12/24개월로 문서마다
 * 다름, 위 household 요건과 달리 이 A/B 묶음 자체는 지금까지 3건 전부 일치).
 */
function parseSpecialSupplyGroups(
  text: string,
  warnings: ParseWarnings,
): { groupA?: SavingsSpec; groupB?: SavingsSpec } {
  const flat = text.replace(/\s+/g, " ");

  // 실측: "기관추천(장애인, 국가유공자 및 철거주택 소유자(도시재생 부지제공자)는
  // 청약통장 불필요)"처럼 괄호 안에 괄호가 중첩되어 있어 `\([^)]*\)`(괄호 안에 괄호
  // 없다고 가정)로는 첫 번째 닫는 괄호에서 잘못 끊긴다 — 비탐욕 `[\s\S]*?`로 다음
  // 앵커("/ 다자녀가구")까지 건너뛰게 한다.
  const groupAMarker = /기관추천\([\s\S]*?\)\s*\/\s*다자녀가구\s*\/\s*신혼부부\s*특별공급/;
  // 실측 정정(cheonan-ipark-city3, 2026-09-07): 브라운스톤·여주더샵은 "노부모부양 /
  // 생애최초 / 신생아 특별공급"(특별공급이 마지막에 한 번만 붙음)인데, 천안
  // 아이파크시티3은 "노부모부양 / 생애최초 특별공급 / 신생아 특별공급"(생애최초 뒤에도
  // 붙음)이라 항목별로 "특별공급" 접미사가 있어도/없어도 매칭되게 각 항목 뒤에
  // (?:\s*특별공급)?를 추가했다 — 원래 정규식은 이 변형을 못 잡아 "청약통장 자격요건
  // 문단을 찾지 못함"으로 조용히 빠지는 버그가 있었다.
  const groupBMarker =
    /노부모부양(?:\s*특별공급)?\s*\/\s*생애최초(?:\s*특별공급)?\s*\/\s*신생아\s*특별공급(?!\s*[:：])/;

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
// 실측 정정(cheonan-ipark-city3·yeoju-thesharp, 2026-09-07): 같은 문서 안에서도
// 재인용 위치에 따라 "만30세 미만 미혼자"와 "만30세 미만 미혼자 또는 유주택자"(뒤에
// 조건이 하나 더 붙음) 두 가지 라벨이 섞여 나온다 — 원래 정규식은 뒤 형태를 못 잡아서
// "가점표가 2회 인용되는데 값이 다르게 파싱됨" 오탐 경고를 냈다(실제 점수는 둘 다
// 0점으로 동일, 라벨만 다름). "또는 유주택자" 같은 부가조건을 옵션으로 허용한다.
const SPECIAL_ZERO_RE = /(만\d+세\s*미만\s*미혼자(?:\s*또는\s*유주택자)?)\s+(\d+)\b/;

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
  // 실측 정정(cheonan-ipark-city3·yeoju-thesharp): 재인용마다 "만30세 미만 미혼자" 라벨에
  // "또는 유주택자" 같은 부가설명이 붙거나 안 붙거나 하는 등 label 문구 자체는 인용마다
  // 미세하게 달라질 수 있다(3건 모두에서 확인). 그건 점수 값의 불일치가 아니므로
  // label을 빼고 minValue/points만 비교한다 — 그래야 진짜 값 불일치만 잡아낸다.
  if (anchors.length > 1) {
    const secondItems = parseBlockAt(anchors[1].index ?? 0);
    const stripLabel = (items: ScoreItem[]) => items.map((i) => i.tiers.map((t) => ({ minValue: t.minValue, points: t.points })));
    const same =
      secondItems &&
      secondItems.length === firstItems.length &&
      JSON.stringify(stripLabel(secondItems)) === JSON.stringify(stripLabel(firstItems));
    if (!same) {
      warnings.push("가점제 배점표가 문서 내에서 2회 이상 인용되는데 값(구간 하한/점수)이 서로 다르게 파싱됨 — 원문 재확인 필요");
    }
  }

  warnings.push(
    "청약가점제(무주택기간32/부양가족수35/입주자저축가입기간17=84점) 배점표는 「주택공급에 관한 규칙」 별표1의2를 인용한 전국 공통 법정 표다. " +
      "브라운스톤 월곡 센트럴·천안 아이파크 시티 3단지·더샵 여주역더퍼스트 서로 다른 시행사 3건에서 84점 만점·17개 구간 값이 전부 일치하는 것을 " +
      "실측 교차검증했다(각 문서 내부 재인용 " +
      anchors.length +
      "회 상호 대조 포함) — 전국 공통 법정 표라는 확신도가 크게 높아졌지만, 그래도 이 값을 상수로 하드코딩하지 않고 매 문서에서 " +
      "재추출한다(법 개정 시 문서가 먼저 반영되므로).",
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

const SPECIAL_SUPPLY_TYPES: { key: SpecialSupplyKey; label: string; group: "A" | "B" }[] = [
  { key: "기관추천", label: "기관추천 특별공급", group: "A" },
  { key: "다자녀가구", label: "다자녀가구 특별공급", group: "A" },
  { key: "신혼부부", label: "신혼부부 특별공급", group: "A" },
  { key: "노부모부양", label: "노부모부양 특별공급", group: "B" },
  { key: "생애최초", label: "생애최초 특별공급", group: "B" },
  { key: "신생아", label: "신생아 특별공급", group: "B" },
];

const INCOME_OR_ASSET_TYPES: Record<string, { startRe: RegExp; nextRe?: RegExp }> = {
  신혼부부: { startRe: /4-3\s*신혼부부\s*특별공급/, nextRe: /4-4\s*노부모부양\s*특별공급/ },
  생애최초: { startRe: /4-5\s*생애최초\s*특별공급/, nextRe: /4-6\s*신생아\s*특별공급/ },
  신생아: { startRe: /4-6\s*신생아\s*특별공급/, nextRe: /5\s*일반공급\s*\(/ },
};

/**
 * 실측 정정(cheonan-ipark-city3·yeoju-thesharp, 2026-09-07): mod02 최초 버전은
 * 브라운스톤(서울) 1건만 보고 residency 조건을 "서울특별시 또는 수도권(인천광역시,
 * 경기도)"로 하드코딩했다. 천안·여주 문서는 당연히 해당 지역명이 다르고(충청남도
 * 천안시, 경기도 여주시 등), 이 하드코딩을 그대로 뒀다면 서울 밖 공고문마다 완전히
 * 틀린 거주지 조건을 조용히 만들어냈을 것이다 — 실측으로 잡은 심각한 버그.
 *
 * 대신 표지(1쪽)의 "주택유형/해당지역/기타지역/규제지역여부" 표(3건 모두 동일한
 * 구조로 존재, 헤더 텍스트로 앵커링)에서 실제 지역명을 읽어온다. "해당지역"은 우선
 * 자격이 있는 지역, "기타지역"은 그 다음 우선순위 지역이며, 이 표에 나열된 지역
 * 출신만 신청할 수 있는 것으로 보인다(신청 자체가 이 두 지역 중 하나로 제한됨).
 */
interface RegionInfo {
  eligibleRegion: string;
  otherRegion?: string;
}

function parseRegionInfo(pdf: PdfExtraction, warnings: ParseWarnings): RegionInfo | undefined {
  for (const page of pdf.pages.slice(0, 3)) {
    for (const table of page.tables) {
      const headerRowIdx = table.findIndex(
        (row) =>
          findColIdx(row, /^해당지역$/) >= 0 &&
          findColIdx(row, /^기타지역$/) >= 0 &&
          row.some((c) => c && /규제지역여부/.test(normCell(c))),
      );
      if (headerRowIdx < 0) continue;
      const headerRow = table[headerRowIdx];
      const dataRow = table[headerRowIdx + 1];
      if (!dataRow) continue;
      const eligibleIdx = findColIdx(headerRow, /^해당지역$/);
      const otherIdx = findColIdx(headerRow, /^기타지역$/);
      const eligibleRegion = dataRow[eligibleIdx]?.replace(/\s+/g, " ").trim();
      if (!eligibleRegion) continue;
      const otherRegion = otherIdx >= 0 ? dataRow[otherIdx]?.replace(/\s+/g, " ").trim() : undefined;
      return { eligibleRegion, otherRegion: otherRegion || undefined };
    }
  }
  warnings.push(
    "표지의 '해당지역/기타지역/규제지역여부' 거주지 요건 표를 찾지 못함 — 모든 트랙의 residency 조건에 실제 지역명을 반영하지 못하고 일반 문구로 대체함(사람 확인 필요)",
  );
  return undefined;
}

function regionConditionText(info: RegionInfo | undefined): string {
  if (!info) return "공고문에서 거주지역 요건을 자동으로 확인하지 못함(원문의 해당지역/기타지역 참고 필요)";
  return info.otherRegion ? `${info.eligibleRegion} 또는 ${info.otherRegion}` : info.eligibleRegion;
}

/**
 * 실측 정정(cheonan-ipark-city3·yeoju-thesharp, 2026-09-07): mod02 최초 버전은
 * "사업주체 현황"이라는 고정 섹션 제목으로 페이지를 찾았는데, 이번 2건은 섹션
 * 제목이 각각 "사업주체 및 사업관계자"(천안), "15 사업주체 및 사업관계자"(여주,
 * 신탁방식이라 "시행수탁자"/"시행위탁자"/"시공사" 3열)로 달라 페이지를 못 찾고
 * agency가 통째로 "unknown"이 되는 버그가 있었다. 섹션 제목 문구에 의존하지 않고
 * 표 구조 자체("구분" 헤더 행에 "사업주체"를 포함하는 열이 있고, 그 아래 "상호"
 * 행이 있는 표)로 직접 찾도록 일반화했다 — 3건 모두 이 구조(구분/상호/법인등록번호/
 * 주소 행, 사업주체 계열 열) 자체는 동일했다.
 */
function parseAgency(pdf: PdfExtraction, warnings: ParseWarnings): string | undefined {
  for (const page of pdf.pages) {
    for (const table of page.tables) {
      // 실측 정정(yeoju-thesharp, 2026-09-07): 이 문서는 신탁방식이라 표 첫 열이
      // "구분"이 아니라 곧바로 "사업주체(시행수탁자)"로 시작한다("구분/시행위탁자/
      // 시공사" 열 구성 없이 "사업주체(시행수탁자)/시행위탁자/시공사" 3열). "구분"
      // 열이 있다고 가정하면 이 표를 놓친다 — 대신 "사업주체로 시작하는 셀"과
      // "시공사인 셀"이 같은 행에 있는지로 헤더 행을 찾는다(4건 모두 이 두 열은
      // 항상 같은 행에 존재).
      // 실측 일반화(울산다운2 신혼희망타운, LH, 2026-09-10): 이 문서(공공주택,
      // LH)는 헤더 셀이 "시공사"가 아니라 "시공업체(사업자등록번호)"다 — 민영주택
      // 4건은 전부 "시공사"였는데 LH 공공주택 표는 다른 용어를 쓴다는 뜻. 정확일치
      // 대신 "시공(사|업체)" 접두 매칭으로 완화해서 두 표현 다 잡는다(기존 "시공사"
      // 정확매치는 이 완화된 패턴의 부분집합이라 기존 문서 인식에는 영향 없음).
      const headerRowIdx = table.findIndex(
        (row) =>
          row.some((c) => c && /^사업주체/.test(normCell(c))) && row.some((c) => c && /^시공(사|업체)/.test(normCell(c))),
      );
      if (headerRowIdx < 0) continue;
      const headerRow = table[headerRowIdx];
      const agencyColIdx = headerRow.findIndex((c) => c && /^사업주체/.test(normCell(c)));
      if (agencyColIdx < 0) continue;
      // 실측(울산다운2 신혼희망타운, LH): "상호"/"법인등록번호" 행 구분 없이 한
      // 셀에 "한국토지주택공사 부산울산지역본부\n(605-82-11744)"처럼 상호와
      // 사업자등록번호가 줄바꿈으로 함께 들어있다 — 첫 줄만 취하면 상호만 깔끔하게
      // 남는다(줄바꿈이 없는 기존 문서에서는 이 split이 아무 효과가 없어 안전함).
      const firstLine = (s: string) => s.split("\n")[0]?.trim() ?? "";
      // 우선 "상호"라고 명시된 행을 찾되(브라운스톤·천안), 실측(의왕역 SK VIEW
      // 무순위): 이 표의 왼쪽 라벨 열("상호"/"법인등록번호"/"주소")이 pdfplumber
      // 표 추출 시 통째로 None이 되어 라벨 자체가 없는 경우가 있다 — 이때는
      // "숫자·공백·하이픈만으로 된 값(법인등록번호로 추정)"이 아닌 첫 데이터 행을
      // 상호로 간주한다(사업주체 표는 항상 상호→법인등록번호→주소 순으로 나온다는
      // 점을 이용, 이번 4건 모두 이 순서였음).
      const explicitRow = table.find((r, i) => i > headerRowIdx && normCell(r[0]) === "상호");
      if (explicitRow) {
        const value = explicitRow[agencyColIdx]?.trim();
        if (value) return firstLine(value);
      }
      for (let i = headerRowIdx + 1; i < table.length; i++) {
        const cell = table[i][agencyColIdx]?.trim();
        if (cell && !/^[\d\s-]+$/.test(cell)) return firstLine(cell);
      }
    }
  }
  warnings.push(
    "사업주체(시행사) 이름을 찾지 못함 — '구분/상호/법인등록번호/주소' 형태의 사업주체 표를 이 문서에서 찾지 못했거나 표 구조가 다름",
  );
  return undefined;
}

function buildSpecialSupplyTracks(
  text: string,
  groups: { groupA?: SavingsSpec; groupB?: SavingsSpec },
  householdByType: Partial<Record<SpecialSupplyKey, "무주택세대구성원" | "무주택세대주">>,
  regionText: string,
  warnings: ParseWarnings,
) {
  const tracks = [] as HousingProgram["eligibilityTracks"];
  for (const def of SPECIAL_SUPPLY_TYPES) {
    const savings = def.group === "A" ? groups.groupA : groups.groupB;
    const household = householdByType[def.key];
    const conditions: RuleCondition[] = [{ type: "residency", region: regionText }];
    if (household) {
      conditions.push({ type: "household-status", value: household });
    } else {
      conditions.push({
        type: "custom",
        description: "무주택 요건(무주택세대구성원/무주택세대주 구분)을 문서에서 자동으로 확인하지 못함 — 사람 확인 필요",
      });
    }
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

function buildGeneralSupplyTracks(
  general: { rank1Months?: number; rank2AnyAccount: boolean },
  regionText: string,
  warnings: ParseWarnings,
) {
  const tracks: HousingProgram["eligibilityTracks"] = [];
  const rank1Conditions: RuleCondition[] = [
    { type: "residency", region: regionText },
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
    { type: "residency", region: regionText },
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

  const agency = parseAgency(pdf, warnings);

  const regionInfo = parseRegionInfo(pdf, warnings);
  const regionText = regionConditionText(regionInfo);

  const groups = parseSpecialSupplyGroups(text, warnings);
  const householdByType = parseHouseholdStatusByType(text, warnings);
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

  const eligibilityTracks = [
    ...buildSpecialSupplyTracks(text, groups, householdByType, regionText, warnings),
    ...buildGeneralSupplyTracks(general, regionText, warnings),
  ];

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
  if (subtype === "sinhonhuimang-fcfs-notice") {
    const { program, supplyUnits } = parseSinhonhuimangFcfsNotice(pdf);
    return { subtype, program, supplyUnits, contactPhones, warnings: program.parseWarnings ?? [] };
  }

  return {
    subtype: "unknown",
    program: null,
    supplyUnits: [],
    contactPhones,
    warnings: ["청약홈 APT '정식 공고'/'무순위(사후) 공고'/'신혼희망타운 선착순 공고' 서식으로 인식되지 않음 — Tier C(메타데이터만)로 처리해야 함"],
  };
}
