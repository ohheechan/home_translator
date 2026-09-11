"use client";

import { useEffect, useMemo, useState } from "react";
import type { Step, WizardState } from "../types";
import type { BaseProfile, UserProfile } from "../../../types/profile";
import { evaluateProgram, type TrackEvaluation } from "../../../engine/eligibility";
import { computeScore } from "../../../engine/scoring";
import { presentTrackResult, type PresentedResult } from "../../../engine/present";
import { matchLoanProducts } from "../../../engine/loan-match";
import type { LoanMatchResult } from "../../../types/loan";
import type { MarketSummary } from "../../../server/rtms";
import type { BaseRateInfo } from "../../../server/ecos";

// data/regional-competition-rate.ts는 868행짜리 정적 데이터 파일이라 클라이언트
// 번들에 통째로 실리지 않도록 여기서는 타입만 가볍게 다시 선언해서 쓴다(실제 데이터는
// /api/regional-competition 서버 라우트에서만 읽는다).
interface CompetitionFieldLike {
  kind: "ratio" | "shortfall";
  value?: number | null;
  count?: number | null;
}
interface RegionalTrendRow {
  month: string;
  generalRate: CompetitionFieldLike;
  specialRate: CompetitionFieldLike;
}

function formatCompetitionField(field: CompetitionFieldLike): string {
  if (field.kind === "shortfall") {
    return field.count != null ? `미달(△${field.count})` : "미달";
  }
  return field.value != null ? `${field.value.toFixed(1)}대1` : "정보 없음";
}

interface Props {
  state: WizardState;
  goTo: (s: Step) => void;
  onRestart: () => void;
}

function isCompleteBaseProfile(b: Partial<BaseProfile>): b is BaseProfile {
  return (
    b.householdMonthlyIncomeWon != null &&
    b.householdSize != null &&
    b.dualIncome != null &&
    b.totalAssetWon != null &&
    b.vehicleValueWon != null &&
    b.accountType != null &&
    !!b.residenceDistrict &&
    b.housingOwnership != null &&
    b.accessibleHousingTarget != null &&
    b.maritalStatus != null
  );
}

function headlineClass(headline: PresentedResult["headline"]): string {
  if (headline === "신청 가능") return "pass";
  if (headline === "신청 불가") return "fail";
  return "warn";
}

function badgeClass(status: string): string {
  if (status === "pass") return "badge-pass";
  if (status === "fail") return "badge-fail";
  return "badge-warn";
}

function ResultCard({ result, rank }: { result: PresentedResult; rank: number }) {
  return (
    <div className="card">
      <div className="badge badge-warn" style={{ marginBottom: 6 }}>
        {rank}순위 트랙
      </div>
      <div className={`headline ${headlineClass(result.headline)}`}>{result.headline}</div>
      <p style={{ margin: "0 0 12px", fontSize: 13, color: "#6b7570" }}>{result.trackLabel}</p>

      {result.checklist.map((c, i) => (
        <div className="checklist-item" key={i}>
          <div>
            <div>{c.label}</div>
            {c.detail && <div className="detail">{c.detail}</div>}
          </div>
          <span className={`badge ${badgeClass(c.status)}`}>
            {c.status === "pass" ? "충족" : c.status === "fail" ? "미충족" : c.status === "unknown" ? "정보 부족" : "확인 필요"}
          </span>
        </div>
      ))}

      {result.score && (
        <div style={{ marginTop: 14, paddingTop: 14, borderTop: "1px solid var(--line)" }}>
          <div className="row" style={{ alignItems: "baseline" }}>
            <span style={{ fontSize: 13, color: "#6b7570" }}>예상 배점</span>
            <span className="total-score" style={{ textAlign: "right" }}>
              {result.score.total}점
            </span>
          </div>
          {result.score.hasUnknown && (
            <p className="hint">일부 항목이 미입력 상태라 실제보다 낮게 계산됐을 수 있어요.</p>
          )}
        </div>
      )}
    </div>
  );
}

function LoanCard({ match }: { match: LoanMatchResult }) {
  const { product, fit, reasons } = match;
  return (
    <div className="card">
      <div className="row" style={{ alignItems: "baseline", justifyContent: "space-between" }}>
        <strong style={{ fontSize: 15 }}>{product.name}</strong>
        <span className={`badge ${fit === "가능성 높음" ? "badge-pass" : "badge-warn"}`}>{fit}</span>
      </div>
      <p style={{ margin: "4px 0 10px", fontSize: 13, color: "#6b7570" }}>{product.summary}</p>
      <div className="checklist-item">
        <div>
          <div>대상</div>
          <div className="detail">{product.targetNote}</div>
        </div>
      </div>
      <div className="checklist-item">
        <div>
          <div>대출한도</div>
          <div className="detail">{product.loanLimitNote}</div>
        </div>
      </div>
      {reasons.map((r, i) => (
        <p key={i} className="hint" style={{ marginTop: i === 0 ? 10 : 4 }}>
          {r}
        </p>
      ))}
      <p className="hint" style={{ marginTop: 10 }}>
        {product.asOf} 조사 기준 참고용 정보예요. 정확한 최신 조건·금리는{" "}
        <a href={product.officialUrl} target="_blank" rel="noreferrer">
          {product.agency}
        </a>
        에서 다시 확인하세요.
      </p>
    </div>
  );
}

