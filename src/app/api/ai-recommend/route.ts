import { NextRequest, NextResponse } from "next/server";
import type { BaseProfile } from "../../../types/profile";

export const runtime = "nodejs";
// Gemini flash 호출 + 공고문 전체(최대 수십 쪽) 프롬프트라 기본 서버리스 타임아웃(약 10초,
// Hobby 플랜 기준)을 넘길 수 있어 명시적으로 늘려둔다. (src/app/api/sh-notices/[seq]/pdf/route.ts
// 에서 이미 쓰는 것과 같은 Next.js App Router 표준 export.)
export const maxDuration = 30;

/**
 * Tier C(규칙기반 파서가 지원하지 않는 서식) 공고문 전용 "AI 추정" 결과 타입.
 * 이 기능은 src/parser/* 의 결정론적 파서와 완전히 분리된, 신뢰도가 낮은 별도
 * 경로다 — Result.tsx의 확정 판정과 절대 혼동되면 안 되고, 화면에서도 항상
 * "확정 판정이 아님"을 명시해야 한다(AIRecommend.tsx 참고).
 */
export interface AiRecommendationUnit {
  /** 예: "강남구 래미안 레벤투스 45㎡" */
  label: string;
  fit: "관심 가져볼 만함" | "보통" | "어려울 수 있음" | "정보 부족";
  /** 사용자 프로필과 비교한 판단 근거, 한국어 평문 */
  reasoning: string;
  /** 판단 근거가 된 원문을 그대로(의역 금지) 인용 */
  sourceQuote: string;
  /** 위 인용문이 있는 페이지 번호. 못 찾으면 null */
  sourcePage: number | null;
}

export interface AiRecommendationResult {
  /** 1-2문장, 이 공고문 전체에 대한 짧은 개요 */
  summary: string;
  units: AiRecommendationUnit[];
  /** 이 AI 분석의 한계, 확인이 더 필요한 부분(항상 최소 1개 이상) */
  caveats: string[];
}

const MAX_NOTICE_TEXT_CHARS = 150_000;

const RESPONSE_SCHEMA = {
  type: "object",
  properties: {
    summary: { type: "string" },
    units: {
      type: "array",
      items: {
        type: "object",
        properties: {
          label: { type: "string" },
          fit: {
            type: "string",
            enum: ["관심 가져볼 만함", "보통", "어려울 수 있음", "정보 부족"],
          },
          reasoning: { type: "string" },
          sourceQuote: { type: "string" },
          // Gemini REST API의 responseSchema는 JSON Schema가 아니라 구글 자체 proto
          // 기반 Schema다(google.ai.generativelanguage.v1beta.Schema) — "type" 필드는
          // 문자열 enum 하나만 담는 단일 필드라 ["integer","null"] 같은 배열을 주면
          // "Proto field is not repeating, cannot start list" 400 에러가 난다(2026.9.11
          // 실제 프로덕션 호출에서 직접 확인). nullable 값은 type은 그대로 두고 별도
          // nullable: true 필드로 표현해야 한다.
          sourcePage: { type: "integer", nullable: true },
        },
        required: ["label", "fit", "reasoning", "sourceQuote", "sourcePage"],
      },
    },
    caveats: { type: "array", items: { type: "string" } },
  },
  required: ["summary", "units", "caveats"],
} as const;

