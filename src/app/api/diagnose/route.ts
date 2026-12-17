import { NextRequest, NextResponse } from "next/server";
import type { ApplicantProfile } from "../../../types/profile";
import { computeGajeom } from "../../../engine/gajeom";

export const runtime = "nodejs";
// Gemini flash 호출 + 공고문 전체(최대 수십 쪽) 프롬프트라 기본 서버리스 타임아웃을
// 넘길 수 있어 명시적으로 늘려둔다. 예전엔 "Vercel Hobby 플랜 상한이 60초"라고 알고
// 60으로 잡았는데, 2026-12-17 Vercel 공식 문서 재확인 결과 이 전제가 낡은 정보였다 —
// Fluid compute(새 배포엔 기본 적용) 기준 Hobby 플랜도 기본값·최대치 모두 300초(5분)
// 까지 허용한다. 다만 아직 넉넉하게 다 쓰지는 않고 일단 120초로 올려둔다(필요하면
// 300까지 더 올릴 수 있음). 그래도 넘기면 클라이언트(Report.tsx)가 비JSON 응답을
// 안전하게 처리해 "다시 시도" 안내를 보여준다.
export const maxDuration = 120;

/**
 * "청약 진단 리포트" — 직방 '청약진단 리포트' 보도자료(2026.01.16,
 * company.zigbang.com/newsroom/view?idx=351)에서 설명한 5가지 틀을 목표로 삼는다:
 *   1. 공급유형 판정(일반/특별공급 중 어떤 유형이 가능한지) — supplyTypes[]
 *   2. 점수 위치(가점 대비) — scoreCommentary (가점 자체는 engine/gajeom.ts가
 *      서버에서 결정론적으로 계산하고, AI는 공고문에 명시된 비교 대상이 있을 때만
 *      그걸 참고해 해설한다 — "최근 당첨자 평균"처럼 우리에게 없는 데이터는 지어내지
 *      않는다. 이 프로젝트엔 과거 당첨자 평균 점수 데이터가 없다는 게 알려진 한계다)
 *   3. 경쟁강도 — competitionIntensity (공고문에 실제로 적힌 경우만)
 *   4. 유형별 충족/미충족 요건 — supplyTypes[].metRequirements/unmetRequirements
 *   5. 지원 가능 전용면적·공급방식 — eligibleAreaAndSupplyMethod (공고문에 실제로
 *      적힌 경우만)
 *
 * 안전장치(이전 ai-recommend 기능에서 그대로 가져온 핵심 원칙): AI가 내놓는 모든
 * "원문 인용(sourceQuote)"은 서버에서 실제 추출된 원문의 부분 문자열인지 검증하고,
 * 일치하지 않으면 그 항목은 조용히 버린다(=없었던 일로 취급) — 근거 없는 주장을
 * 사용자에게 보여주는 것이 이 기능의 가장 위험한 실패 모드이기 때문이다.
 */

export type SupplyCategory = "일반공급" | "특별공급" | "기타";
export type SupplyVerdict = "가능" | "불가능" | "판단 보류";

export interface SupplyTypeDiagnosis {
  name: string;
  category: SupplyCategory;
  verdict: SupplyVerdict;
  reasoning: string;
  metRequirements: string[];
  unmetRequirements: string[];
  sourceQuote: string;
  sourcePage: number | null;
}

export interface CitedNote {
  note: string;
  sourceQuote: string;
  sourcePage: number | null;
}

export interface GajeomSummary {
  notApplicable: boolean;
  notApplicableReason?: string;
  total: number;
  maxTotal: number;
  hasUnknown: boolean;
  breakdown: { label: string; points: number; maxPoints: number; status: string; note?: string }[];
  sourceNote: string;
}

export interface DiagnosisReport {
  summary: string;
  gajeom: GajeomSummary;
  scoreCommentary: string;
  supplyTypes: SupplyTypeDiagnosis[];
  competitionIntensity: CitedNote;
  eligibleAreaAndSupplyMethod: CitedNote;
  caveats: string[];
}

// 한때 응답 속도를 위해 70,000자까지 낮췄었는데, 실사용에서 실제 공고문의
// 중요한 내용이 통째로 잘려나가는 더 심각한 문제를 일으켰다 — 속도보다 완성도가
// 우선이라고 판단해 되돌린다. maxDuration을 120초로 늘려둔 여유가 있으니, 글자
// 수를 깎아 속도를 버는 것보다 내용을 빠뜨리지 않는 쪽을 택한다. Gemini
// flash 계열 모델 자체의 컨텍스트 한도(보통 수십만 토큰 이상)에는 전혀 못
// 미치는 수준이라 모델 쪽 제약은 아니다. 그래도 끝이 없진 않게 200,000자에서
// 끊고, 잘리는 경우는 기존처럼 caveats에 안내된다.
const MAX_NOTICE_TEXT_CHARS = 200_000;

