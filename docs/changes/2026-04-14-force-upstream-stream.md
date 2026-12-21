# 非流式请求也强制走流式上游，支持实时输出预览

> 已于 2026-04-21 [回退](2026-04-21-revert-forced-stream.md)。以下为历史方案。

**日期**：2026-04-14
**类型**：feat
**影响范围**：`app/services/proxy_service.py`、新增 `app/common/stream_to_response.py`

## 背景

原本网关对下游客户端请求的流式/非流式方式原样转发给上游。非流式请求必须等待上游完整响应才能返回，
管理后台或开发者无法看到实时生成过程（Redis live:content 只在流式路径写入）。

## 方案

对于非流式（`stream=false`）的聊天/补全请求，在向上游发送时强制设置 `stream=true`，
同步收集所有 SSE chunks，期间实时写入 Redis `live:content:{trace_id}`（与原流式路径完全相同），
最后用 `StreamResponseCollector` 将 SSE 事件重建为等价的非流式 JSON body，再走原有的协议转换/计费/日志链路，
对下游完全透明。

**仅对以下路径生效（`is_stream_eligible`）：**
- `/v1/chat/completions`
- `/v1/messages`
- `/v1/completions`
- `/v1/responses`

图片生成、Embeddings 等路径保持原有行为不变。

## 改动点

### `app/common/stream_to_response.py`（新增）

- `is_stream_eligible(path)` — 判断 supplier path 是否支持强制流式
- `StreamResponseCollector` — 消费 SSE chunks，支持 OpenAI / Anthropic / Gemini 三种 supplier 协议：
  - 累积 text / tool_calls / thinking blocks
  - 保留所有 cache 相关字段（`cache_creation_input_tokens`、`cache_read_input_tokens`、`cached_tokens`）
  - `build_response()` 返回与原非流式响应格式完全相同的 dict

### `app/services/proxy_service.py`

- 引入 `StreamResponseCollector`、`is_stream_eligible`
- `forward_fn`（`process_request` 内部）：在非图片、非流式、路径可流式的情况下，走 `client.forward_stream` 替代 `client.forward`，收集并重建响应体
- 上游错误时仍原样透传错误 body，不影响错误处理逻辑

## 迁移

无数据库迁移。
