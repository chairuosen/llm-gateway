# 2026-12-22 备份密钥保存提示（fix）

原全局配置备份弹框没有说明从哪里找到恢复所需的密钥。frontend/src/components/common/ConfigBackup.tsx 和 frontend/messages 下的中英文文案在下载按钮上方突出说明当前部署目录中的 .env、ENCRYPTION_KEY 和丢失后无法解密的后果。发起下载后再次提醒分开保管。页面只显示变量名和示例路径，不读取密钥值。

frontend/src/lib/__tests__/privateBackup.test.tsx 模拟中英文下载流程，已纳入 scripts/test-private.sh。验证使用 npm test、npm run lint、npx tsc --noEmit 和 npm run build。

基于 f3c6c5a，仅改前端及测试，无数据库迁移，已有文件仍可恢复。未部署时用 git revert --no-edit 加本次提交号撤销，无需回退服务。
