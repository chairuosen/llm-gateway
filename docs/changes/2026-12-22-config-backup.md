# 2026-12-22 全局配置备份（feat）

分模块导出需要逐项恢复配置及关联。新增侧栏「全局配置备份」，保留原有分模块功能。

- backend/app/api/admin/backup.py 在 main.py 注册管理员 GET 和 POST /api/admin/backup。要求启用管理员认证和持久化 ENCRYPTION_KEY，禁用商业模式。下载禁止缓存。
- backend/app/services/config_backup.py 使用独立派生密钥和 Fernet 加密认证文件。仅包含供应商、API Key、模型和映射四张表的当前配置列。校验版本、列、关联和地址，限制 16 MiB。恢复到没有配置和日志的数据库，单事务插入，修正 PostgreSQL 自增序列。配置文件含敏感凭据，请与原密钥分开保管。
- frontend/src/components/common/ConfigBackup.tsx、Sidebar.tsx 和中英文翻译提供下载、恢复确认和数量汇总。详见中英文 README。历史消费不随配置恢复，周期已用额度归零。保留消费和日志需要迁移完整数据库。
- backend/tests/integration/test_config_backup.py 覆盖未认证、缺密钥、错误密钥、损坏文件、非空库拒绝、写入失败回滚及成功恢复。独立 PostgreSQL 16 数据库之间演练 13 个供应商、9 把密钥、6 个模型和 27 条映射，逐字段及自增序列检查通过。

无表结构变更，未部署。以 95153fb 为起点，撤销功能可 git revert 本次提交。撤销代码不会删除已恢复的配置，恢复演练应使用独立空库，需要回退时切回原库。
