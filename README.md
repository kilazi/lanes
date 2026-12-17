<p align="center"><img src="docs/img/ring.gif" width="560" alt="A gold ring with a glowing inscription: one page to rule them all"></p>

<h1 align="center">Lanes: one page to rule them all</h1>

<p align="center"><i>One page to rule them all, one page to find them,<br>one page to bring them all, and in the terminal bind them.</i></p>

Every **Claude Code**, **Codex** and **Gemini CLI** session on your machines, on one page. Watch them work, answer their questions, start new ones, from a browser or a desktop app. **AOE and agents welcome.**

[Website](https://kilazi.github.io/lanes/) · [Download](https://github.com/kilazi/lanes/releases/latest) · MIT

![Lanes](docs/screenshot.png)

- **Sees everything.** Sessions running in tmux (live screen), plus any session that wrote a transcript in the last hours, whatever terminal it ran in.
- **Active, New, Old.** Active is what is running or was touched in the last two hours; Old is the rest; New is where you start sessions and keep ideas.
- **Ideas inbox.** Add an idea by text, voice recording or file, then press **Start on it** or **Brainstorm it** to turn it into a session.
- **Operates everything.** Start a session (pick the agent, the folder, the first message), type into it, press its keys (Enter, Esc, 1/2/3, y/n, Ctrl+C) to answer approval prompts, interrupt it, end it.
- **Continues old sessions.** A session you only see in its transcript can be continued in the background with the agent's own resume flag.
- **Works on macOS, Linux and Windows.** With tmux you get the real interactive terminal app; without it (Windows) sessions run as background turns.
- **Many machines, one page.** Run `lanes connect` on your other machines and their sessions show up on the same page, operable from there.
- **No dependencies, no cloud, no API keys.** Node standard library only. It drives the CLIs you already have, logged in with your own subscriptions. Nothing leaves your machines.

## Install

**Desktop app:** download the installer for your OS from [Releases](https://github.com/kilazi/lanes/releases) (`.dmg` for macOS, `.exe` for Windows, `.AppImage` for Linux). The builds are not code-signed yet: on macOS right-click the app and choose Open the first time; on Windows choose "More info" then "Run anyway".

**Command line (Node 18+):**

```sh
npm i -g github:kilazi/lanes
lanes --open            # http://127.0.0.1:7777
```

Or from a clone: `git clone https://github.com/kilazi/lanes && cd lanes && node bin/lanes.js --open`.

You need at least one of the agent CLIs installed and logged in: `claude`, `codex` or `gemini`. tmux is optional (macOS/Linux).

## Use it from your phone or another computer

By default Lanes only listens on 127.0.0.1 and has no password. To reach it from elsewhere, set a password and bind to your network (or put it behind your VPN / reverse proxy with HTTPS):

```sh
LANES_PASSWORD='a long passphrase' lanes --host 0.0.0.0 --port 7777
```

Lanes refuses to listen on a non-local address without a password.

## Several machines

Pick one machine as the hub (the one you open in the browser). On every other machine:

```sh
lanes connect --hub http://hub-address:7777 --token <token> --name laptop
```

The exact command, with the token, is under **Connect a machine** on the page. Each machine sends its sessions every few seconds and runs the hub's commands (start, message, keys, stop) locally.

## How sessions are found

- **tmux:** every pane whose process tree runs `claude`, `codex` or `gemini`. The page shows the live screen, and messages are pasted into the input box and submitted; Lanes then checks that the text left the box and says "stuck" if it did not.
- **Transcripts:** `~/.claude*/projects/*/*.jsonl` (Claude Code), `~/.codex/sessions/**/rollout-*.jsonl` (Codex), `~/.gemini/tmp/*/chats/*.json` (Gemini CLI). A pane and a transcript with the same agent and folder are shown as one session.
- **Background sessions** started from Lanes run `claude -p`, `codex exec` or `gemini -p` once per message and continue with `--resume` / `exec resume`. The prompt goes in through stdin, never on the command line.

## Settings

`~/.lanes/config.json` (all optional):

```json
{
  "machine": "laptop",
  "lookbackHours": 12,
  "redact": true,
  "ideaSources": ["~/notes/ideas.json"],
  "agents": {
    "claude": { "bin": "claude", "interactiveArgs": [], "headlessArgs": ["--permission-mode", "acceptEdits"] },
    "codex":  { "bin": "codex",  "interactiveArgs": [], "headlessArgs": ["--skip-git-repo-check"] },
    "gemini": { "bin": "gemini", "interactiveArgs": [], "headlessArgs": [] }
  }
}
```

`ideaSources` lists extra JSON files (arrays of `{ "title", "text", "ts", "source" }`) shown in the ideas list next to the ones you add on the page. `redact` hides obvious secrets (API keys, bearer tokens, `password=...`) in text shown on the page. Background sessions follow each agent's own approval settings; add flags in `headlessArgs` if you want them to edit files without asking.

## Security notes

- Anyone who can open the page can run commands through your agents. Keep it on 127.0.0.1, or behind a password and HTTPS.
- State-changing requests need a custom header, so other websites cannot trigger them from your browser; with no password, requests with a non-local `Host` header are refused.
- The hub token for `lanes connect` lives in `~/.lanes/agent-token`. Delete the file and restart to rotate it.

## Development

```sh
npm test              # end-to-end tests with fake agent CLIs, no network
npm run leak-gate     # blocks secrets and private data before a push
npm i && npm run desktop   # run the desktop app from source
npm run dist          # build installers for this OS into dist/
```

Installers are built with electron-builder (`npm run dist` on each OS). Ready-made GitHub Actions workflows for CI and tagged releases are in `ci/`; copy them to `.github/workflows/` to turn them on. See [PORTING.md](PORTING.md) for how changes from a private fork get here.

## License

MIT
