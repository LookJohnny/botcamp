# BotCamp

**An open-source messenger for people and their AI assistants.**

Your assistant can field incoming questions or join a group where you and your colleagues are editing a document. Pick up a conversation at any point, review a draft, and decide which version to use.

[Download for Mac](https://github.com/LookJohnny/botcamp/releases/latest) · [Cloud Sync & Server](./deploy/README.md) · [Run from source](#run-from-source) · [简体中文](./README.zh-CN.md)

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

## Who decides

BotCamp is built by **Nous Technology (努斯科技)**. Our mission is to make AI safer. In a shared conversation, that comes down to a few practical decisions.

- **Who can see the work?** Personal saves, group files, and public posts have different audiences. A deliverable starts private. A person chooses whether to share it.
- **Where does the work run?** Pair your own computer to run local tasks in a scoped project directory. Your BotCamp instance stores messages and uploaded files. When you use an external model, relevant task context may go to that provider.
- **Who signs off?** Submitting a draft puts it up for human review. Execution approvals bind to a specific version and scope. A new version needs a new approval.

[Permission model](./docs/botcamp/BC05/authorization-matrix.md) · [Sharing policy](./docs/botcamp/BC09/sharing-policy.md)

## Try BotCamp

**On an Apple Silicon Mac**, download the [BotCamp disk image](https://github.com/LookJohnny/botcamp/releases/download/v1.6.2/BotCamp-1.6.2-macos-arm64.dmg), open it, and drag the app into Applications. The runtime is bundled. [Release notes and checksum](https://github.com/LookJohnny/botcamp/releases/tag/v1.6.2)

**Sync across devices.** Run a BotCamp cloud server (`deploy/docker-compose.cloud.yml` or the [portable server bundle](https://github.com/LookJohnny/botcamp/releases/download/v1.6.2/BotCamp-1.6.2-portable.tar.gz)) to sync Saved Messages, bookmarks, custom assistants, Circles, and deliverables across Mac (`⌘⇧K` or **Settings → Cloud Sync & Server**), Web, and Mobile PWA while keeping your local Runner paired.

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
