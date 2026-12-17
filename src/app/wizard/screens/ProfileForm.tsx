"use client";

import { useState } from "react";
import type { Step, WizardState } from "../types";
import type { ApplicantProfile, HousingOwnership, MaritalStatus, SavingsAccountType } from "../../../types/profile";

interface Props {
  state: WizardState;
  update: (p: Partial<WizardState>) => void;
  goTo: (s: Step) => void;
}

function toggle<T>(value: T | undefined, next: T): T | undefined {
  return value === next ? undefined : next;
}

function numOrUndefined(s: string): number | undefined {
  if (s.trim() === "") return undefined;
  const n = Number(s);
  return Number.isFinite(n) ? n : undefined;
}

const ACCOUNT_TYPES: SavingsAccountType[] = ["청약종합저축", "청년 주택드림 청약통장", "청약저축", "청약예금", "없음"];

const ACCOUNT_TYPE_HELP: Record<SavingsAccountType, string> = {
  청약종합저축:
    "가장 흔한 통장이에요. 은행에서 '주택청약', '청약통장'이라는 이름으로 가입했다면 거의 이거예요. 국민주택·민영주택 어디든 쓸 수 있어요.",
  "청년 주택드림 청약통장":
    "청약종합저축의 청년 전용 버전이에요. 이자·세제 혜택이 더 크고 전용 대출과 연결되지만, 청약 가점·순위는 일반 청약종합저축과 똑같이 인정돼요. 통장 이름에 '주택드림'이 들어있다면 이거예요.",
  청약저축: "오래전에 가입한 통장이에요. 지금은 신규 가입이 안 되고, 예전부터 갖고 있던 경우에만 해당돼요.",
  청약예금: "역시 오래전 통장이에요. 민영주택(아파트) 청약용으로 쓰였고, 지금은 신규 가입이 안 돼요.",
  없음: "아직 청약통장이 없어요.",
};