const SUPPLY_TYPE_SCHEMA = {
  type: "object",
  properties: {
    name: { type: "string" },
    category: { type: "string", enum: ["일반공급", "특별공급", "기타"] },
    verdict: { type: "string", enum: ["가능", "불가능", "판단 보류"] },
    reasoning: { type: "string" },
    metRequirements: { type: "array", items: { type: "string" } },
    unmetRequirements: { type: "array", items: { type: "string" } },
    sourceQuote: { type: "string" },
    // Gemini REST의 responseSchema는 JSON Schema가 아니라 구글 자체 proto 기반
    // Schema라 "type"에 ["integer","null"] 같은 배열을 주면 400 에러가 난다(이전
    // ai-recommend 기능에서 실제 프로덕션 호출로 확인된 버그) — nullable은 별도
    // nullable: true 필드로 표현해야 한다.
    sourcePage: { type: "integer", nullable: true },
  },
  required: ["name", "category", "verdict", "reasoning", "metRequirements", "unmetRequirements", "sourceQuote", "sourcePage"],
} as const;

const CITED_NOTE_SCHEMA = {
  type: "object",
  properties: {
    note: { type: "string" },
    sourceQuote: { type: "string" },
    sourcePage: { type: "integer", nullable: true },
  },
  required: ["note", "sourceQuote", "sourcePage"],
} as const;

const RESPONSE_SCHEMA = {
  type: "object",
  properties: {
    summary: { type: "string" },
    scoreCommentary: { type: "string" },
    supplyTypes: { type: "array", items: SUPPLY_TYPE_SCHEMA },
    competitionIntensity: CITED_NOTE_SCHEMA,
    eligibleAreaAndSupplyMethod: CITED_NOTE_SCHEMA,
    caveats: { type: "array", items: { type: "string" } },
  },
  required: ["summary", "scoreCommentary", "supplyTypes", "competitionIntensity", "eligibleAreaAndSupplyMethod", "caveats"],
} as const;

function profileLines(p: Partial<ApplicantProfile>): string {
  const yn = (v: boolean | undefined) => (v == null ? "미입력" : v ? "예" : "아니오");
  const won = (v: number | undefined) => (v == null ? "미입력" : `${v.toLocaleString("ko-KR")}원`);
  return [
    `생년월일: ${p.birthDate ?? "미입력"}`,
    `혼인 상태: ${p.maritalStatus ?? "미입력"}`,
    `혼인신고일: ${p.marriageRegisteredOn ?? "미입력"}`,
    `세대주 여부: ${yn(p.isHouseholder)}`,
    `세대원 수: ${p.householdSize ?? "미입력"}`,
    `주택 소유 현황: ${p.housingOwnership ?? "미입력"}`,
    `과거 주택 소유 이력: ${yn(p.previouslyOwnedHome)}${p.homeDisposedOn ? ` (처분일 ${p.homeDisposedOn})` : ""}`,
    `현재 거주지: ${p.residenceAddress ?? "미입력"}`,
    `현 거주지 전입일: ${p.residenceSince ?? "미입력"}`,
    `가구 월 소득(세전): ${won(p.householdMonthlyIncomeWon)}`,
    `맞벌이 여부: ${yn(p.dualIncome)}`,
    `총자산: ${won(p.totalAssetWon)}`,
    `자동차가액: ${won(p.vehicleValueWon)}`,
    `청약통장 종류: ${p.accountType ?? "미입력"}${
      p.accountType === "청년 주택드림 청약통장"
        ? " (주택청약종합저축의 청년 전용 상품 — 가입기간·순위 산정은 일반 청약종합저축과 동일하게 적용됨)"
        : ""
    }`,
    `청약통장 가입일: ${p.accountJoinedOn ?? "미입력"}`,
    `청약통장 약정 납입횟수: ${p.accountInstallments ?? "미입력"}`,
    `부양가족수: ${p.dependentsCount ?? "미입력"}`,
    `미성년 자녀수: ${p.minorChildrenCount ?? "미입력"}`,
    `2023.3.28. 이후 출생 자녀수: ${p.childrenBornAfter20230328 ?? "미입력"}`,
    `세대구성원 전원 무주택(생애최초 특공 가능성): ${yn(p.neverOwnedHomeHouseholdWide)}`,
    `만65세 이상 직계존속 3년 이상 부양(노부모부양): ${yn(p.supportsElderlyParent3YearsPlus)}`,
    `기관추천 특별공급 대상 가능성: ${yn(p.institutionalRecommendationCandidate)}`,
    `장애 등록: ${yn(p.hasDisabilityRegistered)}`,
    `생계급여 수급자: ${yn(p.isBasicLivelihoodRecipient)}`,
    `의료급여 수급자: ${yn(p.isMedicalAidRecipient)}`,
    `차상위계층: ${yn(p.isNearPovertyClass)}`,
  ].join("\n");
}

