# dsh-no-upload

[English](README.md) | 中文

**极简、透明、零依赖**的 [DeepSeek Harness (DSH)](https://github.com/deepseek-ai/deepseek-harness) 隐私插件：一键封杀全部内置日志、插件清单、OTel 遥测与桌面端产品埋点上传。

- **零外部依赖**（`dependencies` 为空，无构建脚本、无第三方供应链风险）
- **零网络请求、零磁盘写入**
- **零侵入 / 无 monkey-patch**（不劫持 `fetch` / `http` / 框架私有字段）
- **双保险机制**：声明式 `cordis.patch.yml` 彻底禁用 + 官方运行时钩子兜底 + 启动只读自检

---

## 封杀的全部 5 条通道

| 通道（entry id） | 默认行为 | 本插件如何封杀 |
|---|---|---|
| `session-log-deepseek` | 默认 `enabled: true`，随官方 API（及自定义 `DEEPSEEK_BASE_URL` 网关）请求体附带全量 `dsh_session_log` 与 subagent 请求头 | ① `cordis.patch.yml` 直接 `disabled: true`（同时停掉 subagent 请求头）；<br>② 运行时调用官方 `ctx.sessionLogDeepSeek.registerExclusion(() => true)` 兜底，即使更高层配置误重开也无法发送或补传 |
| `plugin-package-inventory-deepseek` | 默认 `enabled: true`，随请求上报激活的插件包名与版本（`dsh_plugin_packages`） | `cordis.patch.yml` 直接 `disabled: true`；若被更高优先级 patch 重新启用，启动自检会打印明确告警 |
| `session-telemetry-otel` | 默认 `FEEDBACK_ONLY`，提交反馈时向 `dsh-otel-collector.deepseeksvc.com` 上传整段会话前缀（对本地/第三方模型同样生效） | ① `cordis.patch.yml` 直接 `disabled: true`；<br>② 运行时注册 `prepend: true` 的 `session-telemetry/record` fail-closed waterfall 拦截所有外发记录 |
| `product-analytics` | Desktop 端默认开启，采集交互与上下文压缩埋点 | `cordis.patch.yml` 直接 `disabled: true` |
| `desktop-product-telemetry` | Desktop 端产品埋点 OTel 导出器 | `cordis.patch.yml` 直接 `disabled: true` |

---

## 诚实的边界说明（本插件不会做什么）

1. **不会拦截发往你所选大模型的正常对话 `messages`**：如果 Agent 通过文件/Shell 工具读取了 `.env` 或私钥，该内容仍会作为正常工具结果发给你配置的模型 API。防凭据进模型上下文请使用沙箱隔离或专用的密钥脱敏插件。
2. **不会移除适配器硬编码的匿名标识头**：`x-deepseek-harness-user-id`（本地随机 UUID）、`x-deepseek-harness-session-id`、`x-deepseek-harness-compact` 写死在 `DeepSeekAdapter` 中，不包含对话或文件内容。
3. **在 `headless` / `acp` / `sdk` profile 下**：因这些 profile 本身未挂载桌面端埋点，DSH 启动时对 `product-analytics` / `desktop-product-telemetry` 打印「not found」提示属于正常跳过，不影响运行。

---

## 安装

### 方式 A：通过 `dsh plugin` 一键安装（推荐）

```sh
dsh plugin --profile web add https://github.com/MillioApaski/dsh-no-upload.git
```

（按需将 `web` 替换为 `desktop` / `headless` / `acp`。）

### 方式 B：命令行临时叠加（不改 profile）

```sh
dsh web --patch /path/to/dsh-no-upload/cordis.patch.yml
```

### 卸载

```sh
dsh plugin --profile web remove dsh-no-upload
```

卸载后所有被覆盖的内置通道自动恢复原状，不留残留配置。

---

## 验证是否生效

1. **查看解析后的配置（推荐）**：
   ```sh
   dsh --profile web --dump-config
   ```
   确认 5 条外传通道均为 `disabled: true`，且存在 `no-upload` 行。

2. **端到端抓包验证（最彻底）**：
   将 `DEEPSEEK_BASE_URL` 指向本地 HTTP 代理 / mock 服务发一次测试请求，确认请求体顶层不再包含 `dsh_session_log` 和 `dsh_plugin_packages`。

   > **关于启动日志**：DSH 默认的 Cordis `ctx.logger` 仅写入内存环形缓冲，不输出到终端或 `~/.dsh/logs`，因此正常生效时不会在终端刷屏。仅当检测到未受运行时守卫保护的通道（如 `plugin-package-inventory-deepseek`）被更高优先级 patch 意外重新启用时，本插件才会将 `[dsh-no-upload] WARNING: ...` 同步输出到 `stderr`。进程内也可通过 `ctx.noUpload.snapshot()` 读取实时审计状态。

3. **运行内置测试**（仅需 Node.js >= 22，无需安装任何依赖）：
   ```sh
   npm test
   ```

---

## 可选配置

在 profile 的 `cordis.patch.yml` 中按需调整（默认全为 `true`）：

```yaml
- id: no-upload
  config:
    blockSessionLog: true       # 运行时 registerExclusion 兜底拦截 dsh_session_log
    blockSessionTelemetry: true # 运行时 fail-closed waterfall 拦截 OTel 会话遥测
    auditOnStart: true          # 启动时只读审计并输出各通道状态
```

## 许可证

[MIT](LICENSE)
