# 撤销非流式请求强制走流式上游的改动

- 日期 2026-04-21
- 类型 revert
- 影响范围 代理服务和响应转换

## 背景

强制流式上线后下游持续报 Cannot read properties of undefined (reading 'input_tokens')，错误处理调整未解决问题。

## 方案与改动点

69196db 将 proxy_service.py 恢复到 90fa58a 版本并移除 stream_to_response.py。非流式请求恢复原路径，同时撤销 4 月 15 日该文件内的超时和 SSE 改动。

## 验证与迁移

对照提交确认 config.py 的 180 秒配置保留，但已无执行逻辑。无数据库迁移。
