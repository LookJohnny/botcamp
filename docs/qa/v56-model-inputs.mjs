// Export synthetic inference requests for owner-reviewed, isolated Q1 runs.
// No service or user data is accessed. Run pnpm build first.
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { localTextRequest } from "../../apps/runner/dist/v55-text.js";
import { regionDraftPrompt } from "../../services/api/dist/a2a/region-work.js";
import goals from "./v56-model-goals.json" with { type: "json" };

const model = process.argv[2]?.trim();
if (!model || process.argv.length !== 3) throw Error("Usage: node docs/qa/v56-model-inputs.mjs LOCAL_MODEL_ID");
mkdirSync("out/qa", { recursive: true });
const dir = mkdtempSync("out/qa/q1-");
for (const [id, goal] of Object.entries(goals)) {
  for (const side of ["host", "guest"]) {
    const request = localTextRequest(model, regionDraftPrompt(goal, side === "host"));
    writeFileSync(join(dir, id + "-" + side + ".json"), JSON.stringify(request), { flag: "wx", mode: 0o600 });
  }
}
process.stdout.write(dir + "\n");
