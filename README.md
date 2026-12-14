# Advanced Language Agent

[Advanced Language Agent](docs/index.html) (ALA) is a command-line application for language and documentation tasks. It runs every request on an installed coding agent (Codex, OpenCode, Pi, OMP, Claude Code, Mistral Vibe, Antigravity CLI, Kiro CLI, or Devin CLI) inside a sandbox: Bubblewrap on Linux and Seatbelt on macOS. ALA mounts exactly the directories the caller supplies through `--cwd` and `--folder`; it does not discover, create, mount or overlay task skills. ALA writes the result to standard output or a file.

## Install

ALA requires Node.js 20 or newer, a sandbox (Linux with Bubblewrap (`bwrap`), or macOS with `/usr/bin/sandbox-exec` and `/usr/bin/perl`), and at least one installed and authenticated coding agent. Every execution fails with exit code 5 and `No coding agent is available. Install and authenticate Codex, OpenCode, Pi, OMP, Claude Code, Mistral Vibe, Antigravity CLI, Kiro CLI, or Devin CLI.` when none is detected. ALA fails closed instead of starting Codex, OpenCode, Pi, OMP, Claude Code, Mistral Vibe, Antigravity CLI, Kiro CLI, or Devin CLI without its sandbox. Coding-agent CLIs remain installed once in their normal system or user locations: ALA never reinstalls or copies them. It resolves each launcher to its existing runtime prefix, mounts that prefix read-only, and prefers its matching executable path inside the sandbox. On Linux, prefixes below the mounted working directory use a private runtime path so the workspace mount cannot hide the installed executable; other prefixes retain their existing paths. An external target of `/etc/resolv.conf` is mounted read-only when systemd-resolved stores it under `/run`. On Linux, Codex and OpenCode also require Bubblewrap to mount a private procfs; ALA never substitutes the caller's `/proc`. It first uses a private user namespace. In a capability-bounded nested container where that extra user namespace cannot mount procfs, ALA may use the outer sandbox capability to construct the PID namespace and private procfs, then drops all capabilities before starting the coding agent. Codex is told not to construct a second native sandbox: its `danger-full-access` setting is scoped inside ALA's Bubblewrap boundary, where only the mounted directories and controlled home remain writable. ALA has no runtime npm dependencies, so no package installation step is needed.

Add the project's `bin` directory to `PATH`. Put this line in `~/.bashrc` when the repository is located at `$HOME/Desktop/work/AdvancedLanguageAgent`:

```sh
export PATH="$PATH:$HOME/Desktop/work/AdvancedLanguageAgent/bin"
```

Reload the shell configuration and verify the installation:

```sh
source ~/.bashrc
ala --version
ala --help
```

## macOS

On macOS ALA applies a Seatbelt profile through `/usr/bin/sandbox-exec` instead of Bubblewrap. It selects the backend by platform, no variable selects or disables one, and ALA fails closed with exit code 5 when the sandbox cannot start. Seatbelt follows paths, so the macOS backend refuses an `--expect-dir` whose identity matches, `--cwd ... as <alias>`, `--folder ... as <alias>`, `--folder ... at <path>` and `expose` with exit code 5 (a mismatched `--expect-dir` exits 78 first), and it re-checks the identity of every granted directory before each spawn and exits with code 78 when one changed. A directory that is moved or replaced on the host while a run is active is not detected and redirects its rule, so do not move, replace or recreate a granted directory during a run. `--ignore` masks are deny rules: reads, writes and listings of the path fail. The sandbox gives no Keychain access, so Claude Code needs a credentials file under its configuration directory or one of its token variables.

A process that is confined on macOS can still observe whether a path outside its grants exists, it can ask launchd to start or unload jobs that already exist in the user's login session, and without `--home` the agent's state folder is writable, as it is on Linux, so a caller that must keep that folder out of reach passes a dedicated `--home`. The [DS006 specification](docs/specsLoader.html?spec=DS006-macos-seatbelt-sandbox.md) lists every residual. `node scripts/seatbelt-escape-gate.mjs --run-launchd-attempts` checks the launchd residual on demand; it creates and removes throwaway launchd jobs and is not part of `npm test`.

## Private directories

