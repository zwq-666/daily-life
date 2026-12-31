// 配置示例：复制为 config.js 后填入你自己的 Supabase 项目信息。
// anon / publishable key 可公开（靠 RLS 保护数据）；
// service_role key 绝不能出现在前端或仓库里。
window.APP_CONFIG = {
  SUPABASE_URL: "https://YOUR-PROJECT-REF.supabase.co",
  SUPABASE_ANON_KEY: "YOUR-ANON-OR-PUBLISHABLE-KEY",
  INVITE_ONLY: true,
};
