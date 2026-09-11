import fs from "node:fs";
import { parseShJangiJeonse2 } from "../parser/sh-jangi-jeonse2";
import { classifyShJangiJeonse2Parse } from "../parser/classify";
import type { PdfExtraction } from "../parser/types";

function run(label: string, jsonPath: string) {
  console.log(`\n=== ${label} (${jsonPath}) ===`);
  const pdf: PdfExtraction = JSON.parse(fs.readFileSync(jsonPath, "utf-8"));
  const { program, medianIncomeTable, warnings } = parseShJangiJeonse2(pdf);
  const { tier, reasons } = classifyShJangiJeonse2Parse(program, warnings);

  console.log(`id=${program.id} title="${program.title}" noticeDate=${program.noticeDate}`);
  console.log(`rankingModel=${JSON.stringify(program.rankingModel)} tieBreakers=${JSON.stringify(program.tieBreakers)}`);
  console.log(`\nTIER = ${tier}  reasons=${JSON.stringify(reasons)}`);

  console.log(`\neligibilityTracks (${program.eligibilityTracks.length}개):`);
  for (const t of program.eligibilityTracks) {
    const condStr = t.conditions
      .map((c) => (c.type === "custom" ? `custom("${c.description.slice(0, 40)}...")` : JSON.stringify(c)))
      .join(" | ");
    console.log(`  [${t.id}] ${t.label} income=${t.incomeThresholdIds?.join(",")} asset=${t.assetThresholdId}`);
    console.log(`      :: ${condStr}`);
  }

  console.log(`\nincomeThresholds (${program.incomeThresholds.length}개):`);
  for (const it of program.incomeThresholds) {
    console.log(`  [${it.id}] ${it.percentOfMedianIncome}% appliesWhen=${JSON.stringify(it.appliesWhen)}`);
  }

  console.log(`\nassetThresholds:`, JSON.stringify(program.assetThresholds, null, 2));

  console.log(`\nscoreRubrics 요약:`);
  for (const r of program.scoreRubrics) {
    console.log(`  [${r.id}] items=${r.items.length} penalties=${r.penalties?.length ?? 0}`);
    for (const item of r.items) {
      console.log(`    - ${item.criterion} (${item.metric.type}): ${item.tiers.map((t) => `${t.points}=${t.label}`).join(" / ")}`);
    }
    for (const p of r.penalties ?? []) {
      console.log(`    [penalty] ${p.criterion}: ${p.tiers.map((t) => `${t.points}=${t.label}`).join(" / ")}`);
    }
  }

  if (medianIncomeTable) {
    const byPercent = medianIncomeTable.byPercent;
    console.log(`\nmedianIncomeTable(${medianIncomeTable.id}): %구간 ${Object.keys(byPercent).length}개 —`, Object.keys(byPercent).sort((a, b) => +a - +b).join(","));
    for (const p of Object.keys(byPercent).sort((a, b) => +a - +b)) {
      console.log(`  ${p}%:`, byPercent[+p]);
    }
  } else {
    console.log(`\nmedianIncomeTable: undefined`);
  }

  console.log(`\nwarnings (${warnings.length}):`);
  for (const w of warnings) console.log(`  - ${w}`);
}

run(
  "제8차 미리내집",
  "/tmp/claude-0/-home-claude/0a1be0ea-3022-5a97-bc11-c54c66822cb0/scratchpad/sh-jangi2/miraenaejip-8cha.json",
);
