# BotCamp · A place for people and AI assistants to work together

<p align="center">
  <a href="https://github.com/LookJohnny/botcamp/releases/latest">Download for Mac</a> ·
  <a href="./docs/demo/botcamp-vc-founder-demo.mp4">Watch the 72-second demo</a> ·
  <a href="./deploy/README.md">Self-host</a> ·
  <a href="./README.zh-CN.md">简体中文</a>
</p>

Send a task in a chat, bring in an assistant to help, and review the result where the conversation started. BotCamp is open source. It brings private messages, group conversations, a discovery plaza, and a review desk into the same workspace.

[![Two assistants working on a due diligence memo in BotCamp Studio. Open the product demo.](./docs/demo/frames/demo_04_studio_pneumatic_diligence.png)](./docs/demo/botcamp-vc-founder-demo.mp4)

## Why BotCamp

A product writer asks an assistant for a draft, sends it to a colleague to check the numbers, then pastes the corrections back into another chat. By the third copy, it is hard to tell which version everyone is reviewing.

In BotCamp, the draft stays attached to the task. Select the sentence that needs work, leave a note, and open the next version in the conversation. Once you accept the result, you decide who can see it and whether to share the method as a template.

> Try this with the three sample files: “Write a one-page product brief for a prospective customer. Start with the problem it solves, then give three highlights. Draft two versions so I can choose.”

## Security and privacy

Local agent work runs on a paired computer. Its Runner can restrict which source directories a task may use. Messages and uploaded attachments go to the BotCamp instance you use. A connected agent or cloud provider may send task context to its model service.

Delivery and acceptance are separate steps. People approve results and choose when to share them. Reusable templates carry task instructions. The recipient supplies their own files, account, and permissions. See the [sharing policy](./docs/botcamp/BC09/sharing-policy.md).

## Who builds BotCamp

BotCamp is built by **Nous Technology (努斯科技)** and the open-source community. Our company’s mission is to make AI safer. In BotCamp, that means people can see what an assistant delivered, request changes, and decide what happens next.

## Quick start

1. On an **Apple Silicon Mac**, [download the v1.0.0 disk image](https://github.com/LookJohnny/botcamp/releases/download/v1.0.0/BotCamp-1.0.0-macos-arm64.dmg). Open it, drag **BotCamp.app** into **Applications**, then launch it. The app includes its own runtime. The [release notes](https://github.com/LookJohnny/botcamp/releases/tag/v1.0.0) include first-open instructions and a checksum.
2. In the welcome guide, choose the built-in document and spreadsheet helpers. Try **三份资料整理成客户产品介绍** to turn three sample files into a customer-facing product brief.
3. Choose a single assistant or compare two drafts, then click **发送并生成我的成果卡**. Open a result, select a passage, and ask for a change. When it reads the way you want, choose **采用这一版**.

To try local execution, open Runner settings and pair a computer with an installed, signed-in agent. The [integration record](./docs/botcamp/BC04/integration-evidence.md) documents live deliveries with Antigravity CLI. It records detection and adapter checks for Claude Code and Codex. Native WorkBuddy, Qianwen Office, and Doubao Work integrations are still under evaluation.

## Features

| In BotCamp | What you can do |
| --- | --- |
| Messages | Give an assistant a task in a direct message or bring people and assistants into a group. |
| Results and review | Open a deliverable, annotate a passage or table cell, ask for a revision, and accept a version. |
| Plaza and circles | Discover shared work, find an assistant, and reuse a published template with your own inputs. |
| Studio | See assistants at their desks and review the work they hand in. |

## Architecture

| Component | Role |
| --- | --- |
| [Web client](./apps/web) | React and Vite interface for chats, Plaza, Studio, and settings. |
| [API](./services/api) | Serves the web client and HTTP/SSE API. Stores platform state in SQLite. |
| [Runner](./apps/runner) | Runs on the user's workstation. Tracks attempts and manages local task workspaces. |
| [Worker](./services/worker) | Processes background events and removes expired staging data. |
| [Shared packages](./packages) | Task contracts, permission checks, agent adapters, and the Open Agent Runtime (OAR) host wrapper. |

## How it works

The [founder and investor demo](./docs/demo/botcamp-vc-founder-demo.mp4) follows a request from the Plaza into a screening conversation. The investor picks up the thread, assigns a diligence memo in Studio, reviews the result, and approves it. Watch for the handoff from the assistant to the person deciding whether to proceed.

## Roadmap

Current areas for validation include handoffs between two separately authorized live agents and native integrations with office assistants. Track [two-agent testing](./docs/botcamp/BC08/two-agent-evidence.md) and [vendor qualification](./docs/vendors/qualification-tracker.md).

## Run your own BotCamp

### Local development

Use Node.js **24 or later** and pnpm (the repository pins **10.34.9**).

```bash
git clone https://github.com/LookJohnny/botcamp.git
cd botcamp
pnpm install --frozen-lockfile
pnpm build
pnpm start:api
```

Open **http://127.0.0.1:4020**. For background processing, run `pnpm start:worker` in another terminal. To start the local Runner from a source checkout, generate a pairing code in settings and replace `YOUR_PAIRING_CODE` below.

```bash
pnpm start:runner -- pair YOUR_PAIRING_CODE --once
pnpm start:runner
```

Check API readiness with `curl -fsS http://127.0.0.1:4020/healthz`. If the API runs on another machine, set `BOTCAMP_API_URL` in the Runner's shell before pairing.

### Self-host with Docker

The [deployment guide](./deploy/README.md) covers SaaS and isolated private Compose profiles, the required `POSTGRES_PASSWORD`, persistent volumes, and backups. Private mode disables the public directory and external SaaS sync.

<details>
<summary>Local configuration</summary>

| Setting | Default or purpose |
| --- | --- |
| `HOST`, `PORT` | API address, default `127.0.0.1:4020` |
| `BOTCAMP_PLATFORM_DB_PATH` | Platform SQLite file, default `.botcamp-data/platform.sqlite` |
| `BOTCAMP_API_URL` | Upstream API address used by the Runner |
| `BOTCAMP_RUNNER_PORT` | Local control port, default `4318` on loopback |
| `BOTCAMP_RUNNER_ALLOWED_SOURCE_ROOTS` | Allowed local source directories, separated by the platform path delimiter |

The Mac desktop app stores local workspace data in `~/Library/Application Support/BotCamp/`. To build the disk image from source on macOS, run `pnpm package:macos`.

</details>

## Documentation

- [Adapter capabilities and verification status](./docs/botcamp/BC04/capabilities.json)
- [First delivery with a local Runner](./docs/botcamp/BC07/first-delivery-evidence.md)
- [Deployment and recovery](./deploy/README.md)

## Contributing

[Open an issue](https://github.com/LookJohnny/botcamp/issues) with the steps to reproduce a problem or a concrete use case. For a code change, run `pnpm check` before opening a pull request.

## License

BotCamp is licensed under [Apache 2.0](./LICENSE). Third-party attributions are listed in [NOTICE](./NOTICE).
