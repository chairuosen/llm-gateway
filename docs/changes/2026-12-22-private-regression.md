# 2026-12-22 私有功能回归（fix）

同步前的计费和熔断单测绑定旧接口。新版按实际请求、账单及候选顺序验证行为，采用上游缓存口径和软熔断策略。起点为同步工作区 d1c173d。

## 复测方法

在 backend 运行 uv sync --frozen，在 frontend 运行 npm ci。之后从仓库根目录执行：

```bash
bash scripts/test-private.sh
```

- 后端 30 项。复用限额、删除、备份和升级测试。在 tests/integration/test_private_routes.py 中通过 ASGI、隔离 SQLite、模拟 HTTP 上游及 Redis 检查模型列表和白名单、额外 URL 参数、停用供应商定向测试、提示词、优先级、流式及非流式空响应、工具调用、预览隐私、缓存读写和最终账单。tests/unit/test_private_upgrade.py 覆盖健康样本阈值、降级后备选和窗口过期、推理内容等。
- 前端 8 项。src/lib/__tests__/privateModels.test.tsx 使用 jsdom 与 Testing Library 操作批量测试、选择停用供应商，检查复制载荷和拖拽排序算法。privatePreview.test.ts 检查对话、工具参数、推理及实时预览。未在真实浏览器拖动或连接付费上游。
- 全量检查另跑后端 pytest，前端 npm test、npm run lint、npx tsc --noEmit 和 npm run build。

## 修复范围

1. backend/app/api/admin/models.py、services/model_service.py 和 repositories 下的 model_repo.py 将排序改为同一事务只写优先级，避免触发缺少单价的旧映射校验。失效或跨模型的映射集合整体拒绝。
2. frontend/src/components/models/ModelTestDialog.tsx 只在测试对象、协议或对话框状态变化时清空单项结果，避免协议列表刷新时丢失结果。
3. 模型详情页复用 lib/modelActions.ts，复制时保留 capabilities。日志详情页和 StreamJsonViewer 复用 lib/conversationPreview.ts，配合后端 common/stream_usage.py 保留 OpenAI reasoning_content。
4. 更新 frontend/package.json 和锁文件中的测试依赖，AGENTS.md 记录专项命令。

## 迁移及回退

无表结构变更，无需数据迁移。未部署，无需回退生产服务或数据库。在同步工作区执行 git revert --no-edit 加本次提交号可撤销本次代码和测试。
