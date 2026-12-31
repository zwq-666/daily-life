# 日常生活 · 产品 MVP

一个别人点开链接就能用的**习惯打卡 + 日常记录**产品：数据实时同步，制作人有独立的管理后台，能监测、能管理。

- 用户：邮箱登录，添加习惯、每日打卡（连续天数 / 本周进度）、记录心情和一句话日常、周 / 月回顾。
- 制作人（管理员）：看总用户、今日打卡、今日活跃、近 7 天打卡和实时动态，发布公告，停用 / 启用用户。
- 隐私边界：管理后台只看统计和账号状态，**数据库策略上不给管理员读取私人日常记录（daily_records）的权限**。

## 架构：WebSocket 和数据库各管什么

```
用户浏览器（GitHub Pages 上的网页）
   │  打开链接、打卡、记录
   ▼
Supabase（云端后端）
   ├─ Postgres 数据库：真正存账号、习惯、打卡、记录
   ├─ Auth：邮箱登录 / 注册 / 邀请
   └─ Realtime：底层走 WebSocket，数据一变立刻推给所有在线页面
```

- **WebSocket 是电话线**：负责实时传话——谁打卡了、制作人发公告了，立刻通知到打开着页面的用户，不用刷新。
- **数据库是账本**：负责把记录存下来。只用 WebSocket 不存数据，服务器一重启记录就没了，也算不出连续天数。
- **GitHub 放代码并托管网页**：推送新代码后网站自动更新，用户打开链接就是新版，链接不变。
- 用户什么都不用安装：打开链接，浏览器自动连上实时通道。页面关掉时收不到推送，但更新已存在服务器上，下次打开自动是最新版。

## 两种运行模式

| 模式 | 条件 | 数据存哪 | 实时同步 |
| --- | --- | --- | --- |
| 演示模式 | `config.js` 里 Supabase 信息留空 | 浏览器 localStorage | 同一浏览器的两个标签页之间（BroadcastChannel） |
| 正式模式 | `config.js` 填好 Supabase URL + anon key | Supabase 云端数据库 | 所有设备 / 所有用户（WebSocket） |

演示模式是为了立刻试手感：打卡、记录、管理后台都能点，页面上会明确标注「演示模式」。正式上线前必须完成下面的 Supabase 接入。

## 本地运行

无需构建，任意静态服务器即可：

```bash
cd daily-life-product
python3 -m http.server 8000
# 浏览器打开 http://localhost:8000
```

也可以直接用浏览器打开 `index.html`，但推荐用本地服务器，行为和正式部署一致。

## 接入 Supabase（正式后端，约 10 分钟）

