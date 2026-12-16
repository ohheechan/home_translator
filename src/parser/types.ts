/**
 * PDF 추출 결과(api/extract.py가 반환하는 JSON)에 대응하는 타입. PDF 자체는 다루지
 * 않고(그건 api/extract.py의 pdfplumber가 함), 그 결과물만 구조화해서 받는다.
 */

export interface PdfPage {
  pageNumber: number; // 1-indexed
  text: string;
  /** pdfplumber.extract_tables() 결과. 셀이 비어있으면 null. */
  tables: (string | null)[][][];
}

export interface PdfExtraction {
  pageCount: number;
  pages: PdfPage[];
}

export function allText(pdf: PdfExtraction): string {
  return pdf.pages.map((p) => p.text).join("\n");
}
