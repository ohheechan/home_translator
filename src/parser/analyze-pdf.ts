/**
 * Upload.tsx의 handleUpload와 "공고 둘러보기"에서 가져온 PDF를 분석하는 흐름이
 * 완전히 같아서(base64 → /api/extract → parseShJangiJeonse → classify) 공유
 * 함수로 뽑았다. 호출부(화면)는 결과를 어떻게 WizardState에 반영할지만 결정한다.
 *
 * 실측 버그 수정(제8차 장기전세주택2(미리내집) 업로드 시 잘못된 분석 결과가 나오던
 * 문제): sh-jangi-jeonse.ts의 회차탐지 정규식이 "장기전세주택2"를 자기 상품의 회차로
 * 오매칭하던 게 원인이었다(이미 별도 커밋에서 수정됨, sh-jangi-jeonse.ts 코멘트 참고).
 * 그 수정만으로는 "장기전세주택2" 업로드가 안전하게 Tier C(범용 메타데이터만)로
 * 빠지는 데서 그쳐서, 여기서는 SH1으로 인식되지 않은 문서를 sh-jangi-jeonse2 파서로
 * 한 번 더 시도한다 — sh-jangi-jeonse가 "sh-jangi-jeonse-unknown"을 내는 경우에만
 * (= SH1 서식이 아니라고 이미 판정된 경우에만) 시도하므로, SH1으로 정상 인식되는
 * 기존 문서(49·50차 등)의 동작에는 전혀 영향을 주지 않는다.
 */
import type { Step, WizardState } from "../app/wizard/types";
import type { PdfExtraction } from "./types";
import { parseShJangiJeonse } from "./sh-jangi-jeonse";
import { parseShJangiJeonse2 } from "./sh-jangi-jeonse2";
import { classifyShJangiJeonseParse, classifyShJangiJeonse2Parse } from "./classify";
import { extractGenericMetadata } from "./generic-metadata";
import { buildPaginatedRawText } from "./raw-text";

export interface AnalyzePdfResult {
  doc: WizardState["doc"];
  nextStep: Step;
}

export async function analyzePdfBase64(pdfBase64: string): Promise<AnalyzePdfResult> {
  const res = await fetch("/api/extract", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ pdfBase64 }),
  });
  const json = await res.json();
  if (!res.ok) {
    throw new Error(json.error ?? "PDF 추출에 실패했습니다.");
  }
  const pdf = json as PdfExtraction;

  let { program, medianIncomeTable, warnings } = parseShJangiJeonse(pdf);
  let { tier, reasons } = classifyShJangiJeonseParse(program, warnings);

  // SH1(장기전세주택) 서식으로 전혀 인식되지 않은 문서만 SH2(장기전세주택2·미리내집)로
  // 재시도한다 — SH1으로 이미 인식된(A든 B든) 문서는 절대 여기로 오지 않아 기존
  // 동작이 보존된다.
  if (program.id === "sh-jangi-jeonse-unknown") {
    const jangi2Result = parseShJangiJeonse2(pdf);
    const jangi2Classification = classifyShJangiJeonse2Parse(jangi2Result.program, jangi2Result.warnings);
    if (jangi2Classification.tier !== "C") {
      program = jangi2Result.program;
      medianIncomeTable = jangi2Result.medianIncomeTable;
      warnings = jangi2Result.warnings;
      tier = jangi2Classification.tier;
      reasons = jangi2Classification.reasons;
    }
  }

  if (tier === "A") {
    return {
      nextStep: "area-select",
      doc: {
        tier,
        program,
        medianIncomeTable: medianIncomeTable ?? null,
        parseWarnings: warnings,
        tierReasons: reasons,
        genericMetadata: null,
        rawText: null,
      },
    };
  }

  if (tier === "B") {
    return {
      nextStep: "tier-b",
      doc: {
        tier,
        program,
        medianIncomeTable: medianIncomeTable ?? null,
        parseWarnings: warnings,
        tierReasons: reasons,
        genericMetadata: extractGenericMetadata(pdf),
        rawText: buildPaginatedRawText(pdf),
      },
    };
  }

  return {
    nextStep: "tier-c",
    doc: {
      tier,
      program: null,
      medianIncomeTable: null,
      parseWarnings: warnings,
      tierReasons: reasons,
      genericMetadata: extractGenericMetadata(pdf),
      rawText: buildPaginatedRawText(pdf),
    },
  };
}

export function fileToBase64(file: File | Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = reader.result as string;
      const commaIdx = result.indexOf(",");
      resolve(result.slice(commaIdx + 1));
    };
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}
