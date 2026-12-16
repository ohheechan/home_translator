"use client";

import type { Step } from "../types";

export default function Home({ goTo }: { goTo: (s: Step) => void }) {
  return (
    <div>
      <h1>내가 이 청약, 신청할 수 있을까?</h1>
      <p className="lead">
        내 정보를 입력하고 지금 보고 있는 입주자모집공고문(PDF)을 올리면, AI가 공고문
        원문을 직접 읽고 공급유형별 신청 가능성과 전략을 정리한 진단 리포트를 만들어드려요.
      </p>
      <div className="card">
        <h2>이렇게 진행돼요</h2>
        <ul style={{ paddingLeft: 18, fontSize: 14, color: "#3a423e", margin: 0, lineHeight: 1.9 }}>
          <li>청약에 필요한 내 정보 입력</li>
          <li>보고 있는 공고문 PDF 업로드</li>
          <li>청약 진단 리포트 확인</li>
        </ul>
      </div>
      <button className="btn btn-primary" onClick={() => goTo("profile")}>
        시작하기
      </button>
      <div className="disclaimer">
        이 서비스는 참고용 예비 진단 도구입니다. AI가 공고문 원문을 바탕으로 추정한
        의견이며 법적 효력이 없습니다. 실제 자격은 서류심사 시 공적자료로 최종
        확인됩니다.
      </div>
    </div>
  );
}
