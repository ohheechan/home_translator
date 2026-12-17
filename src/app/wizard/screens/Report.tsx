"use client";

import { useEffect, useState } from "react";
import type { WizardState } from "../types";
import type { DiagnosisReport, SupplyTypeDiagnosis, SupplyVerdict } from "../../api/diagnose/route";

interface Props {
  state: WizardState;
  onRestart: () => void;
}

function verdictBadgeClass(v: SupplyVerdict): string {
  if (v === "가능") return "badge-pass";
  if (v === "불가능") return "badge-fail";
  return "badge-warn";
}

function SupplyTypeCard({ item }: { item: SupplyTypeDiagnosis }) {
  return (
    <div className="card">
      <div className="row" style={{ alignItems: "baseline", justifyContent: "space-between" }}>
        <strong style={{ fontSize: 15 }}>
          {item.name} <span className="hint">({item.category})</span>
        </strong>
        <span className={`badge ${verdictBadgeClass(item.verdict)}`}>{item.verdict}</span>
      </div>
      <p style={{ margin: "8px 0 10px", fontSize: 14 }}>{item.reasoning}</p>
      {item.metRequirements.length > 0 && (
        <div style={{ marginBottom: 8 }}>
          <div className="hint" style={{ fontWeight: 700, marginBottom: 4 }}>
            충족 요건
          </div>
          <ul style={{ paddingLeft: 18, fontSize: 13.5, margin: 0, lineHeight: 1.7 }}>
            {item.metRequirements.map((r, i) => (
              <li key={i}>{r}</li>
            ))}
          </ul>
        </div>
      )}
      {item.unmetRequirements.length > 0 && (
        <div style={{ marginBottom: 8 }}>
          <div className="hint" style={{ fontWeight: 700, marginBottom: 4, color: "var(--fail)" }}>
            미충족 요건
          </div>
          <ul style={{ paddingLeft: 18, fontSize: 13.5, margin: 0, lineHeight: 1.7 }}>
            {item.unmetRequirements.map((r, i) => (
              <li key={i}>{r}</li>
            ))}
          </ul>
        </div>
      )}
      <blockquote
        style={{
          margin: 0,
          padding: "10px 12px",
          borderLeft: "3px solid var(--brand)",
          background: "#f1f2ef",
          borderRadius: "0 8px 8px 0",
          fontSize: 13,
          color: "var(--muted)",
          fontStyle: "italic",
        }}
      >
        &ldquo;{item.sourceQuote}&rdquo;
        <div className="hint" style={{ marginTop: 6, fontStyle: "normal" }}>
          원문 인용{item.sourcePage != null ? ` · ${item.sourcePage}쪽` : " · 페이지 확인 필요"}
        </div>
      </blockquote>
    </div>
  );
}

