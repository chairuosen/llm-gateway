# 新增流式首 Token 超时和 Anthropic 错误事件修复，当日将超时调至 180 秒

- 日期 2026-04-15
- 类型 fix
- 影响范围 代理服务、流式错误和配置

## 背景

有请求等待约十分钟才失败，下游也出现读取 input_tokens 失败。

## 方案与改动点

52035a4 在 proxy_service.py 增加首内容等待超时和重试处理，调整 Anthropic SSE 错误格式。d7aa26c 将 config.py 中的默认值从 60 秒调到 180 秒。

## 验证与迁移

无迁移。69196db 后上述代理逻辑已回退，仅剩 STREAM_FIRST_TOKEN_TIMEOUT 配置，不能据此判断超时生效。