1. 打开 [supabase.com](https://supabase.com)，用你的账号创建一个新项目（Free 套餐即可，区域选离用户近的）。
2. 进入项目 → **SQL Editor** → 新建查询 → 把 `supabase/schema.sql` 全部内容粘贴进去 → **Run**。
   这一步建好所有表（profiles / habits / checkins / daily_records / announcements / admin_logs / app_settings）、行级权限（RLS）策略和实时同步发布。
3. 进入 **Project Settings → API**，复制：
   - **Project URL**
   - **anon / publishable key**
4. 打开 `config.js`，填入上面两个值（参考 `config.example.js`）。

   > ⚠️ 安全：anon / publishable key 是设计上可以公开的，前提是 RLS 已开启（schema.sql 已处理），它只代表“以访客 / 登录用户身份访问”。**service_role key 拥有绕过 RLS 的最高权限，绝对不能写进前端或提交到 GitHub**，只能放在服务器端的安全设置里。本仓库不需要它。
5. 创建制作人账号并设为管理员：
   - 先在 **Authentication → Users → Invite user** 邀请你自己的邮箱，或临时开放注册在网站上注册；
   - 回到 SQL Editor 运行（换成你的邮箱）：
     ```sql
     update public.profiles set role = 'admin' where email = '你的邮箱';
     ```
   - 重新登录网站，顶部会出现「管理后台」按钮。
6. 确认实时同步：**Database → Replication → supabase_realtime** 里 habits / checkins / daily_records / announcements 处于开启状态（schema.sql 已自动加入，这里只是核对）。

## 邀请制开关

第一版建议**先邀请制小范围试用**，验证有人持续用再公开。

- `config.js` 里 `INVITE_ONLY: true`：网站隐藏注册入口，只显示登录；新用户由制作人在 Supabase 控制台 **Authentication → Users → Invite user** 邀请邮箱，用户按邮件链接设密码后登录。
- 改为 `false`：任何人可邮箱自助注册。
- 想要更严格（连接口层都禁止自助注册）：在 Supabase 控制台 **Authentication → Providers → Email** 关闭 “Allow new users to sign up”，邀请功能不受影响。
- `app_settings` 表里也有 `invite_only` 记录，方便以后把开关搬到管理后台里动态控制。

## 上传到 GitHub 并部署（GitHub Pages）

1. 在 GitHub 新建一个仓库（名字自定，如 `daily-life`），**先不要**勾选自动生成 README。
2. 把本目录代码推上去：
   ```bash
   cd daily-life-product
   git init
   git add .
   git commit -m "日常生活 MVP"
   git branch -M main
   git remote add origin https://github.com/<你的用户名>/<仓库名>.git
   git push -u origin main
   ```
   上传后打开仓库就能看到全部代码：界面、打卡逻辑、管理后台、数据库建表 SQL 和这份说明。每次更新代码提交后，改了什么、什么时候改的都有记录。
3. 仓库 → **Settings → Pages** → Source 选 **Deploy from a branch**，Branch 选 `main` / `/ (root)` → Save。
4. 等一两分钟，页面上会出现你的公开链接，形如 `https://<用户名>.github.io/<仓库名>/`。把这条链接发给任何人，点开就能用；以后推送新代码，链接不变、内容自动更新。

### 公开仓库 vs 私有仓库

- **公开仓库**：任何人都能看代码，GitHub Pages 免费部署。注意代码里不能有任何密钥（本项目只有可公开的 anon key）。
- **私有仓库**：只有你能看代码，但 GitHub Pages 从私有仓库部署需要付费套餐（GitHub Pro 等，约 4 美元/月）；想私有又免费，可以改用 Cloudflare Pages / Vercel 等平台连接私有仓库部署，网页本身仍是公开链接。

## 成本

| 阶段 | 费用 | 说明 |
| --- | --- | --- |
| 测试 / 冷启动 | **0 元/月** | GitHub Pages 免费（公开仓库）；Supabase Free 含 500MB 数据库、每月 5 万活跃用户额度。缺点：一周没人用项目可能暂停、无正式备份 |
| 正式运营 | 约 **180–230 元/月** | Supabase Pro 25 美元/月（含一个小项目计算资源、每日备份、不暂停）；域名可选约 70–110 元/年；邮箱登录基本免费 |
| 手机号验证码（可选） | 约 0.045 元/条 | 国内短信验证码量级价，如每月 1000 条约 45 元；第一版用邮箱登录可省掉 |

建议：先用 0 元版跑两周真实使用，有人持续用再升级正式版。

## 目录结构

```
daily-life-product/
├── index.html          # 页面结构（访客介绍 / 打卡 / 记录 / 回顾 / 管理后台 / 登录弹窗）
├── styles.css          # 样式（移动优先、深色模式适配）
├── app.js              # 全部前端逻辑（演示模式 + Supabase 模式 + 实时订阅）
├── config.js           # 运行配置（填 Supabase 信息后切正式模式）
├── config.example.js   # 配置示例
├── supabase/
│   └── schema.sql      # 建表 + RLS 策略 + 管理员函数 + 实时发布
├── .gitignore
└── README.md
```

## 已知取舍（MVP 范围）

- 第一版只做：打卡、记录、实时同步、管理后台。小组打卡、排行榜、提醒、年度报告、付费会员等验证留存后再加。
- 补卡：数据表预留了 `is_makeup` 字段，界面暂未开放补卡入口。
- 页面关闭时无法推送通知；需要锁屏提醒时再接浏览器通知授权或微信 / 短信推送。
- 未附 LICENSE 文件：代码权利归制作人所有，是否开源、用何种许可证由制作人决定后再添加。
