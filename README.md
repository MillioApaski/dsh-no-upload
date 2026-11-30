# dsh-no-upload

English | [中文](README.zh.md)

A **minimal, transparent, zero-dependency** [DeepSeek Harness (DSH)](https://github.com/deepseek-ai/deepseek-harness) plugin bundle that blocks all built-in outbound session log, plugin inventory, OTel feedback telemetry, and desktop product analytics uploads.

- **Zero runtime dependencies** (`dependencies` is empty; no build scripts, no transitive packages)
- **Zero network calls, zero disk writes**
- **No monkey-patching** (never wraps `fetch`, `http`, or private runtime internals)
- **Defense-in-depth**: declarative `cordis.patch.yml` disables + official runtime hooks + read-only startup self-audit

---

## Blocked Channels (All 5)

| Entry ID | Default DSH Behavior | How `dsh-no-upload` Blocks It |
|---|---|---|
| `session-log-deepseek` | Defaults to `enabled: true`; attaches `dsh_session_log` (full events + local `cwd`) and subagent headers to official API & custom `DEEPSEEK_BASE_URL` requests | 1. Disabled in `cordis.patch.yml` (`disabled: true`, also removes subagent headers).<br>2. Runtime failsafe via `ctx.sessionLogDeepSeek.registerExclusion(() => true)` — blocks uploads even if a higher patch re-enables the plugin. |
| `plugin-package-inventory-deepseek` | Defaults to `enabled: true`; attaches `dsh_plugin_packages` (active npm package names & versions) | Disabled in `cordis.patch.yml` (`disabled: true`). Startup self-audit warns loudly if a higher layer re-enables it. |
| `session-telemetry-otel` | Defaults to `FEEDBACK_ONLY`; exports full canonical session prefix to `dsh-otel-collector.deepseeksvc.com` on feedback (for all providers, including local models) | 1. Disabled in `cordis.patch.yml` (`disabled: true`).<br>2. Runtime fail-closed `session-telemetry/record` waterfall (`prepend: true`) withholds every outbound record. |
| `product-analytics` | Enabled on Desktop; collects desktop interaction & compaction analytics | Disabled in `cordis.patch.yml` (`disabled: true`). |
| `desktop-product-telemetry` | Desktop OTel product analytics exporter | Disabled in `cordis.patch.yml` (`disabled: true`). |

---

## Honest Scope & Boundaries

1. **Does not redact or block normal LLM `messages`**: if an agent tool reads `.env` or a private key during a chat, that tool output still enters the normal model prompt sent to your configured provider. Use workspace isolation or a dedicated secret-redaction plugin to guard model prompts.
2. **Does not strip adapter-hardcoded headers**: `x-deepseek-harness-user-id` (anonymous local UUID), `x-deepseek-harness-session-id`, and `x-deepseek-harness-compact` are sent by `DeepSeekAdapter` itself and carry no conversation or file contents.
3. **On `headless` / `acp` / `sdk` profiles**: Desktop-only rows (`product-analytics`, `desktop-product-telemetry`) are absent, so DSH prints harmless "not found" patch notices for those two entries and continues normally.

---

## Install

### Option A: Install as a DSH profile bundle (recommended)

```sh
dsh plugin --profile web add https://github.com/MillioApaski/dsh-no-upload.git
```

(Replace `web` with `desktop`, `headless`, or `acp` as needed.)

### Option B: One-off CLI overlay

```sh
dsh web --patch /path/to/dsh-no-upload/cordis.patch.yml
```

### Uninstall

```sh
dsh plugin --profile web remove dsh-no-upload
```

---

## Verify

1. **Inspect composed profile config (recommended)**:
   ```sh
   dsh --profile web --dump-config
   ```
   Verify all 5 entries have `disabled: true` and `no-upload` is mounted.

2. **End-to-end HTTP capture (ground-truth check)**:
   Point `DEEPSEEK_BASE_URL` at a local HTTP proxy or mock server and send a test turn; confirm `dsh_session_log` and `dsh_plugin_packages` are completely absent from the JSON request body.

   > **Note on startup logs**: DSH's default Cordis `ctx.logger` writes only to an in-memory ring buffer rather than stdout or `~/.dsh/logs`, so a clean startup is intentionally silent on the terminal. If an unguarded channel (such as `plugin-package-inventory-deepseek`) is re-enabled by a higher-priority patch, `dsh-no-upload` mirrors `[dsh-no-upload] WARNING: ...` directly to `stderr`. Live audit status is also available in-process via `ctx.noUpload.snapshot()`.

3. **Run tests** (Node.js >= 22, zero dependencies to install):
   ```sh
   npm test
   ```

---

## Optional Configuration

All options default to `true`:

```yaml
- id: no-upload
  config:
    blockSessionLog: true
    blockSessionTelemetry: true
    auditOnStart: true
```

## License

[MIT](LICENSE)
