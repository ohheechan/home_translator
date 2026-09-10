import type { HousingProgram, ScoreItem, ScoreMetric, ScoreRubric } from "../types/program";
import type { UserProfile } from "../types/profile";
import { evaluateCondition, type ResolvedContext } from "./eligibility";
import { addYears, ageInYears, yearsBetween } from "./date";

/**
 * Step 5: 배점 계산 엔진. ScoreRubric/ScoreItem만 보고 동작하며(program.ts에
 * "sh-jangi-jeonse-51" 언급이 없는 것처럼) 여기도 특정 공고 이름을 언급하지 않는다.
 *
 * 세 가지가 아니라 네 가지 결과를 구분한다: computed(계산됨) / not-applicable(그
 * 항목 자체가 해당 없음 — 0점이 맞는 답) / unknown(계산에 필요한 정보가 없음 — 0점
 * 취급하되 "몰라서 0"이라는 걸 화면에 알려야 함). eligibility.ts의 pass/fail/unknown
 * 구분과 같은 이유: "모른다"를 "0점"으로 조용히 뭉개면 사용자가 실제보다 낮은 점수를
 * 보고 오해할 수 있다.
 */

export type ItemScoreStatus = "computed" | "not-applicable" | "unknown";

export interface ItemScoreResult {
  itemId: string;
  criterion: string;
  points: number;
  status: ItemScoreStatus;
  note?: string;
}

export interface RubricScoreResult {
  rubricId: string;
  items: ItemScoreResult[];
  penalties: ItemScoreResult[];
  subtotal: number; // items 합
  penaltyTotal: number; // penalties 합(음수)
  total: number;
  /** 하나라도 unknown이 섞여 있으면 total을 "확정 점수"로 표시하면 안 된다. */
  hasUnknown: boolean;
}

export interface ScoringContext {
  asOfDate?: string; // 기본값 program.noticeDate
  /**
   * 실측 추가(mod04, 강원횡성 통합공공임대주택): SH는 우선공급·일반공급(일반)이
   * 배점표를 공유해서 appliesWhen만으로(household-status 등, 프로필 필드) 배점표를
   * 골랐지만, 이 문서는 우선공급엔 배점표가 있고 일반공급엔 아예 없다(신생아
   * 우선추첨+잔여추첨, 배점 없음) — "지금 어느 공급방식을 보고 있는지"가
   * 프로필만으로는 알 수 없는 정보라 eligibility.ts의 EvaluationContext.
   * desiredSupplyMethod와 같은 이름·같은 역할로 여기에도 추가했다.
   */
  desiredSupplyMethod?: string;
}

type MetricValue =
  | { kind: "numeric"; value: number }
  | { kind: "categorical"; categories: string[] }
  | { kind: "not-applicable"; note?: string }
  | { kind: "unknown"; note: string };

export function computeScore(
  profile: UserProfile,
  program: HousingProgram,
  ctx: ScoringContext = {},
): RubricScoreResult | { status: "no-rubric"; note: string } {
  const asOfDate = ctx.asOfDate ?? program.noticeDate;
  const rubric = pickApplicableRubric(program, profile, asOfDate, ctx.desiredSupplyMethod);
  if (!rubric) {
    return { status: "no-rubric", note: "적용할 배점표를 찾지 못했습니다." };
  }
  const items = rubric.items.map((item) => scoreItem(item, profile, asOfDate));
  const penalties = (rubric.penalties ?? []).map((item) => scoreItem(item, profile, asOfDate));
  const subtotal = items.reduce((sum, i) => sum + i.points, 0);
  const penaltyTotal = penalties.reduce((sum, i) => sum + i.points, 0);
  return {
    rubricId: rubric.id,
    items,
    penalties,
    subtotal,
    penaltyTotal,
    total: subtotal + penaltyTotal,
    hasUnknown: [...items, ...penalties].some((i) => i.status === "unknown"),
  };
}

/**
 * "가장 구체적인 배점표"를 우선한다: appliesWhen이 비어 있지 않은 배점표 중 하나라도
 * 조건이 전부 pass면 그걸 쓰고, 없으면 appliesWhen이 빈(=기본값) 배점표로 떨어진다.
 * 데이터 배열 순서에 의존하지 않도록 일부러 이렇게 짰다(sh-jangi-jeonse-51.ts의
 * sr-general.appliesWhen 코멘트 참고).
 */
function pickApplicableRubric(program: HousingProgram, profile: UserProfile, asOfDate: string, desiredSupplyMethod?: string): ScoreRubric | undefined {
  const ctx: ResolvedContext = { asOfDate, desiredSupplyMethod };
  const specific = program.scoreRubrics.filter((r) => r.appliesWhen.length > 0);
  const matched = specific.find((r) => r.appliesWhen.every((c) => evaluateCondition(c, profile, ctx).status === "pass"));
  if (matched) return matched;
  return program.scoreRubrics.find((r) => r.appliesWhen.length === 0);
}

function scoreItem(item: ScoreItem, profile: UserProfile, asOfDate: string): ItemScoreResult {
  const value = computeMetricValue(item.metric, profile, asOfDate);
  const base = { itemId: item.id, criterion: item.criterion };

  if (value.kind === "not-applicable") return { ...base, points: 0, status: "not-applicable", note: value.note };
  if (value.kind === "unknown") return { ...base, points: 0, status: "unknown", note: value.note };

  if (value.kind === "numeric") {
    const points = pointsForNumericTier(item, value.value);
    if (points == null) {
      return {
        ...base,
        points: 0,
        status: "unknown",
        note: `값 ${value.value}에 해당하는 배점 구간을 찾지 못했습니다(공고문에 그 구간이 명시돼 있지 않을 수 있음).`,
      };
    }
    return { ...base, points, status: "computed" };
  }

  // categorical
  const points = pointsForCategoryTier(item, value.categories);
  if (points == null) return { ...base, points: 0, status: "not-applicable", note: "해당하는 특별자격이 없습니다." };
  return { ...base, points, status: "computed" };
}

