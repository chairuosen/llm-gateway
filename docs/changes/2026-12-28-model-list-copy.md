# 管理员原子复制模型

2026-12-28 · feat · 模型管理前后端，基线 81d58ad，独立树初始干净。

## 背景和先行实验

早期合成 Vitest 1/1 证实列表摘要丢失两条映射，补读详情可保留启停、优先级和权重。需求随后改为数据库原子复制，废弃前端拼装和分步写入，先前回归不计入最终结果。

正式开发前在独立网络命名空间用 SQLite 内存库和真实 ORM 验证。标准为第二条映射插入故障后父子均不存在，成功后剔除身份和时间逐列相同。触发器强制失败后查得 0/0，成功时模型 18 项和两条映射各 17 项一致，含同优先级、禁用、继承计费与 matching_rules。仅合成数据。

## 方案和涉及文件

- backend/app 的 domain/model.py、api/admin/models.py 在原管理员路由新增 POST /api/admin/models/copy。仅接受 source_model（model_mappings.requested_model 原始主键，允许斜线）和 new_name（去首尾空白），长度 1–100，禁空白、同名或额外字段。成功只返回 {"success":true}。失败走现有 HTTP 错误，缺失 404，重名 409，参数 422。
- services/model_service.py 复用别名目标校验。repositories/model_repo.py 与 repositories/sqlalchemy/model_repo.py 用同一会话一次联查源模型和全部直属映射，核对上游协议，只读取所需上游标识和协议。按旧 ID 顺序新建映射，保持同优先级下的相对顺序。复用原别名约束、商业计价同步和单次提交，异常回滚，唯一键兜底并发重名。别名只复制引用，不展开目标，异常挂有映射的别名拒绝复制。
- 保留 ORM 配置原值，包括 matching_rules、路由、能力、权重、启停、继承计费、当前缓存价格和管理员暂停截止时间 paused_until。排除新身份和时间戳，不读未映射的 legacy_cache_read_price / legacy_cache_write_price，不复制运行时健康样本。沿用 RedisRuntime 周期刷新（循环间隔 2 秒，非同步可见性保证）。
- frontend/src 的 app/models/page.tsx、detail/page.tsx、components/models/ModelList.tsx、CopyModelDialog.tsx 和 lib/api/models.ts 共用弹窗和单次请求，默认原名_copy，失败保留输入。列表不读详情，成功后按新名称筛选，清除其余筛选和排序，保留每页数量，第一页最新优先。详情留在原页。刷新列表及相关缓存。移除 lib/modelActions.ts 旧转换和 privateModels.test.tsx 旧断言，更新 messages/en.json、zh.json。
- 维持原列表模糊搜索，可能同时显示近似名称。网络中断时如提交结果未知，应先查询副本，重复提交同名不会覆盖。

## 验证

隔离网络仅回环，空环境、临时 HOME、普通用户。同锁复制依赖，缓存字体由隔离回环提供。

- backend Python 3.12.3 执行 python -m pytest -q --tb=short，1635 通过。原 test_rule_engine.py:148 有转义警告。新增 tests/integration/test_model_copy.py 11 项，含 ASGI 权限、斜线、参数、别名、缺失、冲突及绕过预检模拟竞争、原始列比较、禁用和暂停、继承计价、旧价隔离、三条映射顺序、第二条故障回滚、真实快照生成与模拟 Redis 写入。
- frontend Node 24.13.1 执行 npm test，9 文件 75 项通过，含 lib/__tests__/copyModelDialog.test.tsx 4 项。npm run lint、node_modules/.bin/tsc --noEmit、npm run build 均退出 0，导出 12 页。
- Chromium 145.0.7632.6 对静态导出全拦截合成 API，中文列表别名、英文详情均验证默认名、取消、409 后改名重试，每次确认一个 POST。双 Enter 只有一个成功请求，列表第 3 页带排序和筛选切至新名称第 1 页，只刷新一次，无详情 GET。详情仅初始 GET 一次，保存后未跳转。运行时切换中文无页面错误。预置中文 Cookie 首载出现 React #418，81d58ad 基线静态包也复现，未改全局语言初始化。
- 未实测 PostgreSQL 真并发、真实 Redis、商业模式下复制或生产链路。未操作真实客户端、真实 API 或付费服务。

## 迁移和回退

无迁移，未部署，无数据库或服务回退。仅在独立树撤销本次补丁。提交后执行 git -C ~/projects/llm-gateway-list-copy revert --no-edit <本次提交>。将来若发布需前后端配套回退并重新构建，回退代码不会删除已复制的数据。
