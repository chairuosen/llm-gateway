# 模型详情页复制 + API Key 模型限制

**日期**：2026-04-13
**类型**：feat
**影响范围**：模型详情页、API Key 管理页、代理认证

## 背景

1. 管理员在配置新模型时，经常需要基于已有模型复制一份再修改，减少重复配置工作。
2. 需要 API Key 级别的模型访问控制，限制特定 Key 只能访问指定模型。

## 方案

### 模型复制
- 在模型详情页标题区域添加「复制模型」按钮
- 点击后自动创建新模型（名称后缀 `_copy`），并复制所有 provider 配置
- 创建完成后自动跳转到新模型详情页

### API Key 模型限制
- `api_keys` 表新增 `allowed_models` 列（JSON 数组，存储模型名称）
- `allowed_models = NULL` 表示无限制（可访问所有模型）
- `allowed_models = ["gpt-4", "claude-3-opus"]` 表示只能访问这些模型
- 代理请求时检查模型是否在允许列表中，不在则返回 401
- `/v1/models` 列表接口根据 Key 的限制过滤返回
- API Key 创建/编辑表单增加模型多选框

## 改动点

### 后端
- `app/db/models.py` — `ApiKey` ORM 新增 `allowed_models` 列
- `app/domain/api_key.py` — 所有 DTO 新增 `allowed_models` 字段
- `app/repositories/sqlalchemy/api_key_repo.py` — `_to_domain` 和 `create` 补全映射
- `app/services/api_key_service.py` — `_to_response` 补全映射
- `app/api/proxy/openai.py` — 新增 `_check_model_access` 检查函数，`/v1/models` 过滤模型
- `app/api/proxy/anthropic.py` — 新增模型访问检查

### 前端
- `types/api-key.ts` — 接口新增 `allowed_models` 字段
- `components/api-keys/ApiKeyForm.tsx` — 新增模型多选框
- `components/api-keys/ApiKeyList.tsx` — 新增模型限制列显示
- `app/models/detail/page.tsx` — 新增复制模型按钮

### i18n
- `messages/zh.json` / `messages/en.json` — 新增相关翻译

## 迁移

```bash
# SQLite
python3 backend/migrations/add_allowed_models_column.py migrate

# PostgreSQL
ALTER TABLE api_keys ADD COLUMN allowed_models JSONB;
```
