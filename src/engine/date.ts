/** eligibility.ts와 scoring.ts가 공유하는 날짜 계산 유틸. YYYY-MM-DD 문자열 기준. */

export function yearsBetween(fromISO: string, toISO: string): number {
  const from = new Date(fromISO);
  const to = new Date(toISO);
  let years = to.getUTCFullYear() - from.getUTCFullYear();
  const monthDay = (to.getUTCMonth() - from.getUTCMonth()) * 100 + (to.getUTCDate() - from.getUTCDate());
  if (monthDay < 0) years -= 1;
  return years;
}

export function ageInYears(birthISO: string, asOfISO: string): number {
  return yearsBetween(birthISO, asOfISO);
}

/**
 * mod02(청약홈 APT 파서)에서 추가: 특별공급 청약통장 가입기간 요건이 "6개월"/
 * "24개월"처럼 개월 단위로 나온다(SH는 항상 "년" 단위였음 — yearsBetween만으로는
 * 부족해 추가).
 */
export function monthsBetween(fromISO: string, toISO: string): number {
  const from = new Date(fromISO);
  const to = new Date(toISO);
  let months = (to.getUTCFullYear() - from.getUTCFullYear()) * 12 + (to.getUTCMonth() - from.getUTCMonth());
  if (to.getUTCDate() < from.getUTCDate()) months -= 1;
  return months;
}

export function addYears(iso: string, years: number): string {
  const d = new Date(iso);
  d.setUTCFullYear(d.getUTCFullYear() + years);
  return d.toISOString().slice(0, 10);
}
