import type { ApplicantProfile } from "../types/profile";
import { addYears, yearsBetween, ageInYears } from "./date";

/**
 * 민영주택 일반공급 1순위 "청약가점제" 계산기(84점 만점).
 *
 * 공고문마다 다른 임의의 기준이 아니라 국토교통부 「주택공급에 관한 규칙」 [별표 1]
 * 가점제 적용기준(제2조제8호 관련)에 정해진 전국 공통 고정 배점표다 — 그래서 이
 * 프로젝트의 다른 엔진(예전 eligibility.ts/scoring.ts)과 달리 공고문별 데이터 없이
 * 여기 하드코딩해도 안전하다. 세 항목(무주택기간/부양가족수/청약통장 가입기간) 모두
 * 2026-12-16 기준 law.go.kr 별표 원문(개정 2024.12.18)과 대조해 수치를 확인했다.
 *
 * 주의: 이 계산기는 "민영주택 일반공급 가점제" 한 가지 트랙에만 적용된다.
 * 특별공급·공공분양(순차제)·추첨제 등 다른 트랙은 이 점수와 무관하게 별도 기준으로
 * 판정되므로, 호출부(app/api/diagnose/route.ts)는 이 결과를 "참고용 가점"으로만
 * 쓰고 전체 진단을 이 점수 하나로 대체하면 안 된다.
 */

export type GajeomItemStatus = "computed" | "not-applicable" | "unknown";

export interface GajeomItemResult {
  label: string;
  points: number;
  maxPoints: number;
  status: GajeomItemStatus;
  note?: string;
}

export interface GajeomResult {
  /** 가점제 자체가 적용되지 않는 경우(유주택자 등) true. */
  notApplicable: boolean;
  notApplicableReason?: string;
  homelessPeriod: GajeomItemResult;
  dependents: GajeomItemResult;
  membershipPeriod: GajeomItemResult;
  total: number;
  maxTotal: 84;
  /** 세 항목 중 하나라도 unknown이면 total을 "확정 점수"로 보여주면 안 된다. */
  hasUnknown: boolean;
  sourceNote: string;
}

const SOURCE_NOTE =
  "출처: 「주택공급에 관한 규칙」 [별표 1] 가점제 적용기준(국가법령정보센터, 개정 2024.12.18 기준 확인) — 공고문마다 다른 수치가 아닌 전국 공통 고정 배점표입니다.";

/** 무주택기간: 1년 미만 2점부터 1년 단위로 2점씩 늘어 15년 이상 32점. */
function homelessPeriodPoints(years: number): number {
  if (years < 1) return 2;
  if (years >= 15) return 32;
  return Math.min(32, 2 + Math.floor(years) * 2);
}

/** 부양가족수: 0명 5점부터 1명당 5점씩 늘어 6명 이상 35점. */
function dependentsPoints(count: number): number {
  const c = Math.max(0, Math.min(6, count));
  return 5 + c * 5;
}

/** 청약통장 가입기간: 6개월 미만 1점, 이후 1년 단위로 1점씩 늘어 15년 이상 17점. */
function membershipPeriodPoints(years: number): number {
  if (years < 0.5) return 1;
  if (years >= 15) return 17;
  return Math.min(17, 2 + Math.floor(years));
}

