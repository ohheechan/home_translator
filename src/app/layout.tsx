import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "청약번역기",
  description: "내 정보와 공고문을 입력하면 AI가 공급유형별 신청 가능성을 진단해주는 청약 진단 리포트를 만들어드려요.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="ko">
      <body>
        <div className="shell">{children}</div>
      </body>
    </html>
  );
}
