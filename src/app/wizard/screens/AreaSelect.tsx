"use client";

import { useMemo, useState } from "react";
import type { Step, WizardState } from "../types";
import type { RuleCondition } from "../../../types/program";

interface Props {
  state: WizardState;
  update: (p: Partial<WizardState>) => void;
  goTo: (s: Step) => void;
}

type AreaCondition = Extract<RuleCondition, { type: "area-range" }>;

function formatAreaRange(c: AreaCondition): string {
  if (c.minM2 != null && c.maxM2 != null) {
    return `${c.minM2}㎡${c.minExclusive ? "초과" : "이상"} ${c.maxM2}㎡${c.maxExclusive ? "미만" : "이하"}`;
  }
  if (c.maxM2 != null) return `${c.maxM2}㎡${c.maxExclusive ? "미만" : "이하"}`;
  if (c.minM2 != null) return `${c.minM2}㎡${c.minExclusive ? "초과" : "이상"}`;
  return "면적 미상";
}

/** 사용자에게는 라벨(예: "60㎡초과 85㎡이하")만 보여주고, 판정 엔진에는 그 구간 안에
 *  들어가는 대표 숫자 하나를 넘긴다 — RuleCondition.area-range는 범위 비교라 특정 값이
 *  필요하다(engine/eligibility.ts evaluateCondition 참고). */
function representativeArea(c: AreaCondition): number {
  const minB = c.minM2 != null ? c.minM2 + (c.minExclusive ? 0.5 : 0) : undefined;
  const maxB = c.maxM2 != null ? c.maxM2 - (c.maxExclusive ? 0.5 : 0) : undefined;
  if (minB != null && maxB != null) return Math.round(((minB + maxB) / 2) * 10) / 10;
  if (minB != null) return minB + 1;
  if (maxB != null) return maxB;
  return 60;
}

export default function AreaSelect({ state, update, goTo }: Props) {
  const program = state.doc?.program;
  const [supplyMethod, setSupplyMethod] = useState<string | undefined>(state.desiredSupplyMethod);
  const [areaKey, setAreaKey] = useState<string | undefined>(undefined);

  const supplyMethods = useMemo(() => {
    if (!program) return [];
    const set = new Set<string>();
    for (const t of program.eligibilityTracks) {
      const c = t.conditions.find((c): c is Extract<RuleCondition, { type: "supply-method" }> => c.type === "supply-method");
      if (c) set.add(c.value);
    }
    return [...set];
  }, [program]);

  // 실측(SH 장기전세주택2·미리내집 파서, src/parser/sh-jangi-jeonse2.ts): 이 상품은
  // 신청자격이 공급방식(공사건설형/매입형)으로 갈리지 않아 어떤 트랙에도
  // "supply-method" 조건이 붙지 않는다 — supplyMethods가 항상 빈 배열이다. 기존
  // 로직(SH 장기전세1)은 공급방식을 먼저 고르지 않으면 면적 칩 자체가 안 보였는데,
  // 그러면 이 상품은 선택할 공급방식이 없어 위저드가 area-select 화면에서 막힌다.
  // 그래서 "이 공고에 공급방식 구분이 아예 없으면" 그 선택 단계를 건너뛰고 바로
  // 면적을 고르게 한다 — SH1처럼 supplyMethods가 있는 공고의 동작은 그대로다.
  const hasSupplyMethods = supplyMethods.length > 0;

  const areaOptions = useMemo(() => {
    if (!program) return [];
    if (hasSupplyMethods && !supplyMethod) return [];
    const seen = new Map<string, AreaCondition>();
    for (const t of program.eligibilityTracks) {
      if (hasSupplyMethods) {
        const sm = t.conditions.find((c): c is Extract<RuleCondition, { type: "supply-method" }> => c.type === "supply-method");
        if (sm?.value !== supplyMethod) continue;
      }
      const area = t.conditions.find((c): c is AreaCondition => c.type === "area-range");
      if (!area) continue;
      const key = JSON.stringify(area);
      if (!seen.has(key)) seen.set(key, area);
    }
    return [...seen.entries()];
  }, [program, supplyMethod, hasSupplyMethods]);

  function handleNext() {
    const selected = areaOptions.find(([key]) => key === areaKey);
    if ((hasSupplyMethods && !supplyMethod) || !selected) return;
    update({ desiredSupplyMethod: supplyMethod, desiredAreaM2: representativeArea(selected[1]) });
    goTo("profile1");
  }

  return (
    <div>
      <h1>어떤 유형을 희망하세요?</h1>
      <p className="lead">공급방식과 희망 면적에 따라 신청 가능한 순위와 기준이 달라져요.</p>
      <div className="card">
        {hasSupplyMethods && (
          <>
            <label>공급방식</label>
            <div className="chips">
              {supplyMethods.map((sm) => (
                <button
                  key={sm}
                  type="button"
                  className={`chip ${supplyMethod === sm ? "selected" : ""}`}
                  onClick={() => {
                    setSupplyMethod(sm);
                    setAreaKey(undefined);
                  }}
                >
                  {sm}
                </button>
              ))}
            </div>
          </>
        )}

        {(!hasSupplyMethods || supplyMethod) && (
          <>
            <label>희망 면적</label>
            <div className="chips">
              {areaOptions.map(([key, area]) => (
                <button
                  key={key}
                  type="button"
                  className={`chip ${areaKey === key ? "selected" : ""}`}
                  onClick={() => setAreaKey(key)}
                >
                  {formatAreaRange(area)}
                </button>
              ))}
            </div>
          </>
        )}
      </div>
      <button className="btn btn-primary" disabled={(hasSupplyMethods && !supplyMethod) || !areaKey} onClick={handleNext}>
        다음
      </button>
    </div>
  );
}
