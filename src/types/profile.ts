/**
 * 신청자 한 명의 정보를 담는 단일 평면(flat) 타입.
 *
 * 이전 버전(Tier A/B/C 규칙 기반 엔진)은 "자격 판정에 필요한 최소 입력(BaseProfile)"과
 * "배점 계산에만 필요한 선택 입력(ScoringDetail)"을 단계별로 나눠 받았다. 지금은 AI가
 * 공고문 원문 전체를 읽고 유형별 판정을 내리는 구조라 그 2단계 구분이 의미가 없어졌고,
 * 모든 필드를 한 화면(ProfileForm)에서 한 번에 받는다 — 대신 사용자가 모르거나 해당 없는
 * 항목은 비워둘 수 있도록 전부 optional로 둔다("모른다"를 빈 값으로 자연스럽게 표현).
 *
 * 필드 구성은 국토교통부 「주택공급에 관한 규칙」의 일반공급 가점제(무주택기간·
 * 부양가족수·청약통장 가입기간)와 주요 특별공급 유형(신혼부부·생애최초·다자녀가구·
 * 노부모부양·기관추천 일부)의 통상적인 판단 기준을 포괄하도록 잡았다. 모든 공고문의
 * 모든 특별공급 유형을 다 담지는 못하므로, 여기 없는 조건은 AI가 공고문 원문에서 직접
 * 읽어 caveats로 안내해야 한다(engine/gajeom.ts, app/api/diagnose/route.ts 참고).
 */

export type MaritalStatus = "미혼" | "예비신혼" | "기혼";
export type HousingOwnership = "무주택세대구성원" | "1주택자" | "2주택 이상";
export type SavingsAccountType = "청약저축" | "청약예금" | "청약종합저축" | "청년 주택드림 청약통장" | "없음";

export interface ApplicantProfile {
  // ── 기본 정보 ──────────────────────────────────────────────
  /** YYYY-MM-DD. 만나이·무주택기간 기산에 쓰인다. */
  birthDate?: string;
  maritalStatus?: MaritalStatus;
  /** 기혼·예비신혼일 때만 의미 있음(혼인신고 예정일 포함). 신혼부부 특공의
   *  "혼인기간 7년 이내" 판단과 무주택기간 기산일(만30세 이전 혼인 시)에 쓰인다. */
  marriageRegisteredOn?: string;
  /** 세대주 여부. 특별공급 상당수가 "세대주"를 조건으로 건다. */
  isHouseholder?: boolean;
  /** 본인 포함 세대원 수. */
  householdSize?: number;

  // ── 주택 소유 현황 ─────────────────────────────────────────
  housingOwnership?: HousingOwnership;
  /** 과거(현재는 처분 완료) 주택을 소유한 적이 있는지 — 무주택기간 기산일 보정과
   *  생애최초 특공 결격 여부 판단에 쓰인다. */
  previouslyOwnedHome?: boolean;
  /** previouslyOwnedHome이 true일 때만 의미 있음. YYYY-MM-DD(처분일). */
  homeDisposedOn?: string;

  // ── 거주지역 ───────────────────────────────────────────────
  /** 자유 입력. 예: "서울특별시 노원구". 해당지역 우선공급·거주요건 판단에 AI가 참고. */
  residenceAddress?: string;
  /** 현재 거주지 최종 전입일. YYYY-MM-DD. 연속거주기간 계산용. */
  residenceSince?: string;

  // ── 소득·자산 ──────────────────────────────────────────────
  /** 가구원 전체 합산 세전 월소득(원). 본인 소득만이 아님. */
  householdMonthlyIncomeWon?: number;
  dualIncome?: boolean;
  totalAssetWon?: number;
  vehicleValueWon?: number;

  // ── 청약통장 ───────────────────────────────────────────────
  accountType?: SavingsAccountType;
  /** YYYY-MM-DD. */
  accountJoinedOn?: string;
  /** 약정 납입횟수(회). 가입일로부터 역산 추정은 중도해지·연체 등으로 부정확할 수
   *  있어 직접 입력받는다. */
  accountInstallments?: number;

  // ── 가구원·자녀 (가점·특별공급 가산 판단용) ───────────────────
  /** 부양가족수(가점제용, 신청자 본인 제외, 태아 포함). householdSize와는 다른 개념. */
  dependentsCount?: number;
  minorChildrenCount?: number;
  /** 2023.3.28. 이후 출생(태아 포함) 자녀 수 — 출산가구 가산 판단용. */
  childrenBornAfter20230328?: number;

  // ── 특별공급 해당사항 (다중 체크) ──────────────────────────────
  /** 세대구성원 전원이 과거 주택을 소유한 적 없음(생애최초 특공의 핵심 요건 중 하나). */
  neverOwnedHomeHouseholdWide?: boolean;
  /** 만 65세 이상 직계존속을 3년 이상 부양 중(노부모부양 특공). */
  supportsElderlyParent3YearsPlus?: boolean;
  /** 장애인·국가유공자·철거주택 소유자 등 기관추천 특별공급 대상일 가능성이 있음
   *  (세부 유형은 AI가 공고문과 대조해 판단). */
  institutionalRecommendationCandidate?: boolean;
  isBasicLivelihoodRecipient?: boolean;
  isMedicalAidRecipient?: boolean;
  isNearPovertyClass?: boolean;
  hasDisabilityRegistered?: boolean;
}
