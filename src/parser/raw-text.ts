import type { PdfExtraction } from "./types";

/**
 * Tier B/C 문서의 원문 전체를 "AI 추정" 기능(ai-recommend)에서 인용 근거로 쓸 수 있게
 * 페이지 경계를 보존한 문자열로 합친다.
 *
 * types.ts의 allText()는 페이지를 "\n"만으로 이어붙여서 어느 텍스트가 몇 쪽에
 * 있었는지 정보가 사라진다 — 그걸 그대로 재사용하면 사용자가 AI의 sourceQuote를
 * 원문과 대조할 때 페이지를 못 찾는다. 그래서 여기서는 각 페이지 앞에
 * "--- N쪽 ---" 마커를 붙인 별도 문자열을 만든다(allText는 건드리지 않음 — Tier A
 * 파서가 그대로 계속 쓰고 있어서 동작을 바꾸면 안 됨).
 */
export function buildPaginatedRawText(pdf: PdfExtraction): string {
  return pdf.pages
    .map((p) => `\n\n--- ${p.pageNumber}쪽 ---\n\n${p.text}`)
    .join("");
}
