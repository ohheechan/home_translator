"use client";

import { useState } from "react";
import type { Step, WizardState } from "../types";
import { analyzePdfBase64, fileToBase64 } from "../../../parser/analyze-pdf";

interface Props {
  state: WizardState;
  update: (p: Partial<WizardState>) => void;
  goTo: (s: Step) => void;
}

const MAX_FILE_BYTES = 15 * 1024 * 1024; // /api/extract의 요청 본문 한도(약 4.5MB, base64
// 인코딩 시 원본 대비 약 33% 커짐)를 넘는 파일은 서버에서 명확히 실패하지만, 그 전에
// 사용자에게 더 빨리 안내한다.

export default function Upload({ state, update, goTo }: Props) {
  const [file, setFile] = useState<File | null>(null);

  async function handleUpload() {
    if (!file) return;
    if (file.size > MAX_FILE_BYTES) {
      update({ errorMessage: "파일이 너무 큽니다(15MB 이하 PDF만 업로드할 수 있어요)." });
      return;
    }
    update({ loading: true, errorMessage: null });
    try {
      const pdfBase64 = await fileToBase64(file);
      const notice = await analyzePdfBase64(pdfBase64);
      update({ loading: false, notice });
      goTo("report");
    } catch (e) {
      update({ loading: false, errorMessage: e instanceof Error ? e.message : "알 수 없는 오류가 발생했습니다." });
    }
  }

  return (
    <div>
      <h1>보고 있는 공고문 업로드</h1>
      <p className="lead">
        청약홈 또는 사업주체 홈페이지에서 받은 입주자모집공고문 PDF 원본을 그대로
        올려주세요. 기관·지역에 상관없이 업로드할 수 있어요 — AI가 공고문 원문을 직접
        읽고 분석해요.
      </p>
      <div className="card">
        {state.errorMessage && <div className="error-box">{state.errorMessage}</div>}
        <label>공고문 PDF</label>
        <input type="file" accept="application/pdf" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
      </div>
      {state.loading ? (
        <div className="spinner-text">공고문을 읽고 있어요… (페이지가 많으면 시간이 조금 걸려요)</div>
      ) : (
        <button className="btn btn-primary" disabled={!file} onClick={handleUpload}>
          분석 시작
        </button>
      )}
    </div>
  );
}
