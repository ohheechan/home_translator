/**
 * PDF 업로드 → 텍스트 추출까지의 공유 흐름. 예전 버전은 여기서 SH 전용 규칙 기반
 * 파서(sh-jangi-jeonse.ts 등)를 돌려 Tier A/B/C를 분류했지만, 지금은 그 파서들을
 * 전부 폐기하고 AI(app/api/diagnose)가 공고문 원문 전체를 직접 읽고 판단하는
 * 구조로 바꿨다 — 그래서 이 파일은 "원문 추출"까지만 하고 "이해"는 하지 않는다.
 */
import type { PdfExtraction } from "./types";
import { extractGenericMetadata, type GenericDocumentMetadata } from "./generic-metadata";
import { buildPaginatedRawText } from "./raw-text";

export interface AnalyzedNotice {
  rawText: string;
  metadata: GenericDocumentMetadata;
  pageCount: number;
}

export async function analyzePdfBase64(pdfBase64: string): Promise<AnalyzedNotice> {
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
  return {
    rawText: buildPaginatedRawText(pdf),
    metadata: extractGenericMetadata(pdf),
    pageCount: pdf.pageCount,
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