function buildPrompt(noticeText: string, profile: Partial<BaseProfile>, truncated: boolean): string {
  // 프로필 값 중 없는 항목은 "미입력"으로 명시해서 모델이 없는 값을 지어내지 않게 한다.
  const profileLines = [
    `가구 월 소득(세전, 원): ${profile.householdMonthlyIncomeWon ?? "미입력"}`,
    `가구원 수: ${profile.householdSize ?? "미입력"}`,
    `맞벌이 여부: ${profile.dualIncome == null ? "미입력" : profile.dualIncome ? "맞벌이" : "외벌이/단독가구"}`,
    `총자산(원): ${profile.totalAssetWon ?? "미입력"}`,
    `자동차가액(원): ${profile.vehicleValueWon ?? "미입력"}`,
    `청약통장 종류: ${profile.accountType ?? "미입력"}`,
    `청약통장 가입일: ${profile.joinedOn ?? "미입력"}`,
    `약정 납입횟수: ${profile.installments ?? "미입력"}`,
    `현재 거주 자치구: ${profile.residenceDistrict ?? "미입력"}`,
    `주택 소유 현황: ${profile.housingOwnership ?? "미입력"}`,
    `주거약자형 대상 여부: ${profile.accessibleHousingTarget == null ? "미입력" : profile.accessibleHousingTarget ? "대상" : "대상 아님"}`,
    `혼인 상태: ${profile.maritalStatus ?? "미입력"}`,
  ].join("\n");

  return `당신은 한국 공공주택 청약 공고문을 분석하는 보조 도구입니다. 아래 공고문 원문과
사용자 프로필을 보고, 이 공고문에 등장하는 단지/동/평형(공급유형) 옵션들이 사용자
프로필과 비교했을 때 상대적으로 얼마나 맞아 보이는지 참고 의견을 제공하세요.

**절대 규칙(반드시 지켜야 함, 이 규칙을 어기면 이 결과는 사용자에게 실제 피해를 줄 수 있습니다):**
1. 이 분석은 참고용 "AI 추정"일 뿐입니다. "당첨된다", "합격", "불합격", "신청 가능/불가능"처럼
   확정적으로 들리는 표현은 절대 쓰지 마세요. fit 필드의 4가지 값(관심 가져볼 만함/보통/
   어려울 수 있음/정보 부족)으로만 상대적인 정도를 표현하세요.
2. units[].sourceQuote는 아래 원문에서 실제로 존재하는 문자열을 그대로(의역·요약 금지)
   복사해야 합니다. 이 인용문은 이후 시스템이 원문과 정확히 일치하는지 검사합니다.
   근거가 될 만한 원문을 찾지 못했다면 그 claim은 아예 만들지 말거나, fit을
   "정보 부족"으로 표시하세요. 숫자(소득, 면적, 보증금 등)를 절대 추측해서 채우지 마세요
   — 원문에 명확히 없으면 caveats에 "이 부분은 원문에서 명확히 확인하지 못했습니다"라고
   적으세요.
3. 공고문에 여러 단지/동/평형이 명확히 구분되어 있지 않거나, 확신을 갖고 추출할 수 있는
   옵션이 없다면 units는 빈 배열로 두고, summary와 caveats에 그 이유를 설명하세요.
   존재하지 않는 단지나 평형을 지어내지 마세요.
4. caveats에는 이 분석의 한계(예: 정성적 판단이라 최종 자격은 서류심사로 결정됨, 놓쳤을
   수 있는 조건 등)를 최소 1개 이상 반드시 적으세요.
5. 원문 각 페이지는 "--- N쪽 ---" 형태의 마커로 구분되어 있습니다. sourceQuote가 속한
   페이지 번호를 sourcePage에 정확히 적으세요. 어느 페이지인지 확신할 수 없으면 null을
   쓰세요.
${truncated ? "\n주의: 원문이 너무 길어 뒷부분이 잘렸습니다. 이 점을 caveats에 반드시 언급하세요.\n" : ""}
[사용자 프로필]
${profileLines}

[공고문 원문]
${noticeText}`;
}