function pointsForNumericTier(item: ScoreItem, value: number): number | undefined {
  const eligible = item.tiers.filter((t) => t.matchesAnyOf == null && value >= t.minValue);
  if (eligible.length === 0) return undefined;
  return eligible.reduce((best, t) => (t.minValue > best.minValue ? t : best)).points;
}

function pointsForCategoryTier(item: ScoreItem, categories: string[]): number | undefined {
  const matched = item.tiers.find((t) => t.matchesAnyOf?.some((c) => categories.includes(c)));
  return matched?.points;
}

function computeMetricValue(metric: ScoreMetric, profile: UserProfile, asOfDate: string): MetricValue {
  const { base, detail } = profile;
  switch (metric.type) {
    case "seoul-residency-years":
      if (!detail?.seoulLastMoveInDate) return { kind: "unknown", note: "서울시 최종 전입일 미입력" };
      return { kind: "numeric", value: yearsBetween(detail.seoulLastMoveInDate, asOfDate) };

    case "homeless-period-years": {
      if (!detail?.birthDate) return { kind: "unknown", note: "생년월일 미입력" };
      const age = ageInYears(detail.birthDate, asOfDate);
      if (base.maritalStatus === "미혼" && age < 30) {
        return { kind: "not-applicable", note: "만30세 미만 미혼신청자는 무주택기간 점수가 없습니다." };
      }
      const basis = detail.homelessPeriodBasis;
      let start = addYears(detail.birthDate, 30);
      if (basis?.marriedBeforeAge30) {
        if (!basis.marriageRegisteredOn) return { kind: "unknown", note: "혼인신고일 미입력" };
        start = basis.marriageRegisteredOn;
      }
      if (basis?.previouslyOwnedHome) {
        if (!basis.homeDisposedOn) return { kind: "unknown", note: "주택 처분일 미입력" };
        if (basis.homeDisposedOn > start) start = basis.homeDisposedOn;
      }
      return { kind: "numeric", value: yearsBetween(start, asOfDate) };
    }

    case "applicant-age":
      if (!detail?.birthDate) return { kind: "unknown", note: "생년월일 미입력" };
      return { kind: "numeric", value: ageInYears(detail.birthDate, asOfDate) };

    case "dependents-count":
      if (detail?.dependentsCount == null) return { kind: "unknown", note: "부양가족수 미입력" };
      return { kind: "numeric", value: detail.dependentsCount };

    case "minor-children-count":
      if (detail?.minorChildrenCount == null) return { kind: "unknown", note: "미성년자녀수 미입력" };
      return { kind: "numeric", value: detail.minorChildrenCount };

    // mod02(청약홈 APT 파서)에서 추가된 메트릭. 다자녀가구 특별공급 자체 배점표는
    // 아직 파서가 구조화하지 않고(applyhome-apt.ts 경고 참고), 이 두 메트릭도 프로필
    // 스키마(UserProfile)에 대응 필드가 없어 계산할 수 없다 — "0점"으로 조용히
    // 뭉개지 않고 unknown으로 명시한다.
    case "infant-children-count":
      return { kind: "unknown", note: "영유아 자녀수 계산 로직이 아직 구현되지 않았습니다(mod02 알려진 갭)." };

    case "regional-residency-years":
      // 실측 구현(mod04, 강원횡성 통합공공임대주택 29~30쪽): mod02에서는 타입만
      // 추가되고 미구현 상태였다. profile.ts에 추가된 regionLastMoveInDate로
      // seoul-residency-years와 동일한 방식(전입일~기준일 연수)으로 계산한다.
      // "해당 지역"이 어디인지는 공고문마다 다르므로(이 문서는 횡성군) ScoreItem.
      // criterion 문구로만 구분하고 프로필 필드는 공용으로 하나만 둔다.
      if (!detail?.regionLastMoveInDate) return { kind: "unknown", note: "해당 지역 최종 전입일 미입력" };
      return { kind: "numeric", value: yearsBetween(detail.regionLastMoveInDate, asOfDate) };

    case "savings-installments":
      if (base.installments == null) return { kind: "unknown", note: "청약통장 납입횟수 미입력" };
      return { kind: "numeric", value: base.installments };

    case "savings-membership-years":
      if (!base.joinedOn) return { kind: "unknown", note: "청약통장 가입일 미입력" };
      return { kind: "numeric", value: yearsBetween(base.joinedOn, asOfDate) };

    case "special-category-match":
      return { kind: "categorical", categories: detail?.specialCategories ?? [] };

    case "prior-contract-elapsed-years": {
      const h = detail?.priorLongTermLeaseHistory;
      if (!h) return { kind: "unknown", note: "임대차계약 이력 정보 미입력" };
      if (!h.hasHistory) return { kind: "not-applicable" };
      if (!h.contractedOn) return { kind: "unknown", note: "계약 시점 미입력" };
      return { kind: "numeric", value: yearsBetween(h.contractedOn, asOfDate) };
    }
  }
}