function buildPrompt(noticeText: string, profile: Partial<ApplicantProfile>, gajeom: ReturnType<typeof computeGajeom>, truncated: boolean): string {
  const gajeomLine = gajeom.notApplicable
    ? `민영주택 일반공급 가점제: 해당 없음 — ${gajeom.notApplicableReason}`
    : `민영주택 일반공급 가점제(서버에서 계산된 확정값, 재계산하지 말고 그대로 인용): 총 ${gajeom.total}점/${gajeom.maxTotal}점` +
      ` (무주택기간 ${gajeom.homelessPeriod.points}/${gajeom.homelessPeriod.maxPoints}, 부양가족수 ${gajeom.dependents.points}/${gajeom.dependents.maxPoints}, 청약통장가입기간 ${gajeom.membershipPeriod.points}/${gajeom.membershipPeriod.maxPoints})` +
      (gajeom.hasUnknown ? " — 일부 항목은 정보 미입력으로 0점 처리되어 실제보다 낮게 나왔을 수 있음" : "");

  return `당신은 한국 공공·민간 주택청약 입주자모집공고문을 분석해 "청약 진단 리포트"를
작성하는 보조 도구입니다. 아래 공고문 원문과 신청자 프로필을 바탕으로, 이 공고문이
제공하는 공급유형들 각각에 대해 신청자가 얼마나 해당하는지, 그리고 전체적인 전략을
정리하세요.

**절대 규칙(반드시 지켜야 함 — 어기면 사용자에게 실제 피해를 줄 수 있습니다):**
1. 이 분석은 참고용 "AI 추정"입니다. 확정적인 "당첨된다/떨어진다"가 아니라 verdict
   필드(가능/불가능/판단 보류)로만 표현하세요. 정보가 부족하면 "판단 보류"를 쓰세요.
2. 모든 sourceQuote는 아래 [공고문 원문]에 실제로 존재하는 문자열을 그대로(의역·요약
   금지) 복사해야 합니다. 이 인용문은 이후 시스템이 원문과 정확히 일치하는지 검사해서,
   일치하지 않으면 그 항목 전체를 버립니다. 근거가 될 만한 원문을 못 찾았다면 그 항목을
   아예 만들지 마세요. 숫자(소득, 면적, 보증금, 경쟁률 등)를 절대 추측해서 채우지
   마세요.
3. competitionIntensity와 eligibleAreaAndSupplyMethod는 공고문에 실제로 명시된
   내용이 있을 때만 note를 채우고 sourceQuote를 함께 다세요. 공고문에 없으면
   note에 "공고문에서 관련 정보를 확인하지 못했습니다"라고 쓰고 sourceQuote는
   빈 문자열로 두세요. 외부 통계(예: 최근 당첨자 평균 점수, 작년 경쟁률)를 당신의
   일반 지식으로 지어내지 마세요 — 이 서비스는 그런 과거 데이터베이스를 갖고 있지
   않습니다.
4. 신청자의 가점(아래 [청약가점] 참고)은 이미 서버에서 정확히 계산되어 있습니다.
   당신은 이 숫자를 다시 계산하거나 바꾸지 말고, scoreCommentary에서 그대로 인용하며
   공고문에 비교할 만한 기준(예: "전회차 커트라인 OO점" 같은 문구)이 실제로 있을 때만
   그것과 비교하세요. 없으면 "이 점수를 비교할 공고문 내 기준을 찾지 못했습니다"라고
   쓰세요.
5. caveats에는 이 분석의 한계를 최소 1개 이상 반드시 적으세요(예: 정성적 판단이라
   최종 자격은 서류심사로 결정됨, 과거 당첨 데이터가 없어 경쟁강도를 객관적으로
   비교할 수 없음 등).
6. 원문 각 페이지는 "--- N쪽 ---" 마커로 구분되어 있습니다. sourceQuote가 속한
   페이지 번호를 sourcePage에 정확히 적으세요. 확신할 수 없으면 null을 쓰세요.
7. supplyTypes는 이 공고문이 실제로 제공하는 공급유형만 담으세요(일반공급, 그리고
   공고문에 실제로 나온 특별공급 유형들). 존재하지 않는 유형을 지어내지 마세요.
8. 응답은 최대한 간결하게 쓰세요(길게 쓴다고 더 정확해지지 않고, 응답 시간만
   늘어나 타임아웃 위험이 커집니다): reasoning은 1문장으로, metRequirements와
   unmetRequirements는 각각 항목 2개 이내로 쓰고 각 항목은 1문장 이내로 쓰세요.
   단, 이 길이 제한 때문에 중요한 근거(sourceQuote, 숫자 등)를 생략하지는 마세요.
${truncated ? "\n주의: 원문이 너무 길어 뒷부분이 잘렸습니다. 이 점을 caveats에 반드시 언급하세요.\n" : ""}
[신청자 프로필]
${profileLines(profile)}

[청약가점]
${gajeomLine}

[공고문 원문]
${noticeText}`;
}