export default function ProfileForm({ state, update, goTo }: Props) {
  const [p, setP] = useState<ApplicantProfile>(state.profile);

  function set<K extends keyof ApplicantProfile>(key: K, value: ApplicantProfile[K]) {
    setP((prev) => ({ ...prev, [key]: value }));
  }

  function handleNext() {
    update({ profile: p });
    goTo("upload");
  }

  return (
    <div>
      <h1>청약에 필요한 내 정보 입력</h1>
      <p className="lead">
        아는 만큼만 입력해도 괜찮아요. 모르거나 해당 없는 항목은 비워두면 AI가 그 부분은
        "정보 부족"으로 안내해요. 숫자는 추측해서 채우지 마세요.
      </p>

      <div className="card">
        <h2>기본 정보</h2>
        <label>생년월일</label>
        <input type="date" value={p.birthDate ?? ""} onChange={(e) => set("birthDate", e.target.value || undefined)} />

        <label>혼인 상태</label>
        <div className="chips">
          {(["미혼", "예비신혼", "기혼"] as MaritalStatus[]).map((m) => (
            <button key={m} type="button" className={`chip ${p.maritalStatus === m ? "selected" : ""}`} onClick={() => set("maritalStatus", toggle(p.maritalStatus, m))}>
              {m}
            </button>
          ))}
        </div>

        {(p.maritalStatus === "기혼" || p.maritalStatus === "예비신혼") && (
          <>
            <label>혼인신고일(예정일 포함)</label>
            <input type="date" value={p.marriageRegisteredOn ?? ""} onChange={(e) => set("marriageRegisteredOn", e.target.value || undefined)} />
          </>
        )}

        <label>세대주 여부</label>
        <div className="chips">
          <button type="button" className={`chip ${p.isHouseholder === true ? "selected" : ""}`} onClick={() => set("isHouseholder", p.isHouseholder === true ? undefined : true)}>
            세대주
          </button>
          <button type="button" className={`chip ${p.isHouseholder === false ? "selected" : ""}`} onClick={() => set("isHouseholder", p.isHouseholder === false ? undefined : false)}>
            세대주 아님
          </button>
        </div>
        <p className="hint">주민등록등본에서 '세대주'로 올라있는 사람인지예요. 등본은 정부24에서 무료로 뗄 수 있어요.</p>

        <label>세대원 수(본인 포함)</label>
        <input type="number" placeholder="예: 3" value={p.householdSize ?? ""} onChange={(e) => set("householdSize", numOrUndefined(e.target.value))} />
      </div>

      <div className="card">
        <h2>주택 소유 현황</h2>
        <label>현재 주택 소유 현황</label>
        <p className="hint" style={{ marginTop: -2, marginBottom: 8 }}>
          나 혼자가 아니라 주민등록등본에 같이 올라있는 가족(배우자·부모님 등) 전체 기준이에요. 나는 집이 없어도 등본상 가족 명의 집이 있으면 '1주택자'에 가까워요.
        </p>
        <div className="chips">
          {(["무주택세대구성원", "1주택자", "2주택 이상"] as HousingOwnership[]).map((o) => (
            <button key={o} type="button" className={`chip ${p.housingOwnership === o ? "selected" : ""}`} onClick={() => set("housingOwnership", toggle(p.housingOwnership, o))}>
              {o}
            </button>
          ))}
        </div>

        <label>과거에 주택을 소유했다가 처분한 적이 있나요?</label>
        <div className="chips">
          <button type="button" className={`chip ${p.previouslyOwnedHome === true ? "selected" : ""}`} onClick={() => set("previouslyOwnedHome", p.previouslyOwnedHome === true ? undefined : true)}>
            있음
          </button>
          <button type="button" className={`chip ${p.previouslyOwnedHome === false ? "selected" : ""}`} onClick={() => set("previouslyOwnedHome", p.previouslyOwnedHome === false ? undefined : false)}>
            없음
          </button>
        </div>
        {p.previouslyOwnedHome && (
          <>
            <label>처분일</label>
            <input type="date" value={p.homeDisposedOn ?? ""} onChange={(e) => set("homeDisposedOn", e.target.value || undefined)} />
          </>
        )}
      </div>

      <div className="card">
        <h2>거주지역</h2>
        <label>현재 거주지(시/도 + 시/군/구)</label>
        <input type="text" placeholder="예: 서울특별시 노원구" value={p.residenceAddress ?? ""} onChange={(e) => set("residenceAddress", e.target.value || undefined)} />
        <label>현 거주지 전입일</label>
        <input type="date" value={p.residenceSince ?? ""} onChange={(e) => set("residenceSince", e.target.value || undefined)} />
        <p className="hint">해당지역 우선공급·거주기간 요건 판단에 참고해요.</p>
      </div>

      <div className="card">
        <h2>소득·자산</h2>
        <label>가구 월 소득(세전, 만원)</label>
        <input type="number" placeholder="예: 450" value={p.householdMonthlyIncomeWon != null ? p.householdMonthlyIncomeWon / 10000 : ""} onChange={(e) => set("householdMonthlyIncomeWon", numOrUndefined(e.target.value) != null ? Number(e.target.value) * 10000 : undefined)} />
        <p className="hint">가구원 전체를 합산한 금액이에요(본인 소득만이 아니에요).</p>

        <label>맞벌이 여부</label>
        <div className="chips">
          <button type="button" className={`chip ${p.dualIncome === true ? "selected" : ""}`} onClick={() => set("dualIncome", p.dualIncome === true ? undefined : true)}>
            맞벌이
          </button>
          <button type="button" className={`chip ${p.dualIncome === false ? "selected" : ""}`} onClick={() => set("dualIncome", p.dualIncome === false ? undefined : false)}>
            외벌이/단독가구
          </button>
        </div>

        <div className="row">
          <div>
            <label>총자산(만원)</label>
            <input type="number" placeholder="예: 15000" value={p.totalAssetWon != null ? p.totalAssetWon / 10000 : ""} onChange={(e) => set("totalAssetWon", numOrUndefined(e.target.value) != null ? Number(e.target.value) * 10000 : undefined)} />
          </div>
          <div>
            <label>자동차가액(만원)</label>
            <input type="number" placeholder="예: 0" value={p.vehicleValueWon != null ? p.vehicleValueWon / 10000 : ""} onChange={(e) => set("vehicleValueWon", numOrUndefined(e.target.value) != null ? Number(e.target.value) * 10000 : undefined)} />
          </div>
        </div>
      </div>

      <div className="card">
        <h2>청약통장</h2>
        <label>보유 통장 종류</label>
        <p className="hint" style={{ marginTop: -2, marginBottom: 8 }}>
          통장 이름이 헷갈려도 괜찮아요. 아래에서 가장 비슷한 걸 고르면 각 통장이 뭔지 설명해드려요.
        </p>
        <div className="chips">
          {ACCOUNT_TYPES.map((t) => (
            <button key={t} type="button" className={`chip ${p.accountType === t ? "selected" : ""}`} onClick={() => set("accountType", toggle(p.accountType, t))}>
              {t}
            </button>
          ))}
        </div>
        {p.accountType && <p className="hint" style={{ marginTop: 8 }}>{ACCOUNT_TYPE_HELP[p.accountType]}</p>}
        {p.accountType && p.accountType !== "없음" && (
          <>
            <label>가입일</label>
            <input type="date" value={p.accountJoinedOn ?? ""} onChange={(e) => set("accountJoinedOn", e.target.value || undefined)} />
            <label>약정 납입횟수</label>
            <input type="number" placeholder="예: 48" value={p.accountInstallments ?? ""} onChange={(e) => set("accountInstallments", numOrUndefined(e.target.value))} />
            <p className="hint">정확한 납입횟수는 청약홈에서 확인할 수 있어요(중도 해지·연체 시 다를 수 있어요).</p>
          </>
        )}
      </div>

      <div className="card">
        <h2>가구원·자녀</h2>
        <div className="row">
          <div>
            <label>부양가족수(본인 제외)</label>
            <input type="number" placeholder="예: 2" value={p.dependentsCount ?? ""} onChange={(e) => set("dependentsCount", numOrUndefined(e.target.value))} />
          </div>
          <div>
            <label>미성년 자녀수</label>
            <input type="number" placeholder="예: 1" value={p.minorChildrenCount ?? ""} onChange={(e) => set("minorChildrenCount", numOrUndefined(e.target.value))} />
          </div>
        </div>
        <label>2023.3.28. 이후 출생(태아 포함) 자녀수</label>
        <input type="number" placeholder="예: 0" value={p.childrenBornAfter20230328 ?? ""} onChange={(e) => set("childrenBornAfter20230328", numOrUndefined(e.target.value))} />
        <p className="hint">출산가구 가점 가산 여부 판단에 참고해요.</p>
      </div>

      <div className="card">
        <h2>특별공급 관련 해당사항(해당하는 것만 선택)</h2>
        <div className="chips">
          <SpecialChip label="세대구성원 전원 무주택(생애최초 특공 해당 가능)" checked={!!p.neverOwnedHomeHouseholdWide} onClick={() => set("neverOwnedHomeHouseholdWide", !p.neverOwnedHomeHouseholdWide || undefined)} />
          <SpecialChip label="만 65세 이상 직계존속 3년 이상 부양" checked={!!p.supportsElderlyParent3YearsPlus} onClick={() => set("supportsElderlyParent3YearsPlus", !p.supportsElderlyParent3YearsPlus || undefined)} />
          <SpecialChip label="장애인·국가유공자 등 기관추천 대상 가능성" checked={!!p.institutionalRecommendationCandidate} onClick={() => set("institutionalRecommendationCandidate", !p.institutionalRecommendationCandidate || undefined)} />
          <SpecialChip label="장애 등록" checked={!!p.hasDisabilityRegistered} onClick={() => set("hasDisabilityRegistered", !p.hasDisabilityRegistered || undefined)} />
          <SpecialChip label="생계급여 수급자" checked={!!p.isBasicLivelihoodRecipient} onClick={() => set("isBasicLivelihoodRecipient", !p.isBasicLivelihoodRecipient || undefined)} />
          <SpecialChip label="의료급여 수급자" checked={!!p.isMedicalAidRecipient} onClick={() => set("isMedicalAidRecipient", !p.isMedicalAidRecipient || undefined)} />
          <SpecialChip label="차상위계층" checked={!!p.isNearPovertyClass} onClick={() => set("isNearPovertyClass", !p.isNearPovertyClass || undefined)} />
        </div>
      </div>

      <button className="btn btn-primary" onClick={handleNext}>
        다음
      </button>
    </div>
  );
}

function SpecialChip({ label, checked, onClick }: { label: string; checked: boolean; onClick: () => void }) {
  return (
    <button type="button" className={`chip ${checked ? "selected" : ""}`} onClick={onClick} style={{ textAlign: "left" }}>
      {label}
    </button>
  );
}