export default function Report({ state, onRestart }: Props) {
  const [loading, setLoading] = useState(true);
  const [result, setResult] = useState<DiagnosisReport | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [retryCount, setRetryCount] = useState(0);
  const [activeTypeTab, setActiveTypeTab] = useState(0);
  const [progress, setProgress] = useState(0);

  useEffect(() => {
    const rawText = state.notice?.rawText;
    if (!rawText) {
      setLoading(false);
      setErrorMessage("분석할 공고문 원문이 없어요. 처음부터 다시 시도해주세요.");
      return;
    }
    let cancelled = false;
    setLoading(true);
    setErrorMessage(null);
    setProgress(0);

    // 서버는 중간 진행률을 보내주지 않는 단일 응답(fetch) 방식이라, 실제 퍼센트를
    // 알 수는 없다. 대신 "완료 지점(92%)에 점점 가까워지지만 끝나기 전엔 닿지
    // 않는" 방식으로 흉내 낸다 — 처음엔 빠르게 올라가고 뒤로 갈수록 느려져서,
    // Gemini 응답이 평소보다 오래 걸려도(최대 60초) 멈춘 것처럼 보이지 않는다.
    // 실제 응답이 오면 100%로 바로 채운다.
    const PROGRESS_CAP = 92;
    const progressTimer = setInterval(() => {
      setProgress((prev) => {
        if (prev >= PROGRESS_CAP) return prev;
        const remaining = PROGRESS_CAP - prev;
        return Math.min(PROGRESS_CAP, prev + Math.max(0.5, remaining * 0.06));
      });
    }, 400);

    fetch("/api/diagnose", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ noticeText: rawText, profile: state.profile }),
    })
      .then(async (res) => {
        const raw = await res.text();
        let json: unknown;
        try {
          json = JSON.parse(raw);
        } catch {
          // Server/platform returned a non-JSON body (e.g. a function timeout or
          // infra-level error page). Don't leak the raw text — show a clear,
          // actionable message instead.
          if (res.status === 504 || /timeout/i.test(raw)) {
            throw new Error(
              "AI 분석이 시간 안에 끝나지 않았어요. 공고문이 길거나 AI 서버가 혼잡할 수 있어요. 잠시 후 다시 시도해주세요."
            );
          }
          throw new Error("서버에서 예상치 못한 응답을 받았어요. 잠시 후 다시 시도해주세요.");
        }
        if (!res.ok) {
          const message =
            typeof json === "object" && json !== null && "error" in json
              ? String((json as { error?: unknown }).error ?? "진단에 실패했습니다.")
              : "진단에 실패했습니다.";
          throw new Error(message);
        }
        if (!cancelled) {
          setProgress(100);
          setResult(json as DiagnosisReport);
          setActiveTypeTab(0);
        }
      })
      .catch((e: unknown) => {
        if (!cancelled) setErrorMessage(e instanceof Error ? e.message : "알 수 없는 오류가 발생했습니다.");
      })
      .finally(() => {
        clearInterval(progressTimer);
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
      clearInterval(progressTimer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [retryCount]);

  const meta = state.notice?.metadata;

  return (
    <div>
      <h1>청약 진단 리포트</h1>
      <div className="error-box" style={{ background: "#fbf3e0", color: "var(--warn)" }}>
        이 리포트는 AI가 공고문 원문을 바탕으로 추정한 참고용 결과이며, 확정된 자격
        판정이 아닙니다. 아래 인용된 원문을 직접 확인하세요.
      </div>

      {meta?.title && (
        <div className="card">
          <div className="checklist-item">
            <span>공고 제목</span>
            <span style={{ textAlign: "right", maxWidth: "65%" }}>{meta.title}</span>
          </div>
          {meta.agencyGuess && (
            <div className="checklist-item">
              <span>사업주체</span>
              <span>{meta.agencyGuess}</span>
            </div>
          )}
          {meta.noticeDate && (
            <div className="checklist-item">
              <span>공고일</span>
              <span>{meta.noticeDate}</span>
            </div>
          )}
        </div>
      )}

      {loading && (
        <div className="ai-progress-wrap">
          <div className="ai-progress-track">
            <div className="ai-progress-fill" style={{ width: `${Math.round(progress)}%` }} />
          </div>
          <div className="ai-progress-label">
            AI가 공고문을 읽고 진단하고 있어요… {Math.round(progress)}%
          </div>
          <div className="hint" style={{ textAlign: "center", marginTop: 4 }}>
            공고문이 길면 몇십 초까지 걸릴 수 있어요
          </div>
        </div>
      )}

      {!loading && errorMessage && (
        <div className="card">
          <div className="error-box">{errorMessage}</div>
          <div className="row" style={{ gap: 8, marginTop: 10 }}>
            <button className="btn btn-primary" onClick={() => setRetryCount((n) => n + 1)}>
              다시 시도
            </button>
            <button className="btn btn-ghost" onClick={onRestart}>
              처음으로
            </button>
          </div>
        </div>
      )}

      {!loading && result && (
        <>
          <div className="card">
            <p style={{ margin: 0, fontSize: 14 }}>{result.summary}</p>
          </div>

          <div className="card">
            <h2>내 청약가점</h2>
            {result.gajeom.notApplicable ? (
              <p className="hint" style={{ margin: 0 }}>{result.gajeom.notApplicableReason}</p>
            ) : (
              <>
                <div className="total-score">
                  {result.gajeom.total}
                  <span style={{ fontSize: 16, color: "var(--muted)", fontWeight: 500 }}> / {result.gajeom.maxTotal}점</span>
                </div>
                {result.gajeom.breakdown.map((b) => (
                  <div className="score-row" key={b.label}>
                    <span>
                      {b.label}
                      {b.status === "unknown" && <span className="hint"> (미입력)</span>}
                    </span>
                    <span className="pts">
                      {b.points}/{b.maxPoints}
                    </span>
                  </div>
                ))}
              </>
            )}
            <p style={{ margin: "10px 0 0", fontSize: 13.5 }}>{result.scoreCommentary}</p>
            <p className="hint" style={{ marginTop: 8 }}>{result.gajeom.sourceNote}</p>
          </div>

          <h2 style={{ marginTop: 20 }}>공급유형별 진단</h2>
          {result.supplyTypes.length === 0 && (
            <div className="card">
              <p className="hint" style={{ margin: 0 }}>
                이 공고문에서 프로필과 비교할 수 있는 공급유형을 확실하게 찾지 못했어요.
                위 요약과 아래 참고사항을 확인해주세요.
              </p>
            </div>
          )}
          {result.supplyTypes.length > 0 && (
            <>
              {result.supplyTypes.length > 1 && (
                <>
                  <div className="tab-bar">
                    {result.supplyTypes.map((item, i) => (
                      <button
                        key={i}
                        type="button"
                        className={`tab-btn${i === activeTypeTab ? " active" : ""}`}
                        onClick={() => setActiveTypeTab(i)}
                      >
                        <span
                          className="tab-dot"
                          style={{
                            background:
                              item.verdict === "가능"
                                ? "var(--pass)"
                                : item.verdict === "불가능"
                                ? "var(--fail)"
                                : "var(--warn)",
                          }}
                        />
                        {item.name}
                      </button>
                    ))}
                  </div>
                  <div className="tab-counter">
                    {Math.min(activeTypeTab, result.supplyTypes.length - 1) + 1} / {result.supplyTypes.length}
                  </div>
                </>
              )}
              <SupplyTypeCard item={result.supplyTypes[Math.min(activeTypeTab, result.supplyTypes.length - 1)]} />
            </>
          )}

          <div className="card">
            <h2>경쟁강도</h2>
            <p style={{ margin: 0, fontSize: 14 }}>{result.competitionIntensity.note}</p>
            {result.competitionIntensity.sourceQuote && (
              <p className="hint" style={{ marginTop: 6 }}>
                원문 인용 · {result.competitionIntensity.sourcePage != null ? `${result.competitionIntensity.sourcePage}쪽` : "페이지 확인 필요"}
              </p>
            )}
          </div>

          <div className="card">
            <h2>지원 가능 전용면적·공급방식</h2>
            <p style={{ margin: 0, fontSize: 14 }}>{result.eligibleAreaAndSupplyMethod.note}</p>
            {result.eligibleAreaAndSupplyMethod.sourceQuote && (
              <p className="hint" style={{ marginTop: 6 }}>
                원문 인용 · {result.eligibleAreaAndSupplyMethod.sourcePage != null ? `${result.eligibleAreaAndSupplyMethod.sourcePage}쪽` : "페이지 확인 필요"}
              </p>
            )}
          </div>

          {result.caveats.length > 0 && (
            <div className="card">
              <h2>참고사항</h2>
              <ul style={{ paddingLeft: 18, fontSize: 13, color: "var(--muted)", margin: 0, lineHeight: 1.8 }}>
                {result.caveats.map((c, i) => (
                  <li key={i}>{c}</li>
                ))}
              </ul>
            </div>
          )}

          <p className="disclaimer">
            이 결과는 AI가 공고문 원문을 참고해 추정한 의견일 뿐 법적 효력이 없습니다.
            실제 신청 가능 여부와 조건은 반드시 공고문 원문과 사업주체 문의처를 통해
            직접 확인하세요.
          </p>

          <button className="btn btn-ghost" onClick={onRestart}>
            처음부터 다시하기
          </button>
        </>
      )}
    </div>
  );
}
