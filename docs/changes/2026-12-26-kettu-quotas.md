# 2026-12-26 个人 API Key 消费限额与 Kettu 用量（feat）

## 背景与范围

从 `8f1def0bb782149d6b3f0f3dcc21432b7ae30d58` 建立独立开发分支 `feat/kettu-quotas`。原有三个可空限额、白名单及已完成请求账单继续使用。本次增加只读用量协议，修正金额输入、显示精度和空值提示。仅开发测试，未部署。

## 行为与涉及文件

- `frontend/src/components/api-keys/ApiKeyForm.tsx`、`ApiKeyList.tsx` 和 `frontend/messages/{zh,en}.json` 支持独立编辑、清空和查看各项用量及限额。新建和旧 Key 未配时无限制，留空提交 null，省略字段不覆盖原值。0 表示立即达限，界面保留最多六位小数。
- `backend/app/domain/api_key.py` 校验非负有限金额，按既有 NUMERIC(10,6) 限制至 9999.999999。拒绝布尔值、非法文本及超精度金额。`main.py` 的 Key 编辑校验错误返回 422，避免回显非有限值导致序列化失败。
- `backend/app/common/time.py`、`repositories/log_repo.py`、`repositories/sqlalchemy/log_repo.py` 和 `services/log_service.py` 复用同一组 UTC 窗口。按当前 Key 的 request_time 聚合已完成日志的 total_cost，排除下一日及以后记录。每天、周一、每月 1 日 UTC 00:00 重置，香港时间 08:00。周可跨月、跨年。$ 沿用网关内部计价，不代表实际余额，不换汇、不重算。
- `backend/app/api/deps.py` 延续任一已设周期达到上限即拒绝后续付费请求的规则，401 错误码保留 spending_limit_exceeded，小额在错误中保留必要精度。既有机制按已完成账单拦截，并发在途请求可能超额。
- `backend/app/api/kettu.py`、`services/api_key_service.py`、`db/session.py` 和 `main.py` 注册 `GET /v1/kettu/quotas`。客户端只传 Bearer 或 x-api-key 其中一项，拒绝重复或冲突。使用数据库身份及现有有效性校验，忽略请求中的目标 ID，无需管理权限，达限仍能查询。跳过最后使用时间和消费写入，不经模型代理。查询和错误响应使用 private, no-store，调试 SQL 隐藏绑定参数。
- 返回数字 version 1、刷新间隔 300 秒和 cards。仅已配窗口进入固定 id 为 gateway 的单卡，使用中文标签、Unix 毫秒时间及 amount。进度限制在 0–100，零额度按 100% 显示，超额时保留实际金额。无余额字段。全无限返回空数组。
- `scripts/test-private.sh` 纳入 `backend/tests/integration/test_kettu_quotas.py` 和 `frontend/src/lib/__tests__/privateQuotas.test.tsx`。

## 验证

独立网络命名空间仅回环，普通用户、空环境、临时 HOME、内存 SQLite、合成 Key 和模拟上游。后端 Python 3.12，`uv sync --offline --frozen`，前端使用相同锁文件对应的独立依赖副本。执行以下检查。

- 根目录 `bash scripts/test-private.sh` 通过，后端 68 项、前端 20 项。
- backend 中 `.venv/bin/python -m pytest -q --tb=short tests/integration/test_kettu_quotas.py tests/integration/test_api_key_spending_limits.py` 45 项通过。全量 `.venv/bin/python -m pytest -q --tb=short` 1624 项通过。
- frontend 中 `npm test` 56 项通过，`npx tsc --noEmit`、`npm run lint`、`npm run build` 通过。构建时通过 NEXT_FONT_GOOGLE_MOCKED_RESPONSES 和隔离回环服务提供本机已缓存的 Geist 字体，生成 12 页。无界面 Chromium 对静态导出页和模拟管理 API 验证中文列表、编辑回显、非法输入、清空、零值、白名单保留和保存后刷新。
- 本机 Kettu 0.1.108 的标准协议解析函数在独立 JS 上下文接收上述 ASGI 接口生成的 6 组响应，两种头分别覆盖全无限、零限额、三个周期。空卡和各周期金额、进度、重置时间通过。未改真实客户端，未验证真实侧栏布局、换 Key 的缓存或定时刷新。仅在日后获准启用时，在设置中编辑模型服务商，将套餐额度查询设为标准协议，核实同源 URL 只有一段 /v1/kettu/quotas，再检查左侧用量。
- 当前个人 Key 没有过期时间字段，已测停用、过期管理令牌不被当作 API Key、模拟商业授权失效。未连接 PostgreSQL、真实 Redis 或商业系统。默认数据库模式验证了付费拦截。可选 PROXY_REDIS_RUNTIME 的 POST 禁止 SQL，与既有付费限额 SQL 聚合存在冲突，本次未改变该可选模式的运行策略。

## 迁移与回退

无新增字段或数据库迁移，未改生产服务和客户端。仅在独立开发树中按从新到旧执行 `git revert --no-edit <本任务提交号>`。无部署或数据库回退。
