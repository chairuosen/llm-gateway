# 2026-12-22 上游同步（chore）

从 5c1243c 在独立工作区合并 mylxsw/llm-gateway 的 afa0e69。上游重构了代理、计费、健康检查和日志，因此以新版生命周期为准。生产服务仍运行删除修复版。

- backend/app/services/proxy_service.py、stream_preview.py 和 api/admin/logs.py 保留空响应检测、记录详情开启时的短期 Redis 实时预览、思考和对话展示。沿用上游重试、软失败和流式收尾逻辑。没有恢复强制流式或旧首 Token 超时。Compose 最小健康样本数默认 2。
- backend/app/api、repositories 与 frontend/src 保留密钥周期限额和模型白名单、供应商额外查询参数、复制模型、排序、批量测试、自定义提示及测试停用供应商。沿用上游日志表解除供应商外键的方式，删除后保留历史标识。
- backend/app/db/session.py 与 private_upgrade.py 在首次启动转换旧 Anthropic 固定单价。旧 cached_output_price 对应读，写优先采用 cache_creation_price，否则用旧 cached_input_price。保留原值列。检测到已启用的旧模型级、非 Anthropic 或阶梯缓存配置会停止升级。旧账单不重算，跨版本统计输入 Token 时注意旧 Anthropic 裸输入与新总输入口径不同。

## 验证与上线

在临时 PostgreSQL 16 中恢复删除后的快照，两次启动核对 13 个供应商、9 把密钥、6 个模型、27 条映射、129 条日志及详情和 19 组缓存价格。后端运行 pytest，前端运行 npm test、npm run lint、npx tsc --noEmit 和 npm run build。

正式切换时先冻结写入，保留旧容器和卷，再做最新 pg_dump -Fc 并安全保留原 .env 和 ENCRYPTION_KEY。切勿用演练快照覆盖新数据。以下命令从同步工作区执行，要求独立项目 gateway-upgrade 尚无数据。使用原密钥，并为本机私网供应商显式启用内网访问。确保没有指向生产的外部 Redis 地址。

```bash
export GATEWAY_IMAGE=llm-gateway:upgrade ALLOW_PRIVATE_IP_PROVIDER=true
function upgrade_compose() { docker compose -p gateway-upgrade --env-file ../llm-gateway/.env "$@"; }
upgrade_compose build llm-gateway
upgrade_compose up -d --wait postgres redis
upgrade_compose exec -T postgres sh -c 'pg_restore --exit-on-error --no-owner --no-acl -U "$POSTGRES_USER" -d "$POSTGRES_DB"' < "$DUMP"
# 原应用停写后才启动新服务，验证登录、映射、流式调用及费用后再开放流量。
upgrade_compose up -d --no-build llm-gateway
```

DUMP 是停写后生成的快照路径，旧应用须已停止以释放 8000 端口。运行 `bash scripts/rollback-sync.sh` 停止新应用并重新启动原容器，直接使用未升级的原数据库。新库保留，但切回后看不到切换期间的新写入，需另行核对。独立分支未上线时直接继续使用原工作区即可。合并提交如需在该分支撤销，用 git revert -m 1 加合并提交号。
