"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import type { NoticeListItem } from "../../server/applyhome";
import type { ShNoticeDetail, ShNoticeListItem } from "../../server/sh-portal";
import type { CompetitionRow, SpecialSupplyRow, WinningScoreRow } from "../../server/applyhome-competition";
import { fileToBase64 } from "../../parser/analyze-pdf";

interface AhCompetitionData {
  competition: CompetitionRow[];
  scores: WinningScoreRow[];
  specialSupply: SpecialSupplyRow[];
}

type Tab = "sh" | "applyhome";

// 실제로 청약 신청을 받는 "모집공고" 성격 글만 분석 대상으로 제안한다 — 발표문/안내문/
// 설문조사 같은 글까지 "분석하기" 버튼을 보여주면 당연히 파서가 이해 못 해 Tier B/C로
// 떨어지고, 그건 버그가 아니라 애초에 그런 문서가 아니기 때문이라 혼란만 준다.
function looksLikeApplicationNotice(title: string): boolean {
  return /모집\s*공고/.test(title);
}

export default function NoticesPage() {
  const router = useRouter();
  const [tab, setTab] = useState<Tab>("sh");

  const [shQuery, setShQuery] = useState("장기전세");
  const [shItems, setShItems] = useState<ShNoticeListItem[] | null>(null);
  const [shPage, setShPage] = useState(1);
  const [shLoading, setShLoading] = useState(false);
  const [shError, setShError] = useState<string | null>(null);

  const [selectedSeq, setSelectedSeq] = useState<string | null>(null);
  const [detail, setDetail] = useState<ShNoticeDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);
  const [importError, setImportError] = useState<string | null>(null);

  const [ahItems, setAhItems] = useState<NoticeListItem[] | null>(null);
  const [ahLoading, setAhLoading] = useState(false);
  const [ahError, setAhError] = useState<string | null>(null);

  const [ahOpenIndex, setAhOpenIndex] = useState<number | null>(null);
  const [ahDetail, setAhDetail] = useState<AhCompetitionData | null>(null);
  const [ahDetailLoading, setAhDetailLoading] = useState(false);
  const [ahDetailError, setAhDetailError] = useState<string | null>(null);

  useEffect(() => {
    if (tab !== "sh") return;
    setShLoading(true);
    setShError(null);
    // 페이지가 바뀌면 목록이 통째로 바뀌니, 이전 페이지에서 펼쳐둔 상세 패널은 닫는다.
    setSelectedSeq(null);
    setDetail(null);
    const params = new URLSearchParams({ page: String(shPage) });
    if (shQuery.trim()) params.set("q", shQuery.trim());
    fetch(`/api/sh-notices?${params.toString()}`)
      .then((r) => r.json())
      .then((json) => {
        if (json.error) throw new Error(json.error);
        setShItems(json.items);
      })
      .catch((e) => setShError(e instanceof Error ? e.message : "목록을 가져오지 못했어요."))
      .finally(() => setShLoading(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, shPage]);

  useEffect(() => {
    if (tab !== "applyhome" || ahItems !== null) return;
    setAhLoading(true);
    setAhError(null);
    fetch("/api/applyhome-notices?region=서울")
      .then((r) => r.json())
      .then((json) => {
        if (json.error) throw new Error(json.error);
        setAhItems(json.items);
      })
      .catch((e) => setAhError(e instanceof Error ? e.message : "목록을 가져오지 못했어요."))
      .finally(() => setAhLoading(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab]);

  function runShSearch() {
    setShPage(1);
    setShItems(null);
    setSelectedSeq(null);
    setDetail(null);
    // useEffect가 shPage 변화에 반응하지 않을 수 있으니(이미 1인 경우) 직접 재요청
    setShLoading(true);
    setShError(null);
    const params = new URLSearchParams({ page: "1" });
    if (shQuery.trim()) params.set("q", shQuery.trim());
    fetch(`/api/sh-notices?${params.toString()}`)
      .then((r) => r.json())
      .then((json) => {
        if (json.error) throw new Error(json.error);
        setShItems(json.items);
      })
      .catch((e) => setShError(e instanceof Error ? e.message : "목록을 가져오지 못했어요."))
      .finally(() => setShLoading(false));
  }

  function openDetail(seq: string) {
    setSelectedSeq(seq);
    setDetail(null);
    setDetailError(null);
    setImportError(null);
    setDetailLoading(true);
    fetch(`/api/sh-notices/${seq}`)
      .then((r) => r.json())
      .then((json) => {
        if (json.error) throw new Error(json.error);
        setDetail(json);
      })
      .catch((e) => setDetailError(e instanceof Error ? e.message : "상세를 가져오지 못했어요."))
      .finally(() => setDetailLoading(false));
  }

  // 같은 공고를 다시 누르면 접히고, 다른 공고를 누르면 그 공고로 펼쳐진다(아코디언).
  function toggleDetail(seq: string) {
    if (selectedSeq === seq) {
      setSelectedSeq(null);
      return;
    }
    openDetail(seq);
  }

  // 청약홈 탭 아코디언 — 공고를 펼치면 그 공고의 지난 접수 경쟁률·당첨가점·특별공급
  // 배정현황을 조회한다(houseManageNo/pblancNo가 있어야 조회 가능).
  function toggleAhDetail(i: number, item: NoticeListItem) {
    if (ahOpenIndex === i) {
      setAhOpenIndex(null);
      return;
    }
    setAhOpenIndex(i);
    setAhDetail(null);
    setAhDetailError(null);
    if (!item.houseManageNo || !item.pblancNo) {
      setAhDetailError("이 공고는 관리번호 정보가 없어 경쟁률을 조회할 수 없어요.");
      return;
    }
    setAhDetailLoading(true);
    const params = new URLSearchParams({ houseManageNo: item.houseManageNo, pblancNo: item.pblancNo });
    fetch(`/api/applyhome-competition?${params.toString()}`)
      .then((r) => r.json())
      .then((json) => {
        if (json.error) throw new Error(json.error);
        setAhDetail(json);
      })
      .catch((e) => setAhDetailError(e instanceof Error ? e.message : "경쟁률 정보를 가져오지 못했어요."))
      .finally(() => setAhDetailLoading(false));
  }

  async function importAndAnalyze(seq: string) {
    setImporting(true);
    setImportError(null);
    try {
      const res = await fetch(`/api/sh-notices/${seq}/pdf`);
      if (!res.ok) {
        const json = await res.json().catch(() => null);
        throw new Error(json?.error ?? "PDF를 가져오지 못했어요.");
      }
      const blob = await res.blob();
      const base64 = await fileToBase64(blob);
      sessionStorage.setItem("importPdfBase64", base64);
      router.push("/");
    } catch (e) {
      setImportError(e instanceof Error ? e.message : "분석을 시작하지 못했어요.");
      setImporting(false);
    }
  }

  return (
    <div>
      <h1>진행 중인 공고 둘러보기</h1>
      <p className="lead">
        SH공사 자체 공고와 청약홈에 올라오는 전국 공고를 한눈에 볼 수 있어요. 청약홈은
        공식 API가 공고문 원문(PDF)을 제공하지 않아 원문은 청약홈에서 직접 확인해야
        해요 — 반면 SH 공고는 이 화면에서 바로 전문을 읽고, 장기전세주택 모집공고라면
        곧바로 신청 자격 분석까지 이어갈 수 있어요.
      </p>

      <div className="chips" style={{ marginBottom: 16 }}>
        <div className={`chip ${tab === "sh" ? "selected" : ""}`} onClick={() => setTab("sh")}>
          SH 공고
        </div>
        <div className={`chip ${tab === "applyhome" ? "selected" : ""}`} onClick={() => setTab("applyhome")}>
          청약홈 공고(서울, 전 기관)
        </div>
      </div>

      {tab === "sh" && (
        <>
          <div className="card" style={{ marginBottom: 14 }}>
            <label>제목 검색</label>
            <div className="row">
              <input
                type="text"
                value={shQuery}
                onChange={(e) => setShQuery(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && runShSearch()}
                placeholder="예: 장기전세, 전세임대, 도시형생활주택 (비워두면 전체)"
              />
              <button className="btn btn-secondary" style={{ marginTop: 0 }} onClick={runShSearch}>
                검색
              </button>
            </div>
            <p className="hint">
              기본값은 "장기전세"예요 — 지금 이 서비스가 정확하게 분석할 수 있는 상품이라
              먼저 보여드려요. 검색어를 지우면 SH의 모든 공고및공지 게시글을 볼 수 있어요.
            </p>
          </div>

          {shLoading && <div className="spinner-text">불러오는 중…</div>}
          {shError && <div className="error-box">{shError}</div>}

          {shItems && shItems.length === 0 && (
            <div className="card">
              <p className="hint">검색 결과가 없어요.</p>
            </div>
          )}

          {shItems?.map((item) => {
            const isOpen = selectedSeq === item.seq;
            return (
              <div key={item.seq} className="notice-item">
                <div
                  className={`card notice-card ${isOpen ? "open" : ""}`}
                  style={{ cursor: "pointer" }}
                  onClick={() => toggleDetail(item.seq)}
                >
                  <div className="row" style={{ alignItems: "baseline", justifyContent: "space-between" }}>
                    <strong style={{ fontSize: 15 }}>{item.title}</strong>
                    <div style={{ display: "flex", alignItems: "center", gap: 8, flexShrink: 0, marginLeft: 8 }}>
                      {looksLikeApplicationNotice(item.title) && <span className="badge badge-pass">모집공고</span>}
                      <span className={`notice-chevron ${isOpen ? "open" : ""}`} aria-hidden="true">
                        ▾
                      </span>
                    </div>
                  </div>
                  <p className="hint" style={{ marginTop: 6 }}>
                    {item.dept} · {item.date} · 조회 {item.views}
                  </p>
                </div>

                <div className={`notice-detail-collapse ${isOpen ? "open" : ""}`}>
                  <div className="notice-detail-inner">
                    <div className="card notice-detail-card">
                      {detailLoading && <div className="spinner-text">공고 내용을 불러오는 중…</div>}
                      {detailError && <div className="error-box">{detailError}</div>}
                      {detail && detail.seq === item.seq && (
                        <>
                          <div
                            style={{
                              whiteSpace: "pre-wrap",
                              fontSize: 13.5,
                              lineHeight: 1.7,
                              color: "#3a423e",
                              maxHeight: 420,
                              overflowY: "auto",
                              border: "1px solid var(--line)",
                              borderRadius: 10,
                              padding: 14,
                              marginBottom: 14,
                            }}
                          >
                            {detail.bodyText || "본문 내용이 없어요."}
                          </div>

                          {detail.attachment ? (
                            <>
                              <p className="hint" style={{ marginBottom: 10 }}>
                                첨부파일: {detail.attachment.fileName}
                              </p>
                              <a
                                className="btn btn-secondary"
                                href={`/api/sh-notices/${detail.seq}/pdf`}
                                target="_blank"
                                rel="noreferrer"
                              >
                                PDF 새 창에서 보기 / 다운로드
                              </a>
                              {looksLikeApplicationNotice(detail.title) && (
                                <button
                                  className="btn btn-primary"
                                  disabled={importing}
                                  onClick={() => importAndAnalyze(detail.seq)}
                                >
                                  {importing ? "PDF를 가져오는 중…" : "이 공고문으로 분석 시작하기"}
                                </button>
                              )}
                              {importError && (
                                <div className="error-box" style={{ marginTop: 10 }}>
                                  {importError}
                                </div>
                              )}
                            </>
                          ) : (
                            <p className="hint">이 글에는 첨부파일이 없어요.</p>
                          )}
                        </>
                      )}
                    </div>
                  </div>
                </div>
              </div>
            );
          })}

          {shItems && shItems.length > 0 && (
            <div className="row" style={{ marginBottom: 14 }}>
              <button
                className="btn btn-ghost"
                disabled={shPage <= 1}
                onClick={() => setShPage((p) => Math.max(1, p - 1))}
              >
                이전 페이지
              </button>
              <button className="btn btn-ghost" onClick={() => setShPage((p) => p + 1)}>
                다음 페이지
              </button>
            </div>
          )}
        </>
      )}

      {tab === "applyhome" && (
        <>
          {ahLoading && <div className="spinner-text">불러오는 중…</div>}
          {ahError && <div className="error-box">{ahError}</div>}
          {ahItems && ahItems.length === 0 && (
            <div className="card">
              <p className="hint">현재 서울 지역으로 조회되는 공고가 없어요.</p>
            </div>
          )}
          {ahItems?.map((item, i) => {
            const isOpen = ahOpenIndex === i;
            return (
              <div key={i} className="notice-item">
                <div
                  className={`card notice-card ${isOpen ? "open" : ""}`}
                  style={{ cursor: "pointer" }}
                  onClick={() => toggleAhDetail(i, item)}
                >
                  <div className="row" style={{ alignItems: "baseline", justifyContent: "space-between" }}>
                    <strong style={{ fontSize: 15 }}>{item.houseName}</strong>
                    <div style={{ display: "flex", alignItems: "center", gap: 8, flexShrink: 0, marginLeft: 8 }}>
                      <span className="badge badge-warn">{item.houseType}</span>
                      <span className={`notice-chevron ${isOpen ? "open" : ""}`} aria-hidden="true">
                        ▾
                      </span>
                    </div>
                  </div>
                  <p className="hint" style={{ marginTop: 6 }}>
                    {item.agency || "사업주체 정보 없음"}
                  </p>
                  <p className="hint">{item.address}</p>
                  <p className="hint">
                    접수 {item.receiptStart || "미정"} ~ {item.receiptEnd || "미정"}
                  </p>
                </div>

                <div className={`notice-detail-collapse ${isOpen ? "open" : ""}`}>
                  <div className="notice-detail-inner">
                    <div className="card notice-detail-card">
                      {/* isOpen으로 한 번 더 감싸는 이유: 아코디언은 CSS(grid-template-rows)로
                          접힌 패널의 "높이"만 0으로 줄이지 DOM에서 들어내진 않는다. 즉 접힌
                          카드들의 패널도 계속 DOM에 남아있는데, 게이트 없이 ahDetail만 보고
                          그리면 화면엔 열린 카드만 보여도(육안으로는 문제 없어도) 다른 접힌
                          카드들 속에 "지금 막 조회한 엉뚱한 공고의 경쟁률"이 숨어있는 상태가
                          된다 — 스크린리더나 페이지 텍스트 추출에는 그대로 노출되는 잘못된
                          데이터라 SH 탭의 detail.seq === item.seq 패턴과 동일하게 카드별로
                          게이트를 건다. */}
                      {isOpen && ahDetailLoading && <div className="spinner-text">경쟁률 정보를 불러오는 중…</div>}
                      {isOpen && ahDetailError && <div className="error-box">{ahDetailError}</div>}
                      {isOpen && ahDetail && (
                        <>
                          {/* 접수 0건인 순위/지역 조합(예: 해당지역 1순위에서 이미 마감된 경우의
                              2순위·기타지역 행)은 정보량이 없어 목록만 어수선하게 해서 뺀다. */}
                          {(() => {
                            const meaningful = ahDetail.competition.filter(
                              (c) => c.applyCount > 0 || c.competitionRate !== "-",
                            );
                            return meaningful.length > 0 ? (
                              <>
                                <p className="hint" style={{ marginBottom: 8 }}>지난 접수 결과(경쟁률)</p>
                                {meaningful.map((c, ci) => (
                                  <div className="checklist-item" key={ci}>
                                    <div>
                                      <div>
                                        {c.houseType} · {c.rank}순위 · {c.resideArea}
                                      </div>
                                      <div className="detail">
                                        공급 {c.supplyCount}세대 · 접수 {c.applyCount}건
                                      </div>
                                    </div>
                                    <span className="badge badge-warn">{c.competitionRate}</span>
                                  </div>
                                ))}
                              </>
                            ) : (
                              <p className="hint">
                                아직 접수 결과(경쟁률)가 공개되지 않았어요 — 접수 마감 전이거나 발표 전일 수
                                있어요.
                              </p>
                            );
                          })()}

                          {(() => {
                            // 접수가 없어 가점 자체가 없는 지역(0/0/0)은 빼고 보여준다.
                            const meaningfulScores = ahDetail.scores.filter((s) => s.avgScore !== "0");
                            return (
                              meaningfulScores.length > 0 && (
                                <>
                                  <p className="hint" style={{ margin: "14px 0 8px" }}>
                                    당첨 가점(참고용)
                                  </p>
                                  {meaningfulScores.map((s, si) => (
                                    <div className="checklist-item" key={si}>
                                      <div>
                                        {s.houseType} · {s.resideArea}
                                      </div>
                                      <div className="detail">
                                        최저 {s.lowestScore}점 · 평균 {s.avgScore}점 · 최고 {s.topScore}점
                                      </div>
                                    </div>
                                  ))}
                                </>
                              )
                            );
                          })()}

                          {ahDetail.specialSupply.length > 0 && (
                            <>
                              <p className="hint" style={{ margin: "14px 0 8px" }}>
                                특별공급 배정 세대수
                              </p>
                              <p style={{ fontSize: 13.5, margin: 0 }}>
                                {ahDetail.specialSupply.map((s) => `${s.category} ${s.supplyCount}세대`).join(" · ")}
                              </p>
                            </>
                          )}
                        </>
                      )}
                      {item.detailUrl && (
                        <a
                          className="btn btn-secondary"
                          style={{ marginTop: 14 }}
                          href={item.detailUrl}
                          target="_blank"
                          rel="noreferrer"
                        >
                          청약홈에서 원문 보기
                        </a>
                      )}
                    </div>
                  </div>
                </div>
              </div>
            );
          })}
          <p className="hint" style={{ marginTop: 4 }}>
            청약홈 API는 목록·접수기간 같은 정보만 주고 공고문 PDF 자체는 주지 않아요
            (기관마다 원문을 신문·자체 홈페이지 등 서로 다른 곳에 올리기 때문). 자격
            분석까지 하려면 원문 링크에서 PDF를 받아 홈 화면에서 업로드해주세요. 공고를 펼치면
            지난 접수의 경쟁률·당첨가점도 참고로 볼 수 있어요(한국부동산원 제공, 접수/발표 전에는
            비어있을 수 있어요).
          </p>
        </>
      )}

      <a href="/" className="btn btn-ghost">
        홈으로 돌아가기
      </a>
    </div>
  );
}
