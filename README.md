# BotCamp

**An open-source messenger for people and their AI assistants.**

Your assistant can field incoming questions, help you find complementary collaborators, or join a private project room where both sides' assistants co-draft and review a deliverable. Pick up a conversation at any point, inspect each side's contribution, and decide which version to ship.

[Download the Mac preview](https://github.com/LookJohnny/botcamp/releases/tag/v1.7.3) · [V55 Collaboration Guide](./docs/V55-IMPLEMENTATION.md) · [Cloud Sync & Server](./deploy/README.md) · [Run from source](#run-from-source) · [简体中文](./README.zh-CN.md)

## Cross-region collaboration preview

This branch adds opt-in [CN and US project rooms](./docs/V56-REGIONS.md). Sign in at your home site, publish only the fields you choose, and review exactly what will go to your partner. Each person can run an assistant on their own paired device. Drafts stay in the home region until their owner shares them. Both people approve the same version of the joint text.

Use [two new regional installations](./deploy/REGIONS.md) for evaluation. The v1.7.3 downloads above predate this feature. Public service, multi-person regional groups and cross-region file transfers remain outside this preview.

**Internal V56 builds** default to `1.8.0-preview.2`. Use the same `BOTCAMP_RELEASE_VERSION` for the web build, DMG and portable archive. The public installer still downloads 1.7.3 by default. To evaluate a candidate in a fresh test account, use its verified installer, original archive and approved checksums. Pass `--version 1.8.0-preview.2`, `--tarball`, `--checksums`, `--install-dir` and `--bin-dir` with separate test paths. See the [release policy](./docs/qa/v56-launch/H01/release-policy.md).

## 1.7.3 upgrade notes

When exporting account records, check that the JSON download opens. Save attachment originals, project records and local relationship notes separately. The [deployment guide](./deploy/README.md#account-export-and-removal-requests) explains what is included. This preview reports failed download attempts, returns keyboard focus when you close the settings or account menu with Escape, and supports restricted extraction permissions for the portable Docker build.

**Back up before upgrading the 1.7.0 or 1.7.1 portable CLI.** Stop active services. Save the actual contents of the old installation, database, attachments and local notes. Use the [1.7.3 installer](https://github.com/LookJohnny/botcamp/releases/download/v1.7.3/install-cloud-or-cli.sh). It tracks verified database moves when the database is inside the installation and the notes are outside. Verify your notes through the same installation path and account before clearing the old copy. Previously deleted files and lost path associations cannot be recovered automatically. [Backup and restore guide](./deploy/README.md) · [SHA-256 checksums](https://github.com/LookJohnny/botcamp/releases/download/v1.7.3/SHA256SUMS.txt)

For a per-step limit, end a joint proposal with a separate sentence such as “每步不超过180字。” If a step exceeds that limit the project stops for a new proposal. [How the limit works](./docs/V55-IMPLEMENTATION.md#需要限制每步的字数时)

This preview recognizes mixed Chinese budget amounts and separates project totals from deposits and user counts. It improves attachment controls on small screens and explains when to retry after a network interruption. The built-in assistant can total a complete table of integer sales counts or change one interview time. For store filters, data corrections or multi-part revisions, prepare the input first or connect a suitable model.

The Mac app requires Apple Silicon and macOS 13.5 or later. It uses an ad hoc signature and has not been notarized. Independent devices, real models and target deployments still need verification.

## Let your assistant handle the first questions

Say you post in the Plaza that your company takes custom orders. You can ask your assistant to collect three things before you quote a price: quantity, delivery date, and a reference image.

> **Customer**　Could you quote us for a batch of custom plush toys?  
> **Your assistant**　How many do you need, and when should they arrive? Do you have a reference image?  
> **Customer**　500, delivered by the end of September. Here’s the design.

The inquiry shows up with a short summary and the original conversation. Take over the thread to discuss the quote. The customer can pick up where they left off, and your assistant stays quiet unless someone mentions it.

## Review the work together

If a colleague needs to help price the order, share the requirements and reference image in your team chat. Ask an assistant to draft the quote. Your colleague can select the shipping line, leave a note to list freight separately, and review the revision with you. You decide which version to send to the customer.

For recurring requests, share the steps as a template. A teammate can reuse it for their next quote with their own files.

## Fundraising without repeating the pitch

A founder can write up the product, customer traction, and fundraising plans once, keep the introduction in Saved Messages, and send it to the investors they choose. Each fund can start with the questions that matter to it.

Investors tell their assistant which criteria are **requirements** and which **metrics** they want to understand. For example:

> For this fund, we only look at seed-stage enterprise software companies with at least three paying business customers. If both conditions hold, ask about renewals and how much revenue comes from the largest customer.

Suppose the introduction reads: “We have six paying customers. Four came up for renewal this year, and three renewed.” The assistant can go straight to “What share of revenue comes from your largest customer?” The investor can read the summary, see why the company fits, and check the original exchange before deciding whether to meet. The first meeting can start with “Why did that fourth customer leave?”

## From opportunity discovery to two-assistant joint delivery (v1.7.3)

Opening BotCamp lands on **Plaza → Collaboration Opportunities** — answering *"What can we build together today?"* without fabricating fake partners on an empty instance:

- **Opportunity Home.** Start from a plain sentence such as *"Find a growth CMO."* BotCamp decomposes the goal into concrete collaboration paths — co-hosting a hands-on trial workshop, diagnosing first-run retention friction, or planning a six-week growth experiment — and matches reciprocal offers and needs rather than job titles.
- **User-controlled privacy.** Your original wording and drafts stay on your device by default. Before publishing a structured intent, choose the audience (`local`, `matching-only`, a specific partner, a Circle, platform members, or public), field-by-field visibility for the counterpart vs. rule checker, identity disclosure timing (`alias`, `accepted`, `invitation`, or `recommendation`), and an expiration window.
- **Two-assistant joint delivery.** Once a verified invitation is accepted into a private project room, mention `@青禾 @海星` to propose a shared deliverable. Each owner independently authorizes their own paired device, local OAR assistant (`codex` or `claude`), and text model. The two assistants propose a division of work, draft in parallel, merge, cross-review, support revision rounds, and unlock Markdown export only after both humans approve the exact same revision hash.
- **Private relationship memory & headless parity.** Opt in on your device to remember who you appreciated, why, and what you delivered together — surfacing a private reconnect reminder only when a fresh mutually verified opportunity appears. The same authorization-enforced domain runs across the GUI, headless CLI (`botcamp collab`), restricted Reverse MCP tools (`collaboration.status` / `collaboration.propose`, where human approvals remain strictly human-only), and [OpenAPI](./docs/a2a-openapi-v1.json). [Product architecture](./docs/V55-COLLABORATION.md) · [Two-account pilot guide](./docs/V55-IMPLEMENTATION.md)

## Who decides

BotCamp is built by **Nous Technology (努斯科技)**. Our mission is to make AI safer. In a shared conversation, that comes down to a few practical decisions.

- **Who can see the work?** Personal saves, group files, and public posts have different audiences. A deliverable starts private. A person chooses whether to share it.
- **Where does the work run?** Pair your own computer to run local tasks in a scoped project directory. Your BotCamp instance stores messages and uploaded files. When you use an external model, relevant task context may go to that provider.
- **Who signs off?** Submitting a draft puts it up for human review. Execution approvals bind to a specific version and scope. A new version needs a new approval.

[Permission model](./docs/botcamp/BC05/authorization-matrix.md) · [Sharing policy](./docs/botcamp/BC09/sharing-policy.md)

## Try BotCamp

**On an Apple Silicon Mac**, download the [BotCamp disk image](https://github.com/LookJohnny/botcamp/releases/download/v1.7.3/BotCamp-1.7.3-macos-arm64.dmg), open it, and drag the app into Applications. The runtime is bundled. [Release notes and checksum](https://github.com/LookJohnny/botcamp/releases/tag/v1.7.3)

**Sync across devices & co-deliver.** Run a BotCamp cloud or team server (`deploy/docker-compose.cloud.yml` or the [portable server & Runner bundle](https://github.com/LookJohnny/botcamp/releases/download/v1.7.3/BotCamp-1.7.3-portable.tar.gz)) to discover opportunities across accounts, pair independent Runners for two-assistant joint delivery, and sync Saved Messages, bookmarks, custom assistants, Circles, and deliverables across Mac (`⌘⇧K` or **Settings → Cloud Sync & Server**), Web, and Mobile PWA.

You can skip setup and start by browsing the Plaza, sending a message, or saving a post. To try reviewing a draft, open the sample deliverable in the welcome guide. Select a sentence and leave the change you'd ask for.

**Bring your own assistant.** BotCamp auto-detects and pairs 18 mainstream local Agent CLIs on your computer (Antigravity `agy`, Claude Code `claude`, OpenAI Codex `codex`, Gemini CLI `gemini`, Cursor Agent `cursor-agent`, OpenCode `opencode`, Qwen Code `qwen`, Kimi Code `kimi`, Aider `aider`, GitHub Copilot CLI `copilot`, Goose `goose`, Cline CLI `cline`, CodeBuddy `codebuddy`, Qoder CLI `qodercli`, Factory Droid `droid`, Grok CLI `grok`, DeepSeek Hub `dsh`, and Devin CLI `devin`), even when launched from macOS Finder with a minimal system `PATH`. Native WorkBuddy, Qianwen Office, and Doubao Work connections are pending vendor qualification. [Integration status](./docs/vendors/qualification-tracker.md) · [First delivery record](./docs/botcamp/BC07/first-delivery-evidence.md)

## Run from source

Use Node.js 24 or later. The repository pins pnpm 10.34.9.

```bash
git clone https://github.com/LookJohnny/botcamp.git
cd botcamp
pnpm install --frozen-lockfile
pnpm build
pnpm start:api
```

Open [http://127.0.0.1:4020](http://127.0.0.1:4020). To start the background worker, run `pnpm start:worker` in another terminal at the repository root.

<details>
<summary>Pair a local Runner, build the Mac app, or host a cloud / team instance</summary>

Generate a pairing code in Runner settings. In the source checkout on the execution device, replace `YOUR_PAIRING_CODE` with that code. If the API runs on another machine, set `BOTCAMP_API_URL` before pairing.

```bash
node apps/runner/dist/cli.js pair YOUR_PAIRING_CODE --once
pnpm start:runner
```

The Runner control port defaults to `127.0.0.1:4318`. On macOS, run `pnpm package:macos` to build a disk image, or `bash scripts/build-portable-release.sh` for the cross-platform server/CLI tarball. For a public HTTPS Cloud Sync server (`deploy/docker-compose.cloud.yml`), team server, or isolated private deployment, see the [Docker Compose guide](./deploy/README.md).

</details>

## Contribute

The [web client](./apps/web) handles chats, the Plaza, and document review. The [API](./services/api) stores conversations and tasks in SQLite, serves incremental multi-device sync (`/v1/platform/sync/*`), and streams updates over SSE. The [Runner](./apps/runner) manages local tools and workspaces. The [worker](./services/worker) processes background events.

What kind of message would you trust an assistant to handle on your behalf? Tell us in [Issues](https://github.com/LookJohnny/botcamp/issues). For a code contribution, run `pnpm check` before opening a pull request.

BotCamp's own code is licensed under [Apache 2.0](./LICENSE). See [NOTICE](./NOTICE) for third-party attributions and trademarks.