export function computeGajeom(profile: ApplicantProfile, asOfISO: string = new Date().toISOString().slice(0, 10)): GajeomResult {
  if (profile.housingOwnership && profile.housingOwnership !== "무주택세대구성원") {
    const naItem = (label: string, maxPoints: number): GajeomItemResult => ({
      label,
      points: 0,
      maxPoints,
      status: "not-applicable",
      note: "가점제는 무주택세대구성원만 해당합니다.",
    });
    return {
      notApplicable: true,
      notApplicableReason: "청약가점제는 무주택세대구성원에게만 적용됩니다. 입력하신 주택 소유 현황상 가점제 대상이 아니며, 추첨제 등 다른 방식이 적용될 수 있습니다.",
      homelessPeriod: naItem("무주택기간", 32),
      dependents: naItem("부양가족수", 35),
      membershipPeriod: naItem("청약통장 가입기간", 17),
      total: 0,
      maxTotal: 84,
      hasUnknown: false,
      sourceNote: SOURCE_NOTE,
    };
  }

  // 무주택기간: 원칙상 "만 30세부터"(만30세 미만이고 미혼이면 0점) 기산하되,
  // 30세 이전 혼인신고를 했다면 혼인신고일부터, 과거 주택을 소유했다가 처분했다면
  // 처분일(더 늦은 쪽)부터 다시 기산한다.
  let homelessPeriod: GajeomItemResult;
  if (!profile.birthDate) {
    homelessPeriod = { label: "무주택기간", points: 0, maxPoints: 32, status: "unknown", note: "생년월일을 입력하지 않아 계산할 수 없습니다." };
  } else {
    const age = ageInYears(profile.birthDate, asOfISO);
    if (profile.maritalStatus === "미혼" && age < 30) {
      homelessPeriod = {
        label: "무주택기간",
        points: 0,
        maxPoints: 32,
        status: "not-applicable",
        note: "만 30세 미만 미혼 신청자는 무주택기간 점수가 없습니다(0점이 맞는 결과).",
      };
    } else {
      let start = addYears(profile.birthDate, 30);
      // 만 30세 이전에 혼인신고를 한 경우, 무주택기간은 생일(+30년)이 아니라
      // 혼인신고일부터 기산한다 — "현재 나이"가 아니라 "혼인신고 당시 나이"로
      // 판단해야 하므로 ageInYears(birthDate, marriageRegisteredOn)으로 계산한다.
      if (profile.marriageRegisteredOn && ageInYears(profile.birthDate, profile.marriageRegisteredOn) < 30) {
        start = profile.marriageRegisteredOn;
      }
      if (profile.previouslyOwnedHome) {
        if (!profile.homeDisposedOn) {
          homelessPeriod = { label: "무주택기간", points: 0, maxPoints: 32, status: "unknown", note: "과거 주택 처분일을 입력하지 않아 계산할 수 없습니다." };
          return finish(profile, homelessPeriod, asOfISO);
        }
        if (profile.homeDisposedOn > start) start = profile.homeDisposedOn;
      }
      const years = yearsBetween(start, asOfISO);
      homelessPeriod = { label: "무주택기간", points: homelessPeriodPoints(years), maxPoints: 32, status: "computed", note: `산정 기준일로부터 약 ${Math.max(0, years)}년` };
    }
  }

  return finish(profile, homelessPeriod, asOfISO);
}

function finish(profile: ApplicantProfile, homelessPeriod: GajeomItemResult, asOfISO: string): GajeomResult {
  const dependents: GajeomItemResult =
    profile.dependentsCount == null
      ? { label: "부양가족수", points: 0, maxPoints: 35, status: "unknown", note: "부양가족수를 입력하지 않아 계산할 수 없습니다." }
      : { label: "부양가족수", points: dependentsPoints(profile.dependentsCount), maxPoints: 35, status: "computed" };

  const membershipPeriod: GajeomItemResult = !profile.accountJoinedOn
    ? { label: "청약통장 가입기간", points: 0, maxPoints: 17, status: "unknown", note: "청약통장 가입일을 입력하지 않아 계산할 수 없습니다." }
    : {
        label: "청약통장 가입기간",
        points: membershipPeriodPoints(yearsBetween(profile.accountJoinedOn, asOfISO)),
        maxPoints: 17,
        status: "computed",
      };

  const items = [homelessPeriod, dependents, membershipPeriod];
  return {
    notApplicable: false,
    homelessPeriod,
    dependents,
    membershipPeriod,
    total: items.reduce((sum, i) => sum + i.points, 0),
    maxTotal: 84,
    hasUnknown: items.some((i) => i.status === "unknown"),
    sourceNote: SOURCE_NOTE,
  };
}
