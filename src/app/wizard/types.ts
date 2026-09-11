import type { HousingProgram, MedianIncomeTable } from "../../types/program";
import type { GenericDocumentMetadata } from "../../parser/generic-metadata";
import type { DocumentTier } from "../../parser/classify";
import type { BaseProfile, ScoringDetail } from "../../types/profile";

export type Step =
  | "home"
  | "upload"
  | "tier-b"
  | "tier-c"
  | "area-select"
  | "profile1"
  | "profile2"
  | "profile3"
  | "score-detail"
  | "result"
  | "ai-recommend";

export interface ParsedDocument {
  tier: DocumentTier;
  program: HousingProgram | null;
  medianIncomeTable: MedianIncomeTable | null;
  parseWarnings: string[];
  tierReasons: string[];
  genericMetadata: GenericDocumentMetadata | null;
  /**
   * Tier B/C 문서의 페이지 마커 포함 전체 원문(raw-text.ts의 buildPaginatedRawText).
   * ai-recommend 기능이 Gemini에게 넘기고, 사용자가 인용문을 원문과 대조하는 데 쓴다.
   * Tier A는 이미 구조화된 program 데이터가 있어 필요 없으므로 항상 null.
   */
  rawText: string | null;
}

export interface WizardState {
  step: Step;
  loading: boolean;
  errorMessage: string | null;
  doc: ParsedDocument | null;
  desiredAreaM2: number | undefined;
  desiredSupplyMethod: string | undefined;
  base: Partial<BaseProfile>;
  detail: Partial<ScoringDetail>;
}

export const initialWizardState: WizardState = {
  step: "home",
  loading: false,
  errorMessage: null,
  doc: null,
  desiredAreaM2: undefined,
  desiredSupplyMethod: undefined,
  base: {},
  detail: {},
};
