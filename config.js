// ============================================================
// 日常生活 · 运行配置
// ------------------------------------------------------------
// 现在是占位配置：SUPABASE_URL / SUPABASE_ANON_KEY 留空时，
// 网站自动进入「演示模式」（数据存在浏览器本地，两个标签页
// 之间实时同步），方便先试手感。
//
// 接入正式后端时，把下面两个值换成你 Supabase 项目的：
//   Supabase 控制台 → Project Settings → API
//   - Project URL            → SUPABASE_URL
//   - anon / publishable key → SUPABASE_ANON_KEY
//
// ⚠️ 安全说明：
// - anon / publishable key 是设计上可以公开的，前提是数据库
//   已开启行级权限（RLS，见 supabase/schema.sql）。它只代表
//   “以访客/登录用户身份访问”，权限由 RLS 策略决定。
// - service_role key 拥有绕过 RLS 的最高权限，绝对不能写进
//   前端代码或提交到 GitHub，只能放在服务器端的安全设置里。
// ============================================================
window.APP_CONFIG = {
  SUPABASE_URL: "",        // 例："https://xxxxxxxx.supabase.co"
  SUPABASE_ANON_KEY: "",   // 例："eyJhbGciOi..."（publishable / anon key）

  // 邀请制开关：true = 关闭公开注册，只能由制作人在 Supabase
  // 控制台邀请用户（Authentication → Users → Invite user）；
  // false = 任何人可邮箱注册。第一版建议保持 true 先小范围试用。
  INVITE_ONLY: true,
};