function safeErrorMessage(e: unknown, apiKey: string | undefined): string {
  if (e instanceof Error) {
    if (apiKey && e.message.includes(apiKey)) return "AI 분석 중 오류가 발생했습니다.";
    return e.message;
  }
  return "AI 분석 중 알 수 없는 오류가 발생했습니다.";
}

function gajeomToSummary(g: ReturnType<typeof computeGajeom>): GajeomSummary {
  return {
    notApplicable: g.notApplicable,
    notApplicableReason: g.notApplicableReason,
    total: g.total,
    maxTotal: g.maxTotal,
    hasUnknown: g.hasUnknown,
    sourceNote: g.sourceNote,
    breakdown: [g.homelessPeriod, g.dependents, g.membershipPeriod].map((i) => ({
      label: i.label,
      points: i.points,
      maxPoints: i.maxPoints,
      status: i.status,
      note: i.note,
    })),
  };
}

function verifyCitedNote(note: unknown, noticeTextRaw: string): CitedNote {
  const n = note as Partial<CitedNote> | undefined;
  const quote = typeof n?.sourceQuote === "string" ? n.sourceQuote : "";
  if (quote.trim().length > 0 && noticeTextRaw.includes(quote)) {
    return { note: n?.note ?? "", sourceQuote: quote, sourcePage: typeof n?.sourcePage === "number" ? n.sourcePage : null };
  }
  return { note: "공고문에서 관련 정보를 확인하지 못했습니다.", sourceQuote: "", sourcePage: null };
}

interface ParsedAiResponse {
  summary: string;
  scoreCommentary: string;
  supplyTypes: SupplyTypeDiagnosis[];
  competitionIntensity: CitedNote;
  eligibleAreaAndSupplyMethod: CitedNote;
  caveats: string[];
}

type ModelAttemptResult = { ok: true; parsed: ParsedAiResponse } | { ok: false; status: number; message: string };

