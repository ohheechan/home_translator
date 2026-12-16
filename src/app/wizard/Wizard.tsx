"use client";

import { useState } from "react";
import { initialWizardState, MAIN_FLOW_STEPS, type Step, type WizardState } from "./types";
import Home from "./screens/Home";
import ProfileForm from "./screens/ProfileForm";
import Upload from "./screens/Upload";
import Report from "./screens/Report";

export default function Wizard() {
  const [state, setState] = useState<WizardState>(initialWizardState);

  function update(patch: Partial<WizardState>) {
    setState((prev) => ({ ...prev, ...patch }));
  }

  function goTo(step: Step) {
    setState((prev) => ({ ...prev, step, errorMessage: null }));
  }

  function reset() {
    setState(initialWizardState);
  }

  return (
    <>
      <div className="topbar">청약진단</div>
      {MAIN_FLOW_STEPS.includes(state.step) && (
        <div className="progress">
          {MAIN_FLOW_STEPS.map((s) => (
            <div key={s} className={`seg ${MAIN_FLOW_STEPS.indexOf(s) <= MAIN_FLOW_STEPS.indexOf(state.step) ? "done" : ""}`} />
          ))}
        </div>
      )}
      <div className="screen">
        {state.step === "home" && <Home goTo={goTo} />}
        {state.step === "profile" && <ProfileForm state={state} update={update} goTo={goTo} />}
        {state.step === "upload" && <Upload state={state} update={update} goTo={goTo} />}
        {state.step === "report" && <Report state={state} onRestart={reset} />}
      </div>
    </>
  );
}
