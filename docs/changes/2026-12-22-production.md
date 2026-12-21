# 2026-12-22 同步版上线（chore）

原 main 工作区停留在 5c1243c，保留原有本地改动和删除修复镜像。新版从独立工作区 llm-gateway-sync 的 3fa5f3e 构建，镜像 llm-gateway:upgrade-3fa5f3e。生产 Compose 项目 gateway-upgrade 使用独立的 PostgreSQL 和 Redis 卷。请在同步工作区执行 docker compose ps 等维护命令。不要从旧目录重新启动服务，除非回退。

docker-compose.yml 新增 LOG_DETAIL_RETENTION_DAYS 透传。本机未纳入版本控制的 .env 设置为 90，沿用原日志保留期限，允许局域网供应商，并指定新项目名、镜像名。原管理凭据和加密密钥保持一致。

## 备份及验证

备份目录为 ~/.local/share/llm-gateway/backups/20261222-015212-pre-3fa5f3e。先用 preflight.dump 演练，再停原应用，以 final.dump 恢复到新库。final.rdb 对应停写时的空 Redis。environment.env 和 upgrade.env 分别为原版和新版配置，仅限本机保管。在备份目录运行 sha256sum -c SHA256SUMS 验证。

切换前后核对六张表关键列摘要，13 个供应商、9 把密钥、6 个模型、27 条映射、129 条请求日志和 129 条详情一致，原总费用 3.9305 美元。19 组缓存价格核对通过。管理登录、全局备份、有效密钥列模型、无效密钥 401、局域网管理页及健康检查通过。一次 claude-4.6-sonnet 验证请求先遇到 packy1 的 404，自动切换 SSSAiCode-HK-1 后返回 200，新增两条同一追踪 ID 的记录，费用 0.0088 美元。未修改供应商配置。

## 回退

在 llm-gateway-sync 执行 bash scripts/rollback-sync.sh，停止新版，启动原镜像容器和原数据库连接。用 curl -fsS http://openclaw.lan:8000/health 验证。旧服务原容器已保留，镜像另有 llm-gateway:rollback-3fa5f3e 标签。新库和新写入保留在独立卷中，回退后旧服务看不到这些写入。切回前另存新库快照，避免后续覆盖。不要删除任一项目的数据卷。单独撤销本次 Compose 配置会让详情保留期恢复为 7 天，请勿在生产直接重建。