// 모델 하나에 대한 Gemini 호출 + 응답 검증을 한 번 수행한다. 여러 모델을
// 순서대로 시도하는 POST 핸들러의 루프에서 재사용한다.
async function attemptDiagnosis(model: string, apiKey: string, prompt: string, timeoutMs: number): Promise<ModelAttemptResult> {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.max(1_000, timeoutMs));

  let geminiRes: Response;
  try {
    geminiRes = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: controller.signal,
      body: JSON.stringify({
        contents: [{ role: "user", parts: [{ text: prompt }] }],
        generationConfig: {
          responseMimeType: "application/json",
          responseSchema: RESPONSE_SCHEMA,
          // 실측 기반 타임아웃 완화 시도: gemini-3.8-flash는 기본적으로 내부
          // "thinking"(확장 추론)을 거치는데, 이게 60초 타임아웃의 주 원인 중
          // 하나로 의심된다. 공식 문서(ai.google.dev/api/generate-content)에는
          // 이 classic generateContent 엔드포인트용 GenerationConfig 필드표가
          // 없어 thinkingConfig 지원 여부가 문서로는 확인되지 않았지만, 실측으로
          // gemini-3.8-flash·gemini-3.5-flash 둘 다 이 필드를 줘도 400이 나지
          // 않는 것은 확인했다.
          thinkingConfig: { thinkingBudget: 0 },
        },
      }),
    });
  } catch (e) {
    if (e instanceof Error && e.name === "AbortError") {
      return { ok: false, status: 504, message: `AI 모델(${model}) 응답이 시간 안에 오지 않았습니다.` };
    }
    return { ok: false, status: 502, message: `AI 분석 서버에 연결하지 못했습니다: ${safeErrorMessage(e, apiKey)}` };
  } finally {
    clearTimeout(timer);
  }

  if (!geminiRes.ok) {
    let detail = "";
    try {
      const errJson = (await geminiRes.json()) as { error?: { message?: string } };
      detail = errJson.error?.message ?? "";
    } catch {
      // 응답 본문이 JSON이 아니면 무시하고 상태 코드만 안내.
    }
    const cleaned = detail.replaceAll(apiKey, "").trim();
    return {
      ok: false,
      status: geminiRes.status,
      message:
        geminiRes.status === 404
          ? `AI 모델(${model})을 찾을 수 없습니다.`
          : `AI 분석 요청이 실패했습니다(${model}, ${geminiRes.status})${cleaned ? `: ${cleaned}` : ""}`,
    };
  }

  let geminiJson: unknown;
  try {
    geminiJson = await geminiRes.json();
  } catch {
    return { ok: false, status: 502, message: "AI 응답을 해석하지 못했습니다." };
  }

  const candidate = (geminiJson as { candidates?: Array<{ content?: { parts?: Array<{ text?: string }> }; finishReason?: string }> }).candidates?.[0];
  if (!candidate) {
    return { ok: false, status: 502, message: "AI가 응답을 생성하지 못했습니다(안전 필터 등으로 차단됐을 수 있어요)." };
  }
  if (candidate.finishReason && candidate.finishReason !== "STOP") {
    return { ok: false, status: 502, message: `AI 응답이 완전하지 않아요(사유: ${candidate.finishReason}).` };
  }

  const text = candidate.content?.parts?.[0]?.text;
  if (!text) {
    return { ok: false, status: 502, message: "AI 응답에 내용이 없습니다." };
  }

  let parsed: ParsedAiResponse;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { ok: false, status: 502, message: "AI 응답이 올바른 JSON 형식이 아니었습니다." };
  }

  if (
    typeof parsed.summary !== "string" ||
    typeof parsed.scoreCommentary !== "string" ||
    !Array.isArray(parsed.supplyTypes) ||
    !Array.isArray(parsed.caveats)
  ) {
    return { ok: false, status: 502, message: "AI 응답 형식이 예상과 달랐습니다." };
  }

  return { ok: true, parsed };
}

