import type * as Dataset from "../services/api/src/botrank/learning-dataset.js";
import { writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";

const { values } = parseArgs({ options: {
  db: { type: "string" }, scope: { type: "string" }, output: { type: "string" }, version: { type: "string" },
  "train-until": { type: "string" }, "validation-until": { type: "string" }, "test-until": { type: "string" },
  "window-days": { type: "string", default: "30" }, "allow-weak": { type: "boolean" }, help: { type: "boolean" },
} });
const usage = `node scripts/botrank-train.ts --db SNAPSHOT.sqlite --scope members --version v1
  --train-until YYYY-MM-DD --validation-until YYYY-MM-DD --test-until YYYY-MM-DD
  --output FRESH.json [--window-days 30] [--allow-weak]
Run pnpm build first. Dates are exclusive (UTC). The model is not activated automatically.`;
function cutoff(text?: string): number {
  if (!text || !/^\d{4}-\d{2}-\d{2}$/.test(text)) throw new TypeError(usage);
  const date = Date.parse(text);
  if (!Number.isFinite(date) || new Date(date).toISOString().slice(0, 10) !== text) throw new TypeError(usage);
  return date;
}

if (values.help) {
  console.log(usage);
} else {
  const days = Number(values["window-days"]);
  if (!values.db || !values.scope || !values.version || !values.output || !Number.isInteger(days) || days < 1 || days > 365) {
    throw new TypeError(usage);
  }
  const modulePath = fileURLToPath(new URL("../services/api/dist/botrank/learning-dataset.js", import.meta.url));
  const runtime = await import(modulePath) as typeof Dataset;
  const db = new DatabaseSync(values.db, { readOnly: true });
  try {
    const { model, report } = runtime.trainFromSnapshot(db, {
      scope: values.scope, version: values.version,
      trainEnd: cutoff(values["train-until"]), validationEnd: cutoff(values["validation-until"]),
      testEnd: cutoff(values["test-until"]), horizon: days * 86_400_000, allowWeak: values["allow-weak"] === true,
    });
    writeFileSync(values.output, JSON.stringify(model) + "\n", { flag: "wx", mode: 0o600 });
    console.log(JSON.stringify(report, null, 2));
  } finally {
    db.close();
  }
}
