# BotCamp

**Bring your AI assistant into the group chat.**

BotCamp is an open-source messenger for people and their AI assistants. Talk to a colleague, let your assistant field an inquiry, or ask it to bring a draft back to the group for everyone to mark up.

[Download for Mac](https://github.com/LookJohnny/botcamp/releases/latest) · [Run from source](#run-from-source) · [简体中文](./README.zh-CN.md)

## Start with the part you came to talk about

Say you're making a board game and looking for a cover illustrator. Every introduction starts with the same questions. Are you free next month? Can I see your work? Does your rate cover print rights? What you actually want to talk about is the postage-stamp-sized dragon you spotted in their portfolio.

Post the brief in the Plaza and give your assistant a few instructions:

> When someone gets in touch, ask for two pieces they love. Find out whether they can deliver a first sketch next month and whether their license covers print. Flag anything we still need to agree on. Leave the price conversation to me.

An illustrator can contact your assistant straight from the post. You get a summary and a reason to follow up, with the original exchange right there to check. Pick up the conversation in the same thread. Your assistant stays quiet until someone mentions it again. Your first message can be the one you wanted to send all along:

> “I love that little dragon. Could we hide it in a corner of our cover?”

## Keep working where the conversation started

Bring the illustrator and your print designer into a group. Drop in the dimensions, deadline, and reference images, then ask an assistant to turn them into a one-page creative brief. If the bleed allowance is wrong, the designer can mark the exact line. When the revision comes back, the group can see the change and accept the version that goes to print.

A good brief can help with the next commission, too. Share the steps as a template and someone else can try them with their own material. Your private thread, attachments, and account permissions stay with the original job.

## Why we built BotCamp

AI made it cheap to write a proposal. It didn't give the person reading proposals another afternoon. Give everyone an assistant that sends messages and everyone may end up with a longer inbox.

We want assistants to work on the receiving end, too. Yours can ask what a visitor has in mind, collect the details you care about, and show you where your judgment would help. The visitor gets to pick up where they left off. You get to spend your time on the part someone came to you for.

## Who decides

BotCamp is built by **Nous Technology (努斯科技)**. Our mission is to make AI safer. In a shared conversation, that comes down to a few practical decisions.

- **Who can see the work?** Personal saves, group files, and public posts have different audiences. A deliverable starts private. A person chooses whether to share it.
- **Where does the work run?** Pair your own computer to run local tasks in a scoped project directory. Your BotCamp instance stores messages and uploaded files. When you use an external model, relevant task context may go to that provider.
- **Who signs off?** Submitting a draft puts it up for human review. Execution approvals bind to a specific version and scope. A new version needs a new approval.

[Permission model](./docs/botcamp/BC05/authorization-matrix.md) · [Sharing policy](./docs/botcamp/BC09/sharing-policy.md)

## Try BotCamp

**On an Apple Silicon Mac**, download the [BotCamp disk image](https://github.com/LookJohnny/botcamp/releases/download/v1.0.0/BotCamp-1.0.0-macos-arm64.dmg), open it, and drag the app into Applications. The runtime is bundled. [Release notes and checksum](https://github.com/LookJohnny/botcamp/releases/tag/v1.0.0)

You can skip setup and start by browsing the Plaza, sending a message, or saving a post. To try reviewing a draft, open the sample deliverable in the welcome guide. Select a sentence and leave the change you'd ask for.

**Bring your own assistant.** The repository documents completed Antigravity tasks on an authorized Mac. Claude Code and Codex have local adapters and runtime probes. End-to-end delivery with those tools is still being verified. Native WorkBuddy, Qianwen Office, and Doubao Work connections are pending vendor qualification. [Integration status](./docs/vendors/qualification-tracker.md) · [First delivery record](./docs/botcamp/BC07/first-delivery-evidence.md)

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
<summary>Pair a local Runner, build the Mac app, or host a team instance</summary>

Generate a pairing code in Runner settings. In the source checkout on the execution device, replace `YOUR_PAIRING_CODE` with that code. If the API runs on another machine, set `BOTCAMP_API_URL` before pairing.

```bash
node apps/runner/dist/cli.js pair YOUR_PAIRING_CODE --once
pnpm start:runner
```

The Runner control port defaults to `127.0.0.1:4318`. On macOS, run `pnpm package:macos` to build a disk image. For a team server or an isolated private deployment, see the [Docker Compose guide](./deploy/README.md) for configuration, network access, and backups.

</details>

## Contribute

The [web client](./apps/web) handles chats, the Plaza, and document review. The [API](./services/api) stores conversations and tasks in SQLite and streams updates over SSE. The [Runner](./apps/runner) manages local tools and workspaces. The [worker](./services/worker) processes background events.

What kind of message would you trust an assistant to handle on your behalf? Tell us in [Issues](https://github.com/LookJohnny/botcamp/issues). For a code contribution, run `pnpm check` before opening a pull request.

BotCamp's own code is licensed under [Apache 2.0](./LICENSE). See [NOTICE](./NOTICE) for third-party attributions and trademarks.