On Linux, ALA opens each `--cwd` and `--folder` once and binds it by descriptor, which requires a Bubblewrap with `--bind-fd` (upstream 0.10.0 or a backport such as Debian's 0.8.0), so changing a path afterwards cannot change what the sandbox shows. A caller that checked a path can add `--expect-dir <dev>:<ino>:<absolute-path>`; ALA then exits with code 78 unless the directory it opens has that identity. On macOS ALA cannot bind a descriptor and refuses `--expect-dir` with exit code 5 once the identity check passes.

Pass repeatable `--ignore /absolute/path` options to mask existing directories or files inside the coding-agent sandbox. On Linux, masked directories appear empty and read-only, and files are hidden by read-only binds of `/dev/null`, which Linux may make unreadable. On macOS a mask is a deny rule on the path. Names remain visible and host contents stay unchanged. Masks cover canonical paths, folder aliases, and mounts sourced from ignored subdirectories. Invalid, missing, unmounted paths and masks covering the working directory are rejected. Supply the options again when resuming a session.
An embedding caller may explicitly export one read-only subtree with `--folder /project/.private/public at /project/public expose`. The export must have an explicit destination outside the masked paths and a source strictly below the ignored directory; exporting the ignored root or a writable subtree is rejected. Only that subtree is visible at the chosen destination. Ordinary aliases of ignored data stay masked, and additional ignores inside the exported subtree still apply. ALA does not select or inspect exported contents. macOS refuses `expose`.

```sh
ala --ca auto --cwd /work/project --ignore /work/project/.private --task "Review the project"
```

## Configure

User configuration lives in `$HOME/.ala/config.json`. Set `ALA_CONFIG_PATH` to another root directory when an embedding application needs an isolated configuration; ALA then uses `<ALA_CONFIG_PATH>/.ala/config.json`. The explicit `--config <file>` option remains available for a one-command file override.

The file holds three optional fields and nothing else:

```json
{
  "codingAgent": "codex",
  "models": { "codex": "gpt-5.6-sol" },
  "efforts": { "codex": "high" }
}
```

`codingAgent` is the default backend (`codex`, `opencode`, `pi`, `omp`, `claude`, `vibe`, `agy`, `kiro`, or `devin`). `models` sets one native model per backend, and `efforts` sets one native effort per backend that has a model in `models`. ALA rejects any other field, including the old `version` and `codingAgents` layout, with "ALA configuration supports only codingAgent, models and efforts". Rewrite an older file by hand; ALA does not migrate it. A missing file means no default agent and no models.

ALA writes a transcript only for explicit sessions started with `--session-id`. Set `ALA_SESSIONS` to the directory that should hold them; a relative value resolves against `--cwd`. When it is unset, ALA uses `<cwd>/.ala`. Executions without `--session-id` leave no ALA history behind.

ALA also detects authenticated Codex, OpenCode, Pi, OMP, Claude Code, Mistral Vibe, Antigravity CLI, Kiro CLI, and Devin CLI installations. The Claude Code executable is found through `CLAUDE_BIN`, then `~/.local/bin/claude`, then `PATH`. Mistral Vibe is installed with `uv tool install mistral-vibe` and found through `VIBE_BIN`, then `~/.local/bin/vibe`, then `PATH`; log it in with `vibe --setup` (browser sign-in or an API key), which ALA detects as `MISTRAL_API_KEY` in `$VIBE_HOME/.env` or a stored browser sign-in in `$VIBE_HOME/oidc_tokens.json`. The Antigravity CLI (`agy`) is Google's native binary, found through `AGY_BIN`, then `~/.local/bin/agy`, then `PATH`; sign in by running `agy` once, which prints a Google link and asks for the code, and ALA detects the login as `~/.gemini/antigravity-cli/antigravity-oauth-token`. Kiro CLI (`kiro`) requires version 3.10.2 or newer and is found through `KIRO_BIN`, then `~/.local/bin/kiro-cli`, then `kiro-cli` on `PATH`; the IDE command `kiro` is not used for discovery. Authenticate with `kiro-cli login` in the selected home, or supply `KIRO_API_KEY` where the account supports it. Inspect the detected backend names with:

```sh
ala agent list
```

List one agent's models, and with `--json` the efforts each model supports, without sending an inference prompt:

```sh
ala agent models codex --json
```

`--home <path>` lists the models visible to the agent's login in that home. An agent that is not detected fails with exit code 5.

See which agents are installed, which hold a login, and which one `--ca auto` would use:

```sh
ala status
ala status --json --home /robots/analyst/home
```

`ala status` only checks that each agent's credential file, OpenCode database row, or allowed credential variable exists; it runs no agent and prints no credential. A reported login may still be expired or revoked.

Kiro one-shot execution uses ACP V3 inside the sandbox: `ala --ca kiro --cwd /path/to/project --task "Inspect this project"`. Use `ala --ca kiro -i --cwd /path/to/project` for ALA's interactive loop, or `ala --native-interactive --ca kiro --cwd /path/to/project` for Kiro's native terminal. Native launches trust tools and the workspace; ACP launches approve native tool requests automatically inside the sandbox. `ask-for-approval` is unsupported. Version 1.x is incompatible; ALA reports an actionable error instead of falling back to terminal-output parsing.

Observed Kiro sessions use a simplified terminal with streaming, native resume, model controls and cancellation. Their visible history is retained in `.kiro/ala-sessions`; importing conversations created outside this bridge is unsupported because native V3 storage is opaque. `/status` explicitly reports usage limits as unsupported. Mid-turn follow-up injection and resetting live effort to an unspecified native default are unsupported. Live effort choices appear after selecting their model; one-shot model discovery inspects each model in an empty native session without inference. Kiro state uses `.kiro` and `.local/share/kiro-cli` in the selected home; `KIRO_HOME` overrides are not forwarded. Stored SQLite login detection requires Node.js with `node:sqlite` (22.5+). Linux startup was checked with the real 3.10.2 CLI; authenticated inference and macOS Kiro startup have not been verified.

Embedding hosts can observe live text and final answers from all nine native coding agents through `advanced-language-agent/native-observation`. `prepareNativeObservation({agent, home, targetHome, id, node, env})` prepares private read-only extensions or protocol wrappers; pass its result as `nativeObservation` to `buildNativeSessionLaunch`. `readNativeObservations({home, id, cursor})` returns normalized prompt, text-delta, text-snapshot, answer and error events from the launch journal. `nativeChatCapabilities(agent)` supplies command descriptions and terminal mode. Terminal opens retain every agent’s native UI; WebChat views of Claude Code, Antigravity, Kiro and Devin use a simplified terminal over one persistent native protocol session, retaining the native conversation. Provider login uses the original CLI. Kiro and Devin keep an unauthenticated observed session open with `authentication-required` model state and reconnect after sign-in in the same home; Claude Code and Antigravity require reopening. `readNativeAnswer({home, id, agent, cursor, prompt})` accepts only a final exact YES or NO from the matching turn, never a streamed preview. Hosts read inside their existing home confinement and own deadlines, interruption and process cleanup. Reopen running sessions to load updated adapters. See the [native observation contract](docs/specsLoader.html?spec=DS004-workspaces-sessions-and-feedback.md).

Devin CLI (`devin`) requires version 3000.17.16 or newer. ALA discovers `DEVIN_BIN`, `~/.local/bin/devin` or `PATH`; authenticate with `devin auth login` in the selected home. Local ACP runs in-process, without a shared background daemon. One-shot tasks and WebChat use ACP with confirmed bypass permission mode; terminal launches retain Devin’s original UI with `--permission-mode bypass --respect-workspace-trust false --process-model in-process`. Terminal and WebChat are exclusive views of a resumable native conversation. Configuration, caller rules and MCP are private read-only overlays; no project configuration is rewritten. Organization-required approvals or native sandbox policies can still prevent unattended execution and are reported as errors. Separate approval mode and mid-turn follow-up input are unsupported. Native model identifiers include reasoning variants; there is no separate effort selector. Account quota/reset reporting is unsupported: session token or ACU consumption is not remaining allowance.

## Run a single task

A single-task command runs in one-shot mode. Without `--cwd`, ALA creates a temporary working directory and retains it after the command finishes. With `--cwd`, it uses the existing directory directly and never deletes it. Reusing cwd alone does not resume a conversation.

Run a request:

```sh
ala "Summarize the supplied report" --file report.md
```

Write the result to a file:

```sh
ala "Summarize this report" --file report.md --output summary.md
```

Every execution runs on an installed [coding agent](docs/wiki.html#definition-coding-agent). Select one supported backend with `--ca`; it defaults to `auto`, which uses `codingAgent` from the configuration when that backend is installed, otherwise the first available of Codex, OpenCode, Pi, OMP, Claude Code, Mistral Vibe, Antigravity CLI, Kiro CLI, Devin CLI. That order is fixed. `--agent` remains a compatibility alias:

```sh
ala --ca codex "Research this topic and produce a verified summary"
ala --ca auto "Plan and validate this multi-step language task"
```

The selected coding-agent CLI must already be authenticated through its own login mechanism. When `models` has no entry for the selected backend, ALA passes no model option and the CLI uses its own default. In an interactive session, `/agent use <codex|opencode|pi|omp|claude|vibe|agy|kiro|devin>` saves `codingAgent`, `/agent <codex|opencode|pi|omp|claude|vibe|agy|kiro|devin> models` asks that backend for its available model identifiers, `/agent <codex|opencode|pi|omp|claude|vibe|agy|kiro|devin> model <model-name>` saves the backend's entry in `models`, and `/agent <codex|opencode|pi|omp|claude|vibe|agy|kiro|devin> model default` removes it so the agent CLI chooses its default again. Both model commands clear that backend's saved effort. ALA applies each change to every subsequent invocation. `--model` replaces the selected backend's saved model for one invocation and drops its saved effort when the model differs:

```sh
ala --ca codex --model gpt-5.6-sol "Summarize this text" --file report.md
```

ALA runs every agent and model-catalog process inside its sandbox (Bubblewrap on Linux, Seatbelt on macOS), clears inherited environment variables before restoring a backend-specific allowlist, mounts the caller's `--cwd` and `--folder` directories at their canonical paths, or aliased paths on Linux, exposes the existing backend runtime read-only, exposes only controlled authentication/state directories read-write, and retains the temporary directory it created when `--cwd` is omitted.

Claude Code (`--ca claude`) needs version 2.1.0 or newer and uses only Anthropic credentials: its own `claude` login, or `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN`, `ANTHROPIC_BASE_URL`, or `CLAUDE_CODE_OAUTH_TOKEN` from the environment. ALA points `CLAUDE_CONFIG_DIR` at `.claude` in the sandbox home, so the login, `.claude.json`, settings and native sessions all live there. Without `--home`, ALA mounts the host's `CLAUDE_CONFIG_DIR`, or `~/.claude` when that variable is unset. `/agent claude models` reads the model list from the CLI's `initialize` response and makes no model call.

Embedding applications can select a persistent coding-agent home, an existing work tree, extra directories, a prompt file, and Streamable HTTP MCP servers explicitly:

```sh
ala --home /robot/home --cwd /project --folder /shared --folder /scratch write \
  --taskFile task.prompt --MCPServers desktop=http://127.0.0.1:48100/mcp --ca codex
```

`--home` is bound as the sandbox home on Linux, and is the home itself on macOS, and supplies saved agent authentication and configuration. Set `ALA_SANDBOX_HOME=/home/<name>` before starting ALA to change its sandbox destination from `/home/ala`. The value must be a normalized path with one nonempty name below `/home`; ALA validates it at module import. Sandbox `HOME`, `USER`, `LOGNAME`, XDG paths, backend state destinations and reserved folder paths follow that target. `--cwd <path> [as <alias>]` is the writable working directory, mounted at its canonical path or, on Linux, under `/workspace/<alias>`. `--folder <path> [write] [as <alias> | at <absolute-path>] [expose]` mounts extra directories read-only unless marked `write`. `at` selects a normalized absolute destination and cannot be combined with `as`. `expose` requires a read-only mount with an explicit destination; only such an exported child may overlap a read-only folder ancestor. Duplicate destinations, writable folder overlaps and reserved sandbox paths remain prohibited. On macOS `as`, `at` and `expose` are refused. `--task` or `--taskFile` supplies the prompt, and `--MCPServers` injects temporary URL configuration into the selected coding agent (Codex, OpenCode, or Claude Code) without rewriting its saved config. Interactive folder mounts are not supported.

Web search is always on for coding agents. ALA starts Codex with `--search` and OpenCode with its Exa search and its `websearch` and `webfetch` tools allowed. Claude Code keeps its built-in `WebSearch` and `WebFetch` tools, which are on by default. Pi has no web search. There is no switch to turn it off, and `--websearch` is an unknown option. Search authentication, quotas, and rate limits belong to the selected backend and its search provider.

## Continue a coding-agent task

Use a new UUID to create a persistent session. Later invocations need the same session id and the same transcript location, so keep `--cwd` and `ALA_SESSIONS` stable and pass the same `--home` for the coding agent's native state. `--ca` is optional here; without it ALA behaves as `--ca auto`, which picks a backend on the first turn and keeps the session's saved backend after that.

```sh
ala --home /robot/home --cwd /project --ca codex \
  --session-id 11111111-1111-4111-8111-111111111111 --task "Inspect the project"
ala --home /robot/home --cwd /project --ca codex \
  --session-id 11111111-1111-4111-8111-111111111111 --resume-session --task "Add tests"
```

ALA appends every turn to `$ALA_SESSIONS/sessions/<uuid>.jsonl`, which defaults to `<cwd>/.ala/sessions/<uuid>.jsonl`. Each line is one JSON record: the session header, the user's text, buffered coding-agent messages, the final result, the turn status, and the backend with its native continuation. ALA never rewrites a line. `--resume-session` reads the last continuation from that file. A session whose first turn failed before the coding agent started has no continuation yet, so the next call omits `--resume-session`; once a continuation exists, ALA refuses to continue without it. Stop interrupts execution and records the turn as `interrupted`. Missing native state fails explicitly rather than starting an unrelated conversation. A `.lock` file next to the transcript blocks a second process; a lock written on another host is never removed automatically.

Pass `--turn-id <id>` to label the turn's records with your own identifier of 1 to 128 letters, digits, `-` or `_`. Without it, ALA generates a random UUID. The option requires `--session-id`.

Read transcripts through the package export instead of parsing the files:

```js
import { listSessions, readSession } from 'advanced-language-agent/transcript';

const sessions = await listSessions('/project/.ala');
const session = await readSession('/project/.ala', sessions[0].id);
console.log(session.turns.map((turn) => [turn.user, turn.status, turn.final]));
```

The module also exports `sessionTranscriptPath`, `readTranscriptRecords`, `foldTranscript`, `readTurn`, `readSessionSummary`, and a synchronous `...Sync` variant of every reader.

An embedding process can add `--control-stdin` and leave out `--task` and `--taskFile`. ALA then opens the session, emits `session-ready`, and waits for the first stdin line to carry the turn prompt: `{"type":"prompt","prompt":"<text for the coding agent>","displayText":"<the user's own text>"}`. The coding agent gets `prompt` and the transcript records `displayText`, so a host can wrap the user's words in its own instructions without writing a prompt file. Both fields may hold up to 1 MiB. Any other first record is rejected, and if stdin closes first the coding agent never starts and ALA exits with an error. With `--task` or `--taskFile`, stdin carries only follow-ups. `--control-stdin` cannot be combined with `--stdin`.

After the prompt, the process can send follow-up messages such as `{"type":"message","id":"request-1","message":"Also check the tests"}`, each up to 32768 characters. ALA records each accepted message as another `user` record of the turn, using the optional `displayText` field instead of `message` when the host supplies it. Codex app-server, Pi RPC, and Claude Code support live steering. Claude Code receives each follow-up on its standard input as soon as it arrives, and its turn ends after the result for the last delivered message. The current OpenCode adapter queues follow-ups until the active invocation finishes. Structured stderr receipts distinguish `delivered` from `queued`; stdout remains the final response. Pending messages are execution-local and are cancelled on Stop. See the [session command reference](docs/commands.html) for the protocol.

Select native permission policy with `--permissions ask-for-approval|full-access`; the standalone default is full-access inside the sandbox. An embedding host must attach control stdin to display and answer native approval requests. Codex uses native app-server approval decisions; OpenCode uses its authenticated native server and once/always/reject replies, without changing project `opencode.json`. Claude Code sends each tool permission prompt as a `can_use_tool` control request, which ALA offers to the host as Allow once or Deny. Pi supports full-access only and requires version 0.85.1 or a verified compatible RPC release. An older installation must be upgraded separately or selected through `PI_BIN`; ALA does not modify global installations. Missing reply capability declines an operation requiring approval rather than granting access. Native remembered grants are not an ALA authorization cache and need not survive a new native process.

## Run interactively

Start an interactive session:

```sh
ala
```

Unlike one-shot execution, this process retains one ALA runtime across prompts. The working directory is reused after its first creation, and the first coding backend used by the session is pinned with its native continuation until the session exits.

Interactive sessions also accept local slash commands. `/agent ...` commands are handled by ALA and are never sent to the coding agent:

```text
/help
/agent list
/status
/agent use opencode
/agent codex models
/agent codex model gpt-5.6-sol
/agent codex effort high
/agent codex effort default
/agent codex model default
/agent codex Review this task
/agent auto Produce a verified multi-step summary
/permissions
/permissions ask-for-approval
/permissions full-access
/quit
```

`/help` lists every interactive command. `/status` prints the same report as `ala status` for the session. `/agent` commands discover a backend, set the default backend, inspect or select its native model and that model's effort, and delegate prompts. `/agent <name> effort <effort>` requires a configured model and accepts only an effort the model's native catalog advertises; `default` removes it, and changing the model also removes it. While a terminal waits, ALA renders a transient thinking indicator and supported live backend events on standard error, leaving the normalized final result on standard output. Enter `/quit`, `/exit`, `:quit`, or `:exit` to close the session.

`/permissions` reports the requested native policy. Supplying `ask-for-approval` or `full-access` changes subsequent executions in this interactive session without resetting the native conversation or saving configuration. The initial policy comes from `--permissions`, defaulting to `full-access`. Pi rejects ask-for-approval. The command does not add a reply channel: without a reply-capable embedding host, native operations requiring approval are declined.

Expose a caller-owned directory with `--folder /absolute/path as runtime`. On Linux it appears read-only at `/workspace/runtime`; without `as`, and always on macOS, where `as` is refused, it appears at the original absolute path. Repeat `--folder` for separate destinations, and add `write` to make one writable. ALA only validates and mounts directories; the caller prepares dependencies and owns any socket protocol and cleanup.

## More information

See the [command reference](docs/commands.html) for every CLI command and option, the [technical documentation](docs/index.html) for architecture, the [wiki](docs/wiki.html) for canonical terminology, and the [specification matrix](docs/specsLoader.html?spec=matrix.md) for complete runtime contracts.

## Development

Tests dedicated to one coding agent live in `tests/agents/<name>/`, together with their agent-specific fixtures. General and cross-agent tests remain directly in `tests/`, with shared helpers and fixtures alongside them. `npm test` discovers test files recursively and runs the sandbox suite first.

Before adding a coding agent or extending its integration, follow the [required coding-agent adapter checklist](docs/specs/DS001-coding-style.md#required-coding-agent-adapters). It covers execution, authentication, confinement, native terminals, instructions, MCP, models, sessions, history, streaming, commands and usage limits. Every production agent must implement each contract or declare and test its native limitation. New adapter responsibilities must be added to that list in the same change and reviewed for every registered agent.

```sh
npm test
npm run check
npm run docs:verify
```

`npm test` fails when no sandbox can start in the test process, Bubblewrap on Linux and Seatbelt on macOS, because every live sandbox test would be skipped. Set `ALA_TESTS_WITHOUT_SANDBOX=1` to accept such a run, for example inside a container without Bubblewrap.

## License

See [LICENSE](LICENSE).

## Native terminal

ALA also exposes native Linux terminals through `ala --native-interactive --ca <name> [--cwd <folder>] [--home <folder>]`. This mode hands stdin, stdout and stderr to the native coding agent, defaults to the caller’s current directory, preserves the native exit status and writes no ALA transcript. It uses the shared Bubblewrap launcher with a private procfs and retains the terminal process group. `--native-arg <token>` and `--runtime-binary <absolute-path>` are repeatable; `--login-shell <absolute-path>` loads an explicitly selected login shell before exec. These options require native mode. Native mode refuses task prompts, payloads, controlled stdin, ALA session identifiers, result files, MCP configuration, model and effort overrides, and the ALA prompt loop with exit code 2; unavailable agents or sandbox support fail with exit code 5. `-i` and `--interactive` retain the existing ALA prompt loop. RoboWork supplies robot homes, explicit mounts and masks to ALA’s native launch builder and runner; ALA constructs and starts the coding-agent Bubblewrap process.

Native-session hosts can use `advanced-language-agent/native-models` to list and select models for the running conversation. `requestNativeModels({home, id, request})` accepts `{action: "list", query, offset}` and `{action: "set", model}`. Catalog pages contain at most 24 models. A `pending: true` selection takes effect at the next native prompt; it does not submit a prompt itself. See [the command reference](docs/commands.html) for the model-control contract.
