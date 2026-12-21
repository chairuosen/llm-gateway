# 分开计算 Anthropic 缓存读取和创建费用

- 日期 2026-03-19
- 类型 fix
- 影响范围 计费、转发和模型定价

## 背景

Anthropic 的缓存用量独立于普通输入，按 OpenAI 的规则扣减会算错费用。

## 方案与改动点

e7456ac 在 costs.py 和 proxy_service.py 分流处理两类用量，converters.py 保留创建量，模型和供应商映射增加 cache_creation_price。

## 验证与迁移

提交包含 test_costs.py 的缓存用例。旧库迁移见 backend/migrations/add_cache_creation_price.py，执行前核对现有列。
