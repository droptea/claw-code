# 3.0 网页适配

参考源码提交、模块来源、行为差异和验证依据见 `replica-status.json`。线上入口：
`https://agent.droptea.cn/v3/`；可展开说明：`https://agent.droptea.cn/evals/#implementation/v3`。

网页外壳使用 React + Node，执行核心仍是 Rust 的 `LiveCli`、`ConversationRuntime` 和原生工具/权限/MCP/插件。`web_protocol.rs` 只提供 JSONL 输入、审批、停止和事件输出。同一会话连续轮次保留原生进程，释放后按原生 JSONL 恢复；空闲 5 分钟、超过两个空闲进程或配置变更时释放，内存状态不跨进程保存。MCP 评测桥沿用此快照的 Content-Length stdio 帧格式。

先 `npm ci && npm run build`，用 Rust 工具链运行 `bash agent/build-native.sh`。构建脚本遵守 Cargo.lock，不安装 crates.io 的同名占位包。然后设置 `AGENT_AUTH_DATA`（现有 KEMI 登录数据目录）、`AGENT_WEB_PATH=/v3/`、`PORT=18883`，运行 `npm start`。第一次需要通过服务器设置安全配置模型，真实模型密钥由 Node 网关保管，原生子进程只取得临时令牌。

`npm test` 验证模型会话、进程复用、重启恢复、实际 Bash 写文件和原生 MCP 环境工具。权限烟测：`TEST_NATIVE_MODE=ask node tests-web/native-tools.mjs`。完整原项目 Rust 检查仍遵循原 AGENTS.md；烟测通过不代表全原项目、所有上游占位功能或所有外部设备完成验收。

1.0 和 2.0 的数据及运行服务独立保留。实际部署示例在 `deploy-web/`。原生 UI 没有被宣称为 Anthropic 官方产品。