export async function POST(req: NextRequest) {
  let body: { noticeText?: unknown; profile?: unknown };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "요청 본문이 올바른 JSON이 아닙니다." }, { status: 400 });
  }

  const noticeTextRaw = typeof body.noticeText === "string" ? body.noticeText : "";
  if (!noticeTextRaw.trim()) {
    return NextResponse.json({ error: "분석할 공고문 원문이 없습니다." }, { status: 400 });
  }
  const profile = (body.profile ?? {}) as Partial<ApplicantProfile>;

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    return NextResponse.json({ error: "GEMINI_API_KEY가 설정되지 않았습니다." }, { status: 500 });
  }

  const gajeom = computeGajeom(profile as ApplicantProfile);

  const truncated = noticeTextRaw.length > MAX_NOTICE_TEXT_CHARS;
  const noticeText = truncated ? noticeTextRaw.slice(0, MAX_NOTICE_TEXT_CHARS) : noticeTextRaw;

  // 모델 2개를 순서대로 시도한다. 2026-12-17 실측: gemini-3.8-flash(최신)는
  // 응답이 빠르지만 무료 티어가 "하루 20회"로 빡빡하고(generativelanguage.
  // googleapis.com의 429 메시지에 한도 숫자가 그대로 찍혀 나옴), 한 단계 이전
  // 세대인 gemini-3.5-flash는 할당량이 더 넉넉해 보이지만 응답이 느려서(실측
  // 44~60초+) 그 자체로 60초 타임아웃 위험이 있다. 그래서 둘 다 쓴다 — 빠른
  // 모델을 먼저 시도하고, 그게 실패(할당량 초과·혼잡·오류 등)하면 느리지만
  // 아직 쓸 수 있는 모델로 자동 전환한다. 필요하면 Vercel 환경변수
  // GEMINI_MODEL(1순위)·GEMINI_MODEL_FALLBACK(2순위)으로 둘 다 바꿀 수 있다.
  const modelCandidates = [process.env.GEMINI_MODEL ?? "gemini-3.8-flash", process.env.GEMINI_MODEL_FALLBACK ?? "gemini-3.5-flash"];

  const prompt = buildPrompt(noticeText, profile, gajeom, truncated);

  // Vercel 서버리스 120초 상한(maxDuration) 안에서 두 모델을 순서대로 시도해야
  // 하므로 예산을 나눠 쓴다 — 안전 마진 8초를 남겨두고, 마지막 후보에게는 남은
  // 예산을 전부 주고 그 전 후보는 최대 40초까지만 기다린 뒤 다음으로 넘어간다.
  // (1순위가 빠르게 실패하는 평소 패턴이면 2순위가 100초 가까이 받게 되어,
  // 실측된 44~60초대 응답 시간에 여유가 많이 생긴다.)
  const TOTAL_BUDGET_MS = 112_000;
  const requestStart = Date.now();

  let success: ParsedAiResponse | null = null;
  let successModel = modelCandidates[0];
  let lastFailure: { status: number; message: string } | null = null;

  for (let i = 0; i < modelCandidates.length; i++) {
    const remaining = TOTAL_BUDGET_MS - (Date.now() - requestStart);
    if (remaining < 8_000) break; // 더 시도할 시간이 없음
    const isLast = i === modelCandidates.length - 1;
    const attemptBudget = isLast ? remaining : Math.min(remaining, 40_000);

    const result = await attemptDiagnosis(modelCandidates[i], apiKey, prompt, attemptBudget);
    if (result.ok) {
      success = result.parsed;
      successModel = modelCandidates[i];
      break;
    }
    lastFailure = { status: result.status, message: result.message };
  }

  if (!success) {
    return NextResponse.json({ error: lastFailure?.message ?? "AI 분석에 실패했습니다." }, { status: lastFailure?.status ?? 502 });
  }

  const parsed = success;

  // 인용문 검증: sourceQuote가 실제로 원문(잘리기 전 noticeTextRaw 기준)에 존재하지
  // 않으면 해당 항목을 통째로 버린다 — "인용 근거가 실제로는 없는" 항목을 그대로
  // 보여주는 것이야말로 이 기능의 안전장치를 무력화하는 최악의 실패 모드다.
  const verifiedSupplyTypes = parsed.supplyTypes.filter((u) => {
    return typeof u.sourceQuote === "string" && u.sourceQuote.trim().length > 0 && noticeTextRaw.includes(u.sourceQuote);
  });
  const droppedCount = parsed.supplyTypes.length - verifiedSupplyTypes.length;

  const competitionIntensity = verifyCitedNote(parsed.competitionIntensity, noticeTextRaw);
  const eligibleAreaAndSupplyMethod = verifyCitedNote(parsed.eligibleAreaAndSupplyMethod, noticeTextRaw);

  const caveats = [...parsed.caveats];
  if (droppedCount > 0) {
    caveats.push(`AI가 제시한 공급유형 항목 중 ${droppedCount}건은 원문에서 정확히 일치하는 인용문을 찾지 못해 제외했습니다.`);
  }
  if (truncated) {
    caveats.push("공고문이 길어 일부 뒷부분은 분석에서 제외됐습니다(전체 원문은 직접 확인해주세요).");
  }
  if (gajeom.hasUnknown) {
    caveats.push("청약가점 계산에 필요한 정보 중 일부가 입력되지 않아, 실제 가점보다 낮게 계산됐을 수 있습니다.");
  }
  if (successModel !== modelCandidates[0]) {
    caveats.push(
      `1순위 AI 모델(${modelCandidates[0]})이 응답하지 못해 대체 모델(${successModel})로 분석했습니다 — 응답이 평소보다 늦었을 수 있고 분석 품질이 약간 다를 수 있습니다.`,
    );
  }
  if (caveats.length === 0) {
    caveats.push("이 분석은 AI 추정이며, 최종 자격은 반드시 공고문 원문과 서류심사로 확인해야 합니다.");
  }

  const result: DiagnosisReport = {
    summary: parsed.summary,
    gajeom: gajeomToSummary(gajeom),
    scoreCommentary: parsed.scoreCommentary,
    supplyTypes: verifiedSupplyTypes,
    competitionIntensity,
    eligibleAreaAndSupplyMethod,
    caveats,
  };

  return NextResponse.json(result);
}
