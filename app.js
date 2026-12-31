/* 日常生活 · 前端逻辑
 * 两种运行模式：
 * 1) 演示模式：config.js 未填 Supabase 信息时启用。数据存 localStorage，
 *    通过 BroadcastChannel 在同一浏览器的多个标签页之间实时同步。
 * 2) 正式模式：填好 Supabase URL + anon/publishable key 后启用。
 *    登录、数据、权限走 Supabase；实时更新走 Supabase Realtime
 *    （底层是 WebSocket 传输，数据本身存在 Postgres 数据库里）。
 */
(function () {
  "use strict";

  var config = window.APP_CONFIG || {};
  var hasSupabaseConfig = Boolean(config.SUPABASE_URL && config.SUPABASE_ANON_KEY);
  var DEMO_KEY = "daily-life-demo-v1";

  var TEMPLATES = [
    { name: "早起", icon: "🌅", target: 7 },
    { name: "运动", icon: "🏃", target: 5 },
    { name: "阅读", icon: "📖", target: 7 },
    { name: "喝水", icon: "💧", target: 7 },
    { name: "冥想", icon: "🧘", target: 5 },
    { name: "写作", icon: "✍️", target: 5 },
  ];
  var MOODS = ["😄 很好", "🙂 不错", "😐 一般", "😔 低落", "😫 很累"];

  var state = {
    mode: hasSupabaseConfig ? "supabase" : "demo",
    user: null,          // { id, email }
    profile: null,       // { role, status, email }
    habits: [],          // { id, name, icon, target_per_week, archived }
    checkins: [],        // { id, habit_id, checkin_date }
    records: [],         // { id, record_date, mood, content }
    announcements: [],   // { id, title, body, created_at }
    activity: [],        // { text, at }
    adminStats: null,    // { users, todayCheckins, activeToday, weekCheckins }
    adminUsers: [],
    adminAnnouncements: [],
    selectedMood: "",
    showAdmin: false,
    chatMessages: [],    // support_messages
    chatOpen: false,
    chatUserId: null,    // 管理员当前查看的用户会话
    authMode: "login",
  };

  var sb = null;
  var authLinkType = "";
  var authLinkError = "";
  try {
    var hashParams = new URLSearchParams(window.location.hash.replace(/^#/, ""));
    authLinkType = hashParams.get("type") || "";
    authLinkError = hashParams.get("error_description") || hashParams.get("error") || "";
  } catch (e) { /* ignore */ }
  var setPasswordPrompted = false;
  var demoChannel = null;
  var reloadTimer = null;

  // ---------- 工具 ----------
  function $(id) { return document.getElementById(id); }
  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }
  function uid() {
    return "id-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 9);
  }
  function fmtDate(d) {
    var y = d.getFullYear();
    var m = String(d.getMonth() + 1).padStart(2, "0");
    var day = String(d.getDate()).padStart(2, "0");
    return y + "-" + m + "-" + day;
  }
  function today() { return fmtDate(new Date()); }
  function addDays(dateStr, n) {
    var d = new Date(dateStr + "T00:00:00");
    d.setDate(d.getDate() + n);
    return fmtDate(d);
  }
  function mondayOf(dateStr) {
    var d = new Date(dateStr + "T00:00:00");
    var offset = (d.getDay() + 6) % 7; // 周一为一周开始
    d.setDate(d.getDate() - offset);
    return fmtDate(d);
  }
  function toast(msg) {
    var el = $("toast");
    el.textContent = msg;
    el.classList.remove("hidden");
    setTimeout(function () { el.classList.add("hidden"); }, 2600);
  }
  function isAdmin() {
    return state.mode === "demo" || (state.profile && state.profile.role === "admin");
  }
  function checkedOn(habitId, dateStr) {
    return state.checkins.some(function (c) {
      return c.habit_id === habitId && c.checkin_date === dateStr;
    });
  }
  function streakOf(habitId) {
    var cursor = today();
    if (!checkedOn(habitId, cursor)) cursor = addDays(cursor, -1);
    var n = 0;
    while (checkedOn(habitId, cursor)) { n += 1; cursor = addDays(cursor, -1); }
    return n;
  }
  function weekCountOf(habitId) {
    var mon = mondayOf(today());
    var sun = addDays(mon, 6);
    return state.checkins.filter(function (c) {
      return c.habit_id === habitId && c.checkin_date >= mon && c.checkin_date <= sun;
    }).length;
  }

  // ---------- 演示模式数据 ----------
  function demoSeed() {
    return {
      habits: [],
      checkins: [],
      records: [],
      announcements: [{
        id: uid(),
        title: "欢迎来到「日常生活」演示",
        body: "这是演示模式：数据只存在你这台设备的浏览器里。打开两个标签页，在一个里打卡，另一个会实时更新——正式版换成云端数据库后，任何设备打开链接都是同一份数据。",
        created_at: new Date().toISOString(),
      }],
      activity: [{ text: "演示空间已创建，等待第一位用户打卡", at: new Date().toISOString() }],
    };
  }
  function demoLoad() {
    try {
      var raw = localStorage.getItem(DEMO_KEY);
      if (!raw) {
        var seed = demoSeed();
        localStorage.setItem(DEMO_KEY, JSON.stringify(seed));
        return seed;
      }
      return JSON.parse(raw);
    } catch (e) {
      return demoSeed();
    }
  }
  function demoSave(data, activityText) {
    if (activityText) {
      data.activity = [{ text: activityText, at: new Date().toISOString() }]
        .concat(data.activity || []).slice(0, 50);
    }
    localStorage.setItem(DEMO_KEY, JSON.stringify(data));
    applyDemoData(data);
    if (demoChannel) demoChannel.postMessage({ type: "demo-updated" });
  }
  function applyDemoData(data) {
    state.habits = data.habits || [];
    state.checkins = data.checkins || [];
    state.records = data.records || [];
    state.announcements = data.announcements || [];
    state.activity = data.activity || [];
    var t = today();
    var weekAgo = addDays(t, -6);
    state.adminStats = {
      users: 1,
      todayCheckins: state.checkins.filter(function (c) { return c.checkin_date === t; }).length,
      activeToday: state.checkins.some(function (c) { return c.checkin_date === t; }) ? 1 : 0,
      weekCheckins: state.checkins.filter(function (c) { return c.checkin_date >= weekAgo; }).length,
    };
    render();
  }
  function initDemo() {
    state.user = { id: "demo-user", email: "演示用户" };
    state.profile = { role: "admin", status: "active", email: "演示用户" };
    applyDemoData(demoLoad());
    if ("BroadcastChannel" in window) {
      demoChannel = new BroadcastChannel("daily-life-demo");
      demoChannel.onmessage = function () { applyDemoData(demoLoad()); };
    }
    window.addEventListener("storage", function (e) {
      if (e.key === DEMO_KEY) applyDemoData(demoLoad());
    });
  }

  // ---------- Supabase 正式模式 ----------
  function initSupabase() {
    if (!window.supabase || !window.supabase.createClient) {
      toast("Supabase 脚本加载失败，请检查网络后刷新。");
      state.mode = "demo";
      initDemo();
      return;
    }
    sb = window.supabase.createClient(config.SUPABASE_URL, config.SUPABASE_ANON_KEY);
    sb.auth.getSession().then(function (res) {
      handleSession(res.data.session);
    });
    sb.auth.onAuthStateChange(function (event, session) {
      handleSession(session);
      if (session && (event === "PASSWORD_RECOVERY" || authLinkType === "invite" || authLinkType === "recovery") && !setPasswordPrompted) {
        setPasswordPrompted = true;
        openAuth("setPassword");
      }
    });
    if (authLinkError) {
      setTimeout(function () { toast("邀请链接已失效或已使用，请让制作人重新邀请。"); }, 600);
    }
  }

  function handleSession(session) {
    if (session && session.user) {
      state.user = { id: session.user.id, email: session.user.email };
    } else {
      state.user = null;
      state.profile = null;
      state.habits = []; state.checkins = []; state.records = []; state.chatMessages = []; state.chatUserId = null;
    }
    loadSupabaseData();
  }

  function loadSupabaseData() {
    var jobs = [
      sb.from("announcements").select("*").eq("is_active", true)
        .order("created_at", { ascending: false }).limit(5),
    ];
    if (state.user) {
      jobs.push(sb.from("profiles").select("*").eq("id", state.user.id).maybeSingle());
      jobs.push(sb.from("habits").select("*").eq("archived", false).order("created_at"));
      jobs.push(sb.from("checkins").select("*").order("checkin_date", { ascending: false }).limit(1000));
      jobs.push(sb.from("daily_records").select("*").order("record_date", { ascending: false }).limit(60));
      jobs.push(sb.from("support_messages").select("*").order("created_at", { ascending: true }).limit(500));
    }
    Promise.all(jobs).then(function (results) {
      state.announcements = (results[0].data || []);
      if (state.user && results[1]) {
        state.profile = results[1].data || null;
        state.habits = results[2].data || [];
        state.checkins = results[3].data || [];
        state.records = results[4].data || [];
        state.chatMessages = (results[5] && results[5].data) || [];
        if (state.profile && state.profile.status === "disabled") {
          toast("这个账号已被管理员停用。");
          sb.auth.signOut();
          return;
        }
      }
      render();
      subscribeRealtime();
      if (isAdmin()) loadAdminData();
    }).catch(function (err) {
      console.error(err);
      toast("数据加载失败，请稍后刷新。");
      render();
    });
  }

  var realtimeChannel = null;
  function subscribeRealtime() {
    if (!sb || realtimeChannel) return;
    // Realtime 底层走 WebSocket：数据库一有变化，服务器立刻推给所有在线页面。
    realtimeChannel = sb.channel("daily-life-realtime");
    ["habits", "checkins", "daily_records", "announcements", "support_messages"].forEach(function (table) {
      realtimeChannel.on(
        "postgres_changes",
        { event: "*", schema: "public", table: table },
        function () {
          clearTimeout(reloadTimer);
          reloadTimer = setTimeout(loadSupabaseData, 250);
        }
      );
    });
    realtimeChannel.subscribe();
  }

  function loadAdminData() {
    if (!sb || !isAdmin()) return;
    var t = today();
    var weekAgo = addDays(t, -6);
    Promise.all([
      sb.from("profiles").select("id,email,role,status,created_at").order("created_at", { ascending: false }),
      sb.from("checkins").select("id,user_id,habit_id,checkin_date,created_at").gte("checkin_date", weekAgo),
      sb.from("checkins").select("id,checkin_date,created_at,habits(name),profiles(email)")
        .order("created_at", { ascending: false }).limit(20),
      sb.from("announcements").select("*").order("created_at", { ascending: false }).limit(50),
    ]).then(function (results) {
      var profiles = results[0].data || [];
      var weekCheckins = results[1].data || [];
      var recent = results[2].data || [];
      var todayRows = weekCheckins.filter(function (c) { return c.checkin_date === t; });
      var active = {};
      todayRows.forEach(function (c) { active[c.user_id] = true; });
      state.adminStats = {
        users: profiles.length,
        todayCheckins: todayRows.length,
        activeToday: Object.keys(active).length,
        weekCheckins: weekCheckins.length,
      };
      state.adminUsers = profiles;
      state.adminAnnouncements = (results[3] && results[3].data) || [];
      // 动态只展示“谁打卡了什么习惯”，不涉及私人日常记录内容。
      state.activity = recent.map(function (c) {
        var who = (c.profiles && c.profiles.email) || "一位用户";
        var what = (c.habits && c.habits.name) || "习惯";
        return { text: who + " 打卡了「" + what + "」", at: c.created_at };
      });
      renderAdmin();
      renderChat();
    }).catch(function (err) { console.error(err); });
  }

  function requireLogin() {
    if (state.mode === "demo" || state.user) return true;
    openAuth("login");
    toast("先登录，再开始打卡。");
    return false;
  }

  // ---------- 操作 ----------
  function addHabit(name, icon, target) {
    if (!requireLogin()) return;
    if (state.habits.some(function (h) { return h.name === name; })) {
      toast("已经有这个习惯了。");
      return;
    }
    if (state.mode === "demo") {
      var data = demoLoad();
      data.habits.push({ id: uid(), name: name, icon: icon, target_per_week: target, archived: false });
      demoSave(data, "演示用户添加了习惯「" + name + "」");
    } else {
      sb.from("habits").insert({
        user_id: state.user.id, name: name, icon: icon, target_per_week: target,
      }).then(function (res) {
        if (res.error) toast("添加失败：" + res.error.message);
        else loadSupabaseData();
      });
    }
    toast("已添加习惯「" + name + "」");
  }

  function toggleCheckin(habit) {
    if (!requireLogin()) return;
    var t = today();
    var existing = state.checkins.filter(function (c) {
      return c.habit_id === habit.id && c.checkin_date === t;
    })[0];
    if (state.mode === "demo") {
      var data = demoLoad();
      if (existing) {
        data.checkins = data.checkins.filter(function (c) { return c.id !== existing.id; });
        demoSave(data, "演示用户取消了「" + habit.name + "」的今日打卡");
      } else {
        data.checkins.push({ id: uid(), habit_id: habit.id, checkin_date: t });
        demoSave(data, "演示用户打卡了「" + habit.name + "」");
        toast("打卡成功，连续 " + streakOf(habit.id) + " 天 🎉");
      }
      return;
    }
    var op = existing
      ? sb.from("checkins").delete().eq("id", existing.id)
      : sb.from("checkins").insert({ user_id: state.user.id, habit_id: habit.id, checkin_date: t });
    op.then(function (res) {
      if (res.error) toast("操作失败：" + res.error.message);
      else loadSupabaseData();
    });
  }

  function archiveHabit(habit) {
    if (!confirm("归档习惯「" + habit.name + "」？历史打卡会保留。")) return;
    if (state.mode === "demo") {
      var data = demoLoad();
      data.habits = data.habits.filter(function (h) { return h.id !== habit.id; });
      demoSave(data, "演示用户归档了习惯「" + habit.name + "」");
    } else {
      sb.from("habits").update({ archived: true }).eq("id", habit.id).then(function (res) {
        if (res.error) toast("归档失败：" + res.error.message);
        else loadSupabaseData();
      });
    }
  }

  function saveRecord() {
    if (!requireLogin()) return;
    var content = $("recordInput").value.trim();
    if (!content && !state.selectedMood) { toast("先选个心情，或写一句话。"); return; }
    var t = today();
    if (state.mode === "demo") {
      var data = demoLoad();
      var found = data.records.filter(function (r) { return r.record_date === t; })[0];
      if (found) { found.mood = state.selectedMood; found.content = content; }
      else data.records.unshift({ id: uid(), record_date: t, mood: state.selectedMood, content: content });
      demoSave(data, "演示用户记录了今天的日常");
      markRecordSaved();
      return;
    }
    sb.from("daily_records").upsert(
      { user_id: state.user.id, record_date: t, mood: state.selectedMood, content: content },
      { onConflict: "user_id,record_date" }
    ).then(function (res) {
      if (res.error) toast("保存失败：" + res.error.message);
      else { markRecordSaved(); loadSupabaseData(); }
    });
  }
  function markRecordSaved() {
    $("recordSaved").classList.remove("hidden");
    toast("已保存 ✓");
    setTimeout(function () { $("recordSaved").classList.add("hidden"); }, 3000);
  }

  function publishAnnouncement(title, body) {
    if (state.mode === "demo") {
      var data = demoLoad();
      data.announcements.unshift({ id: uid(), title: title, body: body, created_at: new Date().toISOString() });
      demoSave(data, "制作人发布了公告「" + title + "」");
      toast("公告已发布（演示）");
      return;
    }
    sb.from("announcements").insert({ title: title, body: body, created_by: state.user.id })
      .then(function (res) {
        if (res.error) toast("发布失败：" + res.error.message);
        else { toast("公告已发布，用户打开页面即可看到。"); loadSupabaseData(); }
      });
  }

  function deleteAnnouncement(a) {
    if (!window.confirm("确定删除公告「" + a.title + "」吗？删除后用户就看不到了。")) return;
    if (state.mode === "demo") {
      var data = demoLoad();
      data.announcements = data.announcements.filter(function (x) { return x.id !== a.id; });
      demoSave(data, "制作人删除了公告「" + a.title + "」");
      toast("公告已删除（演示）");
      return;
    }
    sb.from("announcements").delete().eq("id", a.id).then(function (res) {
      if (res.error) toast("删除失败：" + res.error.message);
      else { toast("公告已删除。"); loadSupabaseData(); }
    });
  }

  function toggleUserStatus(profile) {
    var next = profile.status === "disabled" ? "active" : "disabled";
    sb.from("profiles").update({ status: next }).eq("id", profile.id).then(function (res) {
      if (res.error) toast("操作失败：" + res.error.message);
      else {
        sb.from("admin_logs").insert({
          admin_id: state.user.id,
          action: next === "disabled" ? "disable_user" : "enable_user",
          target_type: "profile",
          target_id: profile.id,
        });
        loadAdminData();
      }
    });
  }

  // ---------- 渲染 ----------
  function render() {
    var demo = state.mode === "demo";
    $("modeBadge").textContent = demo ? "演示模式 · 本地数据" : "正式版 · 云端实时同步";
    $("heroHint").textContent = demo
      ? "当前是演示模式：可以马上试打卡、记录和后台。接入 Supabase 后，别人打开链接就能注册使用，数据实时同步。"
      : (state.user ? "已登录：" + state.user.email : "打开链接即可使用，登录后数据跟着账号走，换设备也是同一份。");
    $("authButton").textContent = demo ? "演示用户" : (state.user ? "退出登录" : "登录");
    $("adminToggle").classList.toggle("hidden", !isAdmin());
    $("adminPanel").classList.toggle("hidden", !(state.showAdmin && isAdmin()));

    var d = new Date();
    $("todayLabel").textContent = d.getFullYear() + " 年 " + (d.getMonth() + 1) + " 月 " + d.getDate() + " 日 · " +
      ["周日", "周一", "周二", "周三", "周四", "周五", "周六"][d.getDay()];

    renderAnnouncements();
    renderOverview();
    renderTemplates();
    renderHabits();
    renderRecord();
    renderReview();
    renderAdmin();
    renderChat();
  }

  function renderAnnouncements() {
    var box = $("announcements");
    if (!state.announcements.length) { box.classList.add("hidden"); box.innerHTML = ""; return; }
    box.classList.remove("hidden");
    box.innerHTML = state.announcements.map(function (a) {
      return '<div class="announcement"><strong>📣 ' + esc(a.title) + "</strong><p>" + esc(a.body) + "</p></div>";
    }).join("");
  }

  function renderOverview() {
    var t = today();
    var active = state.habits.filter(function (h) { return !h.archived; });
    var done = active.filter(function (h) { return checkedOn(h.id, t); }).length;
    var pct = active.length ? Math.round((done / active.length) * 100) : 0;
    $("progressRing").style.setProperty("--pct", pct);
    $("progressText").textContent = pct + "%";
    $("statDone").textContent = done + "/" + active.length;
    var mon = mondayOf(t), sun = addDays(mon, 6);
    $("statWeek").textContent = state.checkins.filter(function (c) {
      return c.checkin_date >= mon && c.checkin_date <= sun;
    }).length;
    var best = 0;
    active.forEach(function (h) { best = Math.max(best, streakOf(h.id)); });
    $("statBestStreak").textContent = best + " 天";
    $("overviewSub").textContent = !active.length
      ? "添加第一个习惯，开始今天。"
      : done === active.length
        ? "今天全部完成，干得漂亮 🎉"
        : "还差 " + (active.length - done) + " 个习惯，加油。";
  }

  function renderTemplates() {
    $("templates").innerHTML = TEMPLATES.map(function (tpl, i) {
      return '<button type="button" class="template-btn" data-template="' + i + '">' +
        tpl.icon + " " + esc(tpl.name) + "</button>";
    }).join("");
    Array.prototype.forEach.call(document.querySelectorAll("[data-template]"), function (btn) {
      btn.addEventListener("click", function () {
        var tpl = TEMPLATES[Number(btn.getAttribute("data-template"))];
        addHabit(tpl.name, tpl.icon, tpl.target);
      });
    });
  }

  function renderHabits() {
    var list = $("habitList");
    var active = state.habits.filter(function (h) { return !h.archived; });
    $("habitEmpty").classList.toggle("hidden", active.length > 0);
    list.innerHTML = active.map(function (h) {
      var done = checkedOn(h.id, today());
      return '<li class="habit' + (done ? " done" : "") + '">' +
        '<span class="habit-icon">' + esc(h.icon || "⭐") + "</span>" +
        '<div class="habit-info"><strong>' + esc(h.name) + "</strong>" +
        "<small>连续 " + streakOf(h.id) + " 天 · 本周 " + weekCountOf(h.id) + "/" +
        (h.target_per_week || 7) + "</small></div>" +
        '<div class="habit-actions"><button type="button" class="icon-btn" data-archive="' +
        esc(h.id) + '" title="归档">归档</button></div>' +
        '<button type="button" class="check-btn" data-check="' + esc(h.id) +
        '" aria-label="打卡 ' + esc(h.name) + '">✓</button></li>';
    }).join("");
    Array.prototype.forEach.call(list.querySelectorAll("[data-check]"), function (btn) {
      btn.addEventListener("click", function () {
        var habit = active.filter(function (h) { return h.id === btn.getAttribute("data-check"); })[0];
        if (habit) toggleCheckin(habit);
      });
    });
    Array.prototype.forEach.call(list.querySelectorAll("[data-archive]"), function (btn) {
      btn.addEventListener("click", function () {
        var habit = active.filter(function (h) { return h.id === btn.getAttribute("data-archive"); })[0];
        if (habit) archiveHabit(habit);
      });
    });
  }

  function renderRecord() {
    $("moodRow").innerHTML = MOODS.map(function (m) {
      return '<button type="button" class="mood-btn' + (state.selectedMood === m ? " selected" : "") +
        '" data-mood="' + esc(m) + '">' + esc(m) + "</button>";
    }).join("");
    Array.prototype.forEach.call(document.querySelectorAll("[data-mood]"), function (btn) {
      btn.addEventListener("click", function () {
        state.selectedMood = btn.getAttribute("data-mood");
        renderRecord();
      });
    });
    var todayRecord = state.records.filter(function (r) { return r.record_date === today(); })[0];
    if (todayRecord && document.activeElement !== $("recordInput")) {
      $("recordInput").value = todayRecord.content || "";
      if (!state.selectedMood && todayRecord.mood) {
        state.selectedMood = todayRecord.mood;
        renderRecord();
      }
    }
  }

  function renderReview() {
    var mon = mondayOf(today());
    var labels = ["一", "二", "三", "四", "五", "六", "日"];
    $("weekView").innerHTML = labels.map(function (label, i) {
      var date = addDays(mon, i);
      var count = state.checkins.filter(function (c) { return c.checkin_date === date; }).length;
      return '<div class="week-day' + (date === today() ? " today" : "") + '"><small>周' + label +
        '</small><span class="count">' + (count || "·") + "</span></div>";
    }).join("");

    var now = new Date();
    var first = fmtDate(new Date(now.getFullYear(), now.getMonth(), 1));
    var daysInMonth = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
    var leadBlanks = (new Date(first + "T00:00:00").getDay() + 6) % 7;
    var cells = "";
    for (var b = 0; b < leadBlanks; b += 1) cells += '<div class="month-cell blank"></div>';
    for (var day = 1; day <= daysInMonth; day += 1) {
      var dateStr = fmtDate(new Date(now.getFullYear(), now.getMonth(), day));
      var count = state.checkins.filter(function (c) { return c.checkin_date === dateStr; }).length;
      var level = count === 0 ? 0 : count === 1 ? 1 : count === 2 ? 2 : 3;
      cells += '<div class="month-cell level-' + level + '" title="' + dateStr + " 打卡 " + count + ' 次">' + day + "</div>";
    }
    $("monthView").innerHTML = cells;

    var recent = state.records.slice(0, 5);
    $("recentRecords").innerHTML = recent.length
      ? recent.map(function (r) {
          return '<div class="recent-record"><time>' + esc(r.record_date.slice(5)) + "</time><span>" +
            esc(r.mood || "") + " " + esc(r.content || "") + "</span></div>";
        }).join("")
      : '<p class="muted small">还没有日常记录，从今天的一句话开始。</p>';
  }

  function renderAdmin() {
    if (!isAdmin()) return;
    var s = state.adminStats;
    if (s) {
      $("adminUsers").textContent = s.users;
      $("adminTodayCheckins").textContent = s.todayCheckins;
      $("adminActiveToday").textContent = s.activeToday;
      $("adminWeekCheckins").textContent = s.weekCheckins;
    }
    $("activityFeed").innerHTML = state.activity.length
      ? state.activity.slice(0, 20).map(function (a) {
          var time = a.at ? new Date(a.at).toLocaleString("zh-CN", { hour12: false }) : "";
          return "<li><span>" + esc(a.text) + "</span><time>" + esc(time) + "</time></li>";
        }).join("")
      : '<li class="muted">暂无动态</li>';

    var annList = state.mode === "demo" ? state.announcements : state.adminAnnouncements;
    $("adminAnnouncementList").innerHTML = annList.length
      ? annList.map(function (a) {
          var time = a.created_at ? new Date(a.created_at).toLocaleString("zh-CN", { hour12: false }) : "";
          return "<li><span><strong>" + esc(a.title) + "</strong> <small class=\"muted\">" +
            esc(a.body) + " · " + esc(time) + "</small></span>" +
            '<button type="button" class="btn btn-ghost" data-delete-announcement="' + esc(a.id) + '">删除</button></li>';
        }).join("")
      : '<li class="muted">暂无公告</li>';
    Array.prototype.forEach.call(document.querySelectorAll("[data-delete-announcement]"), function (btn) {
      btn.addEventListener("click", function () {
        var a = annList.filter(function (x) {
          return x.id === btn.getAttribute("data-delete-announcement");
        })[0];
        if (a) deleteAnnouncement(a);
      });
    });

    var showUsers = state.mode === "supabase" && state.adminUsers.length > 0;
    $("adminUserSection").classList.toggle("hidden", !showUsers);
    if (showUsers) {
      $("adminUserList").innerHTML = state.adminUsers.map(function (p) {
        return "<li><span>" + esc(p.email || p.id) +
          ' <small class="muted">' + esc(p.role) + " · " + esc(p.status) + "</small></span>" +
          (p.role === "admin" ? "" :
            '<button type="button" class="btn btn-ghost" data-toggle-user="' + esc(p.id) + '">' +
            (p.status === "disabled" ? "启用" : "停用") + "</button>") + "</li>";
      }).join("");
      Array.prototype.forEach.call(document.querySelectorAll("[data-toggle-user]"), function (btn) {
        btn.addEventListener("click", function () {
          var profile = state.adminUsers.filter(function (p) {
            return p.id === btn.getAttribute("data-toggle-user");
          })[0];
          if (profile) toggleUserStatus(profile);
        });
      });
    }
  }


  // ---------- 实时聊天（用户 <-> 制作人） ----------
  function chatUnreadCount() {
    if (!state.user) return 0;
    return state.chatMessages.filter(function (m) {
      return !m.is_read && m.sender_id !== state.user.id;
    }).length;
  }
  function chatThreadUserId() {
    if (isAdmin() && state.mode === "supabase") return state.chatUserId;
    return state.user ? state.user.id : null;
  }
  function markChatRead() {
    if (!sb || !state.user || !state.chatOpen) return;
    var threadId = chatThreadUserId();
    if (!threadId) return;
    var unread = state.chatMessages.filter(function (m) {
      return m.user_id === threadId && !m.is_read && m.sender_id !== state.user.id;
    });
    if (!unread.length) return;
    unread.forEach(function (m) { m.is_read = true; });
    sb.from("support_messages").update({ is_read: true })
      .eq("user_id", threadId).eq("is_read", false)
      .neq("sender_id", state.user.id)
      .then(function () { renderChat(); });
  }
  function renderChat() {
    var fab = $("chatFab");
    if (!fab) return;
    var show = state.mode === "supabase";
    fab.classList.toggle("hidden", !show);
    $("chatPanel").classList.toggle("hidden", !(show && state.chatOpen));
    if (!show) return;
    var admin = isAdmin();
    $("chatFabText").textContent = admin ? "用户消息" : "联系制作人";
    $("chatTitle").textContent = admin ? "用户消息（实时）" : "和制作人聊聊";
    var unread = chatUnreadCount();
    var badge = $("chatUnread");
    badge.textContent = unread > 99 ? "99+" : String(unread);
    badge.classList.toggle("hidden", unread === 0);

    // 管理员：会话列表 = 给制作人发过消息的用户 + 全部普通用户
    var list = $("chatUserList");
    if (admin) {
      var seen = {};
      var users = [];
      state.chatMessages.slice().reverse().forEach(function (m) {
        if (!seen[m.user_id]) { seen[m.user_id] = true; users.push(m.user_id); }
      });
      state.adminUsers.forEach(function (u) {
        if (u.role !== "admin" && !seen[u.id]) { seen[u.id] = true; users.push(u.id); }
      });
      if (!state.chatUserId && users.length) state.chatUserId = users[0];
      list.classList.toggle("hidden", users.length === 0);
      list.innerHTML = users.map(function (uid2) {
        var profile = state.adminUsers.filter(function (u) { return u.id === uid2; })[0];
        var label = profile ? (profile.email || uid2) : "用户";
        var n = state.chatMessages.filter(function (m) {
          return m.user_id === uid2 && !m.is_read && m.sender_role === "user";
        }).length;
        return '<button type="button" class="chat-user-chip' +
          (uid2 === state.chatUserId ? " active" : "") +
          '" data-chat-user="' + esc(uid2) + '">' + esc(label) +
          (n ? " (" + n + ")" : "") + "</button>";
      }).join("");
      Array.prototype.forEach.call(list.querySelectorAll("[data-chat-user]"), function (btn) {
        btn.addEventListener("click", function () {
          state.chatUserId = btn.getAttribute("data-chat-user");
          renderChat();
          markChatRead();
        });
      });
    } else {
      list.classList.add("hidden");
    }

    var threadId = chatThreadUserId();
    var box = $("chatMessages");
    var msgs = threadId ? state.chatMessages.filter(function (m) {
      return m.user_id === threadId;
    }) : [];
    if (!state.user) {
      box.innerHTML = '<p class="chat-empty">登录后就能和制作人实时聊天了。</p>';
    } else if (admin && !threadId) {
      box.innerHTML = '<p class="chat-empty">还没有用户发消息。用户点「联系制作人」后，会话会出现在这里。</p>';
    } else if (!msgs.length) {
      box.innerHTML = '<p class="chat-empty">' + (admin
        ? "这个用户还没发过消息，你可以先打个招呼。"
        : "有什么想法、问题或建议，直接发给制作人吧，实时送达。") + "</p>";
    } else {
      box.innerHTML = msgs.map(function (m) {
        var mine = state.user && m.sender_id === state.user.id;
        var time = m.created_at
          ? new Date(m.created_at).toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false })
          : "";
        var who = m.sender_role === "admin" ? "制作人" : "用户";
        var readMark = mine ? (m.is_read ? " · 已读" : " · 未读") : "";
        return '<div class="chat-bubble ' + (mine ? "mine" : "theirs") + '">' +
          esc(m.content) + "<small>" + who + " · " + esc(time) + readMark + "</small></div>";
      }).join("");
      box.scrollTop = box.scrollHeight;
    }
    if (state.chatOpen) markChatRead();
  }
  function sendChatMessage(content) {
    if (!state.user) { openAuth("login"); toast("先登录，再聊天。"); return; }
    var admin = isAdmin();
    var threadId = chatThreadUserId();
    if (admin && !threadId) { toast("先选择一个用户会话。"); return; }
    sb.from("support_messages").insert({
      user_id: threadId,
      sender_id: state.user.id,
      sender_role: admin ? "admin" : "user",
      content: content,
    }).then(function (res) {
      if (res.error) toast("发送失败：" + res.error.message);
      else loadSupabaseData();
    });
  }

  // ---------- 登录弹窗 ----------
  function openAuth(mode) {
    state.authMode = mode || "login";
    updateAuthUI();
    $("authModal").classList.remove("hidden");
    if (state.authMode === "setPassword") $("authPassword").focus();
    else $("authEmail").focus();
  }
  function closeAuth() { $("authModal").classList.add("hidden"); }
  function updateAuthUI() {
    var registering = state.authMode === "register";
    var settingPassword = state.authMode === "setPassword";
    $("authTitle").textContent = settingPassword ? "设置密码" : (registering ? "注册账号" : "登录");
    $("authSubmit").textContent = settingPassword ? "保存密码并登录" : (registering ? "注册" : "登录");
    $("authSwitch").textContent = registering ? "已有账号？登录" : "没有账号？注册";
    $("authSwitch").classList.toggle("hidden", settingPassword || (Boolean(config.INVITE_ONLY) && !registering));
    $("authEmailLabel").classList.toggle("hidden", settingPassword);
    $("authEmail").required = !settingPassword;
    $("authPassword").autocomplete = settingPassword ? "new-password" : "current-password";
    $("authHint").textContent = settingPassword
      ? "欢迎来到「日常生活」。请设置你的登录密码，保存后即可开始打卡。"
      : (config.INVITE_ONLY
        ? "当前为邀请制：请用制作人邀请的邮箱登录。收到邀请邮件后，按邮件链接设置密码再登录。"
        : "用邮箱注册即可开始打卡，数据实时同步到你的账号。");
    $("authError").classList.add("hidden");
  }

  function bindEvents() {
    $("authButton").addEventListener("click", function () {
      if (state.mode === "demo") { toast("演示模式无需登录，接入 Supabase 后这里是邮箱登录。"); return; }
      if (state.user) sb.auth.signOut();
      else openAuth("login");
    });
    $("authClose").addEventListener("click", closeAuth);
    $("authModal").addEventListener("click", function (e) {
      if (e.target === $("authModal")) closeAuth();
    });
    $("authSwitch").addEventListener("click", function () {
      state.authMode = state.authMode === "login" ? "register" : "login";
      updateAuthUI();
    });
    $("authForm").addEventListener("submit", function (e) {
      e.preventDefault();
      if (!sb) return;
      var email = $("authEmail").value.trim();
      var password = $("authPassword").value;
      var submit = $("authSubmit");
      submit.disabled = true;
      var op = state.authMode === "setPassword"
        ? sb.auth.updateUser({ password: password })
        : (state.authMode === "register"
          ? sb.auth.signUp({ email: email, password: password })
          : sb.auth.signInWithPassword({ email: email, password: password }));
      op.then(function (res) {
        submit.disabled = false;
        if (res.error) {
          var err = $("authError");
          err.textContent = res.error.message;
          err.classList.remove("hidden");
          return;
        }
        var wasSettingPassword = state.authMode === "setPassword";
        closeAuth();
        if (wasSettingPassword) {
          authLinkType = "";
          if (window.history && window.history.replaceState) {
            window.history.replaceState(null, "", window.location.pathname + window.location.search);
          }
          loadSupabaseData();
        }
        toast(wasSettingPassword
          ? "密码设置成功，欢迎来到「日常生活」。"
          : (state.authMode === "register"
            ? "注册成功，如需邮箱验证请查收邮件。"
            : "登录成功，欢迎回来。"));
      });
    });

    $("adminToggle").addEventListener("click", function () {
      state.showAdmin = !state.showAdmin;
      render();
      if (state.showAdmin && state.mode === "supabase") loadAdminData();
      if (state.showAdmin) $("adminPanel").scrollIntoView({ behavior: "smooth" });
    });
    $("adminRefresh").addEventListener("click", function () {
      if (state.mode === "demo") applyDemoData(demoLoad());
      else loadAdminData();
      toast("已刷新");
    });

    $("showCustomHabit").addEventListener("click", function () {
      $("customHabitForm").classList.toggle("hidden");
      $("customHabitName").focus();
    });
    $("customHabitForm").addEventListener("submit", function (e) {
      e.preventDefault();
      var name = $("customHabitName").value.trim();
      if (!name) return;
      addHabit(name, $("customHabitIcon").value, Number($("customHabitTarget").value) || 7);
      $("customHabitName").value = "";
      $("customHabitForm").classList.add("hidden");
    });

    $("recordSave").addEventListener("click", saveRecord);
    $("recordInput").addEventListener("keydown", function (e) {
      if (e.key === "Enter") saveRecord();
    });

    $("chatFab").addEventListener("click", function () {
      if (!state.user) { openAuth("login"); toast("先登录，再聊天。"); return; }
      state.chatOpen = !state.chatOpen;
      renderChat();
      if (state.chatOpen) $("chatInput").focus();
    });
    $("chatClose").addEventListener("click", function () {
      state.chatOpen = false;
      renderChat();
    });
    $("chatForm").addEventListener("submit", function (e) {
      e.preventDefault();
      var content = $("chatInput").value.trim();
      if (!content) return;
      $("chatInput").value = "";
      sendChatMessage(content);
    });

    $("announcementForm").addEventListener("submit", function (e) {
      e.preventDefault();
      var title = $("announcementTitle").value.trim();
      var body = $("announcementBody").value.trim();
      if (!title || !body) return;
      publishAnnouncement(title, body);
      $("announcementTitle").value = "";
      $("announcementBody").value = "";
    });
  }

  // ---------- 启动 ----------
  bindEvents();
  if (state.mode === "supabase") initSupabase();
  else initDemo();
})();
