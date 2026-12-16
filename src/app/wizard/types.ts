import type { ApplicantProfile } from "../../types/profile";
import type { AnalyzedNotice } from "../../parser/analyze-pdf";

export type Step = "home" | "profile" | "upload" | "report";

export const MAIN_FLOW_STEPS: Step[] = ["profile", "upload", "report"];

export interface WizardState {
  step: Step;
  loading: boolean;
  errorMessage: string | null;
  profile: ApplicantProfile;
  notice: AnalyzedNotice | null;
}

export const initialWizardState: WizardState = {
  step: "home",
  loading: false,
  errorMessage: null,
  profile: {},
  notice: null,
};