function safeErrorMessage(e: unknown): string {
  // Gemini 응답 본문이나 에러 객체를 그대로 노출하면 API 키가 쿼리스트링에 남아있는
  // fetch URL 등이 섞여 나올 위험이 있어(예: fetch 자체 에러 메시지에 URL 포함), 절대
  // 원본 에러 문자열을 그대로 클라이언트에 돌려주지 않는다.
  if (e instanceof Error) {
    // API 키가 우연히도 메시지에 포함될 가능성을 원천 차단.
    const apiKey = process.env.GEMINI_API_KEY;
    if (apiKey && e.message.includes(apiKey)) {
      return "AI 분석 중 오류가 발생했습니다.";
    }
    return e.message;
  }
  return "AI 분석 중 알 수 없는 오류가 발생했습니다.";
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
  const profile = (body.profile ?? {}) as Partial<BaseProfile>;

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    return NextResponse.json({ error: "GEMINI_API_KEY가 설정되지 않았습니다." }, { status: 500 });
  }

  const truncated = noticeTextRaw.length > MAX_NOTICE_TEXT_CHARS;
  const noticeText = truncated ? noticeTextRaw.slice(0, MAX_NOTICE_TEXT_CHARS) : noticeTextRaw;

  // 모델명은 시간이 지나면 바뀐다 — 2026.9.11 기준 웹 검색(ai.google.dev/gemini-api/docs/pricing)으로
  // 직접 확인한 무료 티어 최신 flash 모델로 설정해둔다("gemini-2.5-flash"는 같은 무료 티어에
  // 여전히 남아있지만 한 세대 이전 모델이라 최신을 기본값으로 씀). 이후 이 모델명이 404를
  // 내면(구글이 또 모델을 갈아치우면), 코드를 고칠 필요 없이 Vercel 환경변수 GEMINI_MODEL을
  // https://ai.google.dev/gemini-api/docs/models 에 나온 현재 유효한 모델명으로 바꾸기만 하면 된다.
  const model = process.env.GEMINI_MODEL ?? "gemini-3.8-flash";
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`;

  const prompt = buildPrompt(noticeText, profile, truncated);

  let geminiRes: Response;
  try {
    geminiRes = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        contents: [{ role: "user", parts: [{ text: prompt }] }],
        generationConfig: {
          responseMimeType: "application/json",
          responseSchema: RESPONSE_SCHEMA,
        },
      }),
    });
  } catch (e) {
    // fetch 자체가 실패한 경우(네트워크 오류) — apiKey가 담긴 url을 절대 그대로 노출하지 않는다.
    return NextResponse.json(
      { error: `AI 분석 서버에 연결하지 못했습니다: ${safeErrorMessage(e)}` },
      { status: 502 },
    );
  }

  if (!geminiRes.ok) {
    let detail = "";
    try {
      const errJson = (await geminiRes.json()) as { error?: { message?: string } };
      detail = errJson.error?.message ?? "";
    } catch {
      // 응답 본문이 JSON이 아니면 무시하고 상태 코드만 안내.
    }
    // Gemini 에러 메시지 안에 우연히 apiKey 쿼리스트링이 echo될 가능성을 대비해 제거.
    const cleaned = detail.replaceAll(apiKey, "").trim();
    return NextResponse.json(
      {
        error:
          geminiRes.status === 404
            ? `AI 모델(${model})을 찾을 수 없습니다. GEMINI_MODEL 환경변수를 최신 모델명으로 바꿔주세요.`
            : `AI 분석 요청이 실패했습니다(${geminiRes.status})${cleaned ? `: ${cleaned}` : ""}`,
      },
      { status: 502 },
    );
  }

  let geminiJson: unknown;
  try {
    geminiJson = await geminiRes.json();
  } catch {
    return NextResponse.json({ error: "AI 응답을 해석하지 못했습니다." }, { status: 502 });
  }

  // candidates[0].content.parts[0].text 안에 JSON 문자열이 들어있는 형태(Gemini REST 표준
  // generateContent 응답 구조). safety 차단 등으로 candidates가 비어있을 수 있어 방어적으로
  // 파싱한다.
  const candidate = (geminiJson as { candidates?: Array<{ content?: { parts?: Array<{ text?: string }> }; finishReason?: string }> })
    .candidates?.[0];
  if (!candidate) {
    return NextResponse.json(
      { error: "AI가 응답을 생성하지 못했습니다(안전 필터 등으로 차단됐을 수 있어요)." },
      { status: 502 },
    );
  }
  if (candidate.finishReason && candidate.finishReason !== "STOP") {
    return NextResponse.json(
      { error: `AI 응답이 완전하지 않아요(사유: ${candidate.finishReason}). 다시 시도해주세요.` },
      { status: 502 },
    );
  }

  const text = candidate.content?.parts?.[0]?.text;
  if (!text) {
    return NextResponse.json({ error: "AI 응답에 내용이 없습니다." }, { status: 502 });
  }

  let parsed: AiRecommendationResult;
  try {
    parsed = JSON.parse(text) as AiRecommendationResult;
  } catch {
    return NextResponse.json({ error: "AI 응답이 올바른 JSON 형식이 아니었습니다." }, { status: 502 });
  }

  // 최소한의 형태 검증(스키마 강제와 별개로, 모델이 스키마를 어길 가능성에 대비).
  if (typeof parsed.summary !== "string" || !Array.isArray(parsed.units) || !Array.isArray(parsed.caveats)) {
    return NextResponse.json({ error: "AI 응답 형식이 예상과 달랐습니다." }, { status: 502 });
  }

  // 인용문 검증: sourceQuote가 실제로 원문(잘리기 전 noticeTextRaw 기준, 사용자가 검증할
  // 대상은 결국 rawText 전체이므로)에 존재하지 않으면 해당 unit을 통째로 버린다 — "인용
  // 근거가 실제로는 없는" 항목을 그대로 보여주는 것이야말로 이 기능의 안전장치를
  // 무력화하는 최악의 실패 모드이기 때문에, 검증 실패 시 조용히 걸러내는 쪽을 택한다.
  const verifiedUnits = parsed.units.filter((u) => {
    return (
      typeof u.sourceQuote === "string" &&
      u.sourceQuote.trim().length > 0 &&
      noticeTextRaw.includes(u.sourceQuote)
    );
  });
  const droppedCount = parsed.units.length - verifiedUnits.length;

  const caveats = [...parsed.caveats];
  if (droppedCount > 0) {
    caveats.push(
      `AI가 제시한 항목 중 ${droppedCount}건은 원문에서 정확히 일치하는 인용문을 찾지 못해 제외했습니다.`,
    );
  }
  if (truncated) {
    caveats.push("공고문이 길어 일부 뒷부분은 분석에서 제외됐습니다(전체 원문은 직접 확인해주세요).");
  }
  if (caveats.length === 0) {
    caveats.push("이 분석은 AI 추정이며, 최종 자격은 반드시 공고문 원문과 서류심사로 확인해야 합니다.");
  }

  const result: AiRecommendationResult = {
    summary: parsed.summary,
    units: verifiedUnits,
    caveats,
  };

  return NextResponse.json(result);
}