export default function Result({ state, goTo, onRestart }: Props) {
  const program = state.doc?.program;
  const medianIncomeTable = state.doc?.medianIncomeTable;

  const evaluation = useMemo(() => {
    if (!program || !isCompleteBaseProfile(state.base)) return null;
    const profile: UserProfile = { base: state.base, detail: state.detail };
    const tracks = evaluateProgram(profile, program, medianIncomeTable ? [medianIncomeTable] : [], {
      desiredAreaM2: state.desiredAreaM2,
      desiredSupplyMethod: state.desiredSupplyMethod,
    });
    const score = computeScore(profile, program, { asOfDate: program.noticeDate });

    // area-range/supply-method 조건이 fail이면(=희망하지 않은 트랙) 화면에서 제외 —
    // 사용자가 고른 유형과 무관한 트랙까지 보여주면 오히려 헷갈린다.
    const matching = tracks
      .filter((t: TrackEvaluation) =>
        t.conditionResults.every((c) => !(c.status === "fail" && (c.condition.type === "area-range" || c.condition.type === "supply-method"))),
      )
      .sort((a, b) => a.rank - b.rank);

    const presented = matching.map((t) => ({
      rank: t.rank,
      result: presentTrackResult(t, score, { desiredAreaM2: state.desiredAreaM2 }),
    }));

    return { presented, hasScoreInput: !!state.detail.birthDate };
  }, [program, medianIncomeTable, state.base, state.detail, state.desiredAreaM2, state.desiredSupplyMethod]);

  const loanMatches = useMemo(() => {
    if (!isCompleteBaseProfile(state.base)) return null;
    return matchLoanProducts(state.base, state.detail);
  }, [state.base, state.detail]);

  // 참고용 시장 데이터 — 당첨 시 이 조건이 시세 대비 얼마나 유리한지 감을 잡는 용도라
  // 자격 판정 자체와는 무관하다. 실패해도 조용히 비워두고(신청 가능 여부 판정을
  // 막지 않음), district가 없으면 애초에 요청하지 않는다.
  const district = state.base.residenceDistrict;
  const [marketData, setMarketData] = useState<{ rent: MarketSummary | null; trade: MarketSummary | null } | null>(
    null,
  );
  const [marketLoading, setMarketLoading] = useState(false);
  const [trendRows, setTrendRows] = useState<RegionalTrendRow[] | null>(null);
  const [baseRate, setBaseRate] = useState<BaseRateInfo | null>(null);

  useEffect(() => {
    if (!district) return;
    setMarketLoading(true);
    fetch(`/api/market-data?district=${encodeURIComponent(district)}`)
      .then((r) => r.json())
      .then((json) => {
        if (!json.error) setMarketData({ rent: json.rent ?? null, trade: json.trade ?? null });
      })
      .catch(() => {})
      .finally(() => setMarketLoading(false));
  }, [district]);

  useEffect(() => {
    fetch(`/api/regional-competition?region=서울&months=6`)
      .then((r) => r.json())
      .then((json) => setTrendRows(json.rows ?? null))
      .catch(() => {});
    fetch(`/api/base-rate`)
      .then((r) => r.json())
      .then((json) => setBaseRate(json.rate ?? null))
      .catch(() => {});
  }, []);

  if (!program || !evaluation) {
    return (
      <div>
        <h1>결과를 계산할 수 없어요</h1>
        <p className="lead">입력이 완료되지 않았어요. 처음부터 다시 시도해주세요.</p>
        <button className="btn btn-primary" onClick={onRestart}>
          처음으로
        </button>
      </div>
    );
  }

  return (
    <div>
      <h1>{program.title}</h1>
      <p className="lead">
        희망하신 유형({state.desiredSupplyMethod ? `${state.desiredSupplyMethod} · ` : ""}
        {state.desiredAreaM2}㎡ 기준)의 순위별 신청 가능 여부예요.
      </p>

      {evaluation.presented.length === 0 && (
        <div className="card">
          <p className="hint">해당 유형에 맞는 트랙을 찾지 못했어요.</p>
        </div>
      )}

      {evaluation.presented.map(({ rank, result }, i) => (
        <ResultCard key={i} result={result} rank={rank} />
      ))}

      {!evaluation.hasScoreInput && (
        <button className="btn btn-secondary" onClick={() => goTo("score-detail")}>
          배점 세부정보 입력하고 더 정확한 점수 보기
        </button>
      )}
      {evaluation.hasScoreInput && (
        <button className="btn btn-secondary" onClick={() => goTo("score-detail")}>
          배점 세부정보 수정하기
        </button>
      )}

      {(marketLoading || marketData?.rent || marketData?.trade || (trendRows && trendRows.length > 0)) && (
        <div style={{ marginTop: 28 }}>
          <h2>참고할 수 있는 시장 데이터</h2>
          <p className="lead" style={{ marginBottom: 14 }}>
            당첨 시 이 조건이 시세 대비 얼마나 유리한지 가늠할 수 있도록 국토교통부·한국부동산원
            실거래 데이터를 참고로 보여드려요. 공고 조건과 직접 비교되는 수치는 아니에요.
          </p>

          {marketLoading && <div className="spinner-text">시세 정보를 불러오는 중…</div>}

          {marketData?.rent && (
            <div className="card">
              <strong style={{ fontSize: 15 }}>{district} 아파트 전세 실거래 시세</strong>
              <p className="hint" style={{ marginTop: 6 }}>
                {marketData.rent.dealYm.slice(0, 4)}년 {Number(marketData.rent.dealYm.slice(4))}월 실거래 기준,
                순수 전세 {marketData.rent.sampleCount}건 평균
              </p>
              <div className="total-score" style={{ marginTop: 4, fontSize: 22 }}>
                {marketData.rent.avgDepositManwon != null
                  ? `${(marketData.rent.avgDepositManwon / 10000).toFixed(1)}억원`
                  : "정보 없음"}
              </div>
            </div>
          )}

          {marketData?.trade && (
            <div className="card">
              <strong style={{ fontSize: 15 }}>{district} 아파트 매매 실거래 시세</strong>
              <p className="hint" style={{ marginTop: 6 }}>
                {marketData.trade.dealYm.slice(0, 4)}년 {Number(marketData.trade.dealYm.slice(4))}월 실거래 기준,{" "}
                {marketData.trade.sampleCount}건 평균
              </p>
              <div className="total-score" style={{ marginTop: 4, fontSize: 22 }}>
                {marketData.trade.avgDealAmountManwon != null
                  ? `${(marketData.trade.avgDealAmountManwon / 10000).toFixed(1)}억원`
                  : "정보 없음"}
              </div>
            </div>
          )}

          {trendRows && trendRows.length > 0 && (
            <div className="card">
              <strong style={{ fontSize: 15 }}>서울 청약 경쟁률 최근 추이(일반공급)</strong>
              <p className="hint" style={{ marginTop: 6, marginBottom: 4 }}>
                한국부동산원 집계, 서울 전체 월별 수치예요(자치구 단위 아님).
              </p>
              {trendRows.map((row) => (
                <div className="checklist-item" key={row.month}>
                  <div>{row.month}</div>
                  <span className="badge badge-warn">{formatCompetitionField(row.generalRate)}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {loanMatches && loanMatches.length > 0 && (
        <div style={{ marginTop: 28 }}>
          <h2>참고할 수 있는 정책대출</h2>
          {baseRate && (
            <p className="hint" style={{ marginBottom: 10 }}>
              참고: {baseRate.yearMonth} 기준 한국은행 기준금리는 연 {baseRate.ratePercent}%예요. 정책대출
              실제 금리는 이보다 우대되는 경우가 많으니 아래 상품별 안내를 확인하세요.
            </p>
          )}
          <p className="lead" style={{ marginBottom: 14 }}>
            당첨 시 전세보증금 마련에 참고할 수 있는 정책대출·이자지원이에요. 입력하신 정보만으로는
            정확한 대출 자격을 확정할 수 없어 가능성만 보여드려요.
          </p>
          {loanMatches.map((m) => (
            <LoanCard key={m.product.id} match={m} />
          ))}
          <p className="hint">
            이 외에 전세사기 피해자, 비정상거처(옛 위험건축물) 거주자를 위한 전용 대출도 있어요.
            둘 다 소득·자산이 아니라 별도 공적 확인서(피해자 결정통지서 등)로만 대상 여부가 갈려서
            이 서비스로는 판단할 수 없어요 — 해당될 수 있다면 은행 또는 주택도시기금(1566-9009)에
            직접 문의해보세요.
          </p>
        </div>
      )}

      <p className="disclaimer">
        이 결과는 입력하신 정보 기준의 예비 추정치이며 법적 효력이 없습니다. 소득·자산 등
        실제 자격은 서류심사 시 공적자료로 최종 확인되며, 신청 전 반드시 공고문 원문과
        청약홈에서 다시 확인하세요.
      </p>
      <button className="btn btn-ghost" onClick={onRestart}>
        처음부터 다시하기
      </button>
    </div>
  );
}
