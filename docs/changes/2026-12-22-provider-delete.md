# 删除 Provider 时保留历史请求日志

**日期** 2026-12-22
**类型** fix
**影响范围** 管理端 Provider 删除接口、请求日志

## 背景

删除没有模型映射的 Provider 时，历史请求仍通过 `request_logs_provider_id_fkey` 引用该记录。PostgreSQL 拒绝删除，接口返回 500。

## 方案与改动点

`backend/app/repositories/sqlalchemy/provider_repo.py` 在同一事务中锁定目标行、清空相关日志的可空 `provider_id` 并删除 Provider。保留名称快照、用量、费用和日志详情。已删除的 Provider 无法继续通过原 ID 筛选。仍有模型映射时，服务层照常返回 409。

## 验证与回退

`backend/tests/integration/test_provider_delete.py` 在开启外键的 SQLite 和隔离 PostgreSQL 16 中验证了引用保护、删除模型、删除 Provider 和其他日志不受影响。无需表结构迁移。回退代码不会恢复已删除的记录或已清空的关联 ID。
