import fs from "node:fs";
import { detectIntegratedPublicRentalNotice, parseIntegratedPublicRentalNotice } from "../parser/applyhome-public-rental";
import type { PdfExtraction } from "../parser/types";

function run(label: string, jsonPath: string) {
  console.log(`\n=== ${label} (${jsonPath}) ===`);
  const pdf: PdfExtraction = JSON.parse(fs.readFileSync(jsonPath, "utf-8"));
  console.log("detect:", detectIntegratedPublicRentalNotice(pdf));
  const { program, medianIncomeTable, warnings } = parseIntegratedPublicRentalNotice(pdf);

  console.log(`id=${program.id} title="${program.title}" noticeDate=${program.noticeDate} agency=${program.agency}`);
  console.log(`\neligibilityTracks (${program.eligibilityTracks.length}개):`);
  for (const t of program.eligibilityTracks) {
    console.log(`  [${t.id}] ${t.label} income=${t.incomeThresholdIds?.join(",") || "(none)"} asset=${t.assetThresholdId}`);
  }
  console.log(`\nincomeThresholds (${program.incomeThresholds.length}개):`);
  for (const it of program.incomeThresholds) {
    console.log(`  [${it.id}] ${it.percentOfMedianIncome}% appliesWhen=${JSON.stringify(it.appliesWhen)} adjustments=${JSON.stringify(it.adjustments)}`);
  }
  console.log(`\nassetThresholds:`, JSON.stringify(program.assetThresholds, null, 2));
  console.log(`\nscoreRubrics 요약:`);
  for (const r of program.scoreRubrics) {
    console.log(`  [${r.id}] items=${r.items.length} penalties=${r.penalties?.length ?? 0}`);
    for (const item of r.items) {
      console.log(`    - ${item.criterion} (${item.metric.type}): ${item.tiers.map((t) => `${t.points}=${t.label ?? t.matchesAnyOf}`).join(" / ")}`);
    }
    for (const p of r.penalties ?? []) {
      console.log(`    [penalty] ${p.criterion}: ${p.tiers.map((t) => `${t.points}=${t.label}`).join(" / ")}`);
    }
  }

  if (medianIncomeTable) {
    const byPercent = medianIncomeTable.byPercent;
    console.log(`\nmedianIncomeTable: %구간 ${Object.keys(byPercent).length}개 —`, Object.keys(byPercent).sort((a, b) => +a - +b).join(","));
    console.log(`  100% 행:`, byPercent[100]);
    console.log(`  200% 행:`, byPercent[200]);
  } else {
    console.log("\nmedianIncomeTable: undefined");
  }

  console.log(`\nwarnings (${warnings.length}):`);
  for (const w of warnings) console.log(`  - ${w}`);
}

run("강원횡성 통합공공임대", process.argv[2]);
