import { KhairApi } from "./api.js";
import { APPOINTMENT_LABELS, birthdayDaysInMonth, birthdayFromParts, birthdayStampAward, calculateSale, formatBirthday, formatDateTime, formatMoney, generateTimeSlots, membershipInfo } from "./rules.js";
import { downloadAdminWorkbook } from "./excel-export.js";
import { findMembersByPhone, normalizePhoneSearch } from "./member-search.js";
import { buildMemberDetail } from "./member-detail.js";
import { summarizeRevenue } from "./revenue.js";
import { mountRevenueView } from "./revenue-view.js";
import { can, visibleViews, displayDataFor } from "./access-policy.js";
import { expiryNoticeView, memberRewardView } from "./reward-views.js";
import { quoteRewards, rewardStatus } from "./loyalty-v2.js";
import { normalizeRemarks } from "./member-remarks.js";
import { sortedActiveCatalog } from "./service-catalog.js";

let api;
let refreshRequest = 0;
const root = document.querySelector("#app");
const toastEl = document.querySelector("#toast");

const state = {
  session: null,
  profile: null,
  data: null,
  expiryNoticeRows: null,
  adminAccounts: [],
  revenueFilters: {},
  view: "dashboard",
  loading: false,
  loadFailed: false,
  modal: null,
  selectedMemberId: null,
  saleItems: []
};

boot();

async function boot() {
  try {
    if(window.KHAIR_CONFIG?.testingMode){
      if(!location.pathname.endsWith('/test/') && !location.pathname.endsWith('/test/index.html'))throw new Error('測試版只可在獨立測試網址使用。');
      api=await (await import('./testing-api.js')).createTestingApi();
    }else api = new KhairApi(window.KHAIR_CONFIG || {});
    if (!api.testingMode && "serviceWorker" in navigator) navigator.serviceWorker.register("./sw.js").catch(() => null);
    state.session = await api.getSession();
    if (state.session) {
      state.profile = await api.getProfile();
      if (!state.profile || state.profile.role !== "admin") {
        resetSession();
        await api.signOut();
      }
    }
    await refresh();
  } catch (error) {
    root.innerHTML = `<main class="auth-shell"><section class="card"><h1>暫時無法載入資料</h1><p>${esc(error.message)}</p><p class="muted">請勿清除網站資料。原有消費紀錄不會以示範資料覆蓋。</p></section></main>`;
  }
}

function resetSession() {
  refreshRequest++;
  Object.assign(state, {
    session: null,
    profile: null,
    data: null,
    expiryNoticeRows: null,
    adminAccounts: [],
    revenueFilters: {},
    view: "dashboard",
    loading: false,
    loadFailed: false,
    modal: null,
    selectedMemberId: null,
    saleItems: []
  });
}

async function refresh() {
  const profile = state.profile;
  if (!profile) { render(); return; }
  const request = ++refreshRequest;
  state.loading = true;
  render();
  try {
    const data = profile.role === "admin" ? displayDataFor(profile, await api.getAdminDashboard()) : await api.getMemberDashboard(profile.id);
    if (request !== refreshRequest) return;
    const expiryNoticeRows = api.backendMode ? await api.getExpiryNotices() : null;
    if (request !== refreshRequest) return;
    const adminAccounts = api.backendMode && !api.testingMode && can(profile, "admins.manage") ? await api.listAdmins() : [];
    if (request !== refreshRequest) return;
    Object.assign(state, { data, expiryNoticeRows, adminAccounts, loadFailed: false });
  } catch {
    if (request !== refreshRequest) return;
    const sessionExpired = api.backendMode && !(await api.getSession());
    if (request !== refreshRequest) return;
    if (sessionExpired) {
      resetSession();
      render();
      toast("登入已失效，請重新登入。", true);
      return;
    }
    state.loadFailed = true;
  }
  state.loading = false;
  render();
}

function render() {
  const view = state.profile ? (state.data ? renderApp() : renderDataRecovery()) : renderAuth();
  root.innerHTML = (api.testingMode ? `<aside class="test-banner"><strong>功能測試版・非正式營運</strong><br>只用虛構資料；資料僅存本裝置，不會同步。角色切換不驗證正式密碼，電話隱藏只供流程測試，並非安全保護。<br><a href="../">返回原有系統</a> · 切換角色請先登出。</aside>` : '') + view;
  bindForms();
}

function renderDataRecovery() {
  const status = state.loading
    ? `<p role="status">正在載入資料…</p>`
    : `<div role="alert"><h1>暫時無法載入資料</h1></div>`;
  return `<main class="auth-panel"><section class="auth-card">
    ${status}
    <div class="actions">
      <button class="button primary" data-action="refresh" ${state.loading ? "disabled" : ""}>重試載入</button>
      <button class="button ghost" data-action="logout">登出</button>
    </div>
  </section></main>`;
}

function renderAuth() {
  return `
    <main class="auth-shell">
      <section class="brand-panel">
        <div class="brand-lockup"><img class="brand-mark" src="assets/logo.png" alt="K.Hair Studio Logo"><span class="brand-name">K.Hair Studio</span></div>
        <div class="brand-copy">
          <p class="eyebrow">Member · Booking · Rewards</p>
          <h1>Your hair,<br>your moment.</h1>
          <p>預約、消費及電子印花，一個 App 輕鬆管理。星期一至日 11:00–21:00。</p>
        </div>
        <div class="brand-notes">${api.backendMode ? `<span>三款剪吹累積10次 · 9折</span><span>其他服務每滿HK$600 · 1印花</span><span>4印9折 · 8印85折</span>` : `<span>含服務單每滿 HK$600 · 1印花</span><span>4印花 · 全單9折</span><span>8印花 · 全單85折</span>`}</div>
      </section>
      <section class="auth-panel">
        <div class="auth-card">
          <p class="eyebrow">K.Hair Studio · Hong Kong</p>
          <h2>管理員登入</h2>
          <p class="muted">只供獲授權的 K.Hair Studio 管理員使用。會員由管理員在系統內新增，不設自行註冊。</p>
          ${loginForm()}
          ${api.demoMode ? `<div class="demo-note"><strong>管理員專用</strong><br>每次資料更新都會記錄登入者及時間。</div>` : ""}
        </div>
      </section>
    </main>`;
}

function loginForm() {
  if(api.testingMode)return `<form id="login-form"><label class="field"><span>選擇測試角色（毋須密碼）</span><select name="username">${['howood','sally','Admin135','Admin268','Admin567','Admin889','Admin233'].map(name=>`<option value="${name}">${name}</option>`).join('')}</select></label><p class="muted">內置剪吹9次、3個印花及7個印花會員。請勿輸入真實個人資料。</p><button class="button primary full" type="submit">進入功能測試</button></form>`;
  return `<form id="login-form">
    <label class="field"><span>登入名稱</span><input name="username" type="text" autocomplete="username" required autocapitalize="none" spellcheck="false"></label>
    <label class="field"><span>密碼</span><input name="password" type="password" autocomplete="current-password" required minlength="8"></label>
    <button class="button primary full" type="submit">登入 K.Hair Studio</button>
  </form>`;
}

function renderApp() {
  const admin = state.profile.role === "admin";
  const menuOpen = root.querySelector("#sidebar")?.classList?.contains("open");
  const nav = (admin ? [
    ["dashboard", "◫", "營運總覽"], ["appointments", "◷", "預約管理"], ["members", "◎", "會員管理"], ["sales", "$", "消費及印花"], ["revenue-details", "▥", "營業額明細"], ["settings", "⚙", "服務設定"], ["audit", "≡", "操作記錄"], ...(api.backendMode && !api.testingMode ? [["admins", "◎", "管理員管理"]] : [])
  ] : [
    ["dashboard", "⌂", "會員首頁"], ["book", "+", "立即預約"], ["appointments", "◷", "我的預約"], ["rewards", "✦", "電子印花"], ["profile", "◎", "會員資料"]
  ]).filter(([id]) => !admin || visibleViews(state.profile).includes(id));
  return `<div class="app-shell">
    <aside class="sidebar${menuOpen ? " open" : ""}" id="sidebar">
      <div class="brand-lockup"><img class="brand-mark" src="assets/logo.png" alt="K.Hair Studio Logo"><span class="brand-name">K.Hair</span></div>
      <nav class="nav-list">${nav.map(([id, icon, label]) => `<button class="nav-item ${state.view === id ? "active" : ""}" data-view="${id}"><span class="nav-icon">${icon}</span>${label}</button>`).join("")}</nav>
      <div class="sidebar-user"><strong>${esc(state.profile.name)}</strong><span>登入：${esc(state.profile.username || state.profile.email || "管理員")}</span><button data-action="logout">登出</button></div>
    </aside>
    <main class="main">
      <header class="topbar">
        <div><p class="eyebrow">${admin ? "K.Hair Admin" : "K.Hair Member"}</p><h1>${viewTitle()}</h1><p class="muted">${todayText()}</p></div>
        <div class="topbar-actions"><button class="icon-button mobile-menu" data-action="toggle-menu">☰</button>${can(state.profile,"export") ? `<button class="button ghost" data-action="export-data"><span>${state.view === "revenue-details" ? "匯出完整 Excel" : "匯出 Excel"}</span>↓</button>` : ""}<button class="button ghost" data-action="refresh" ${state.loading ? "disabled" : ""}><span>同步資料</span>↻</button></div>
      </header>
      ${!state.loading && state.loadFailed ? `<p class="card" role="alert">暫時未能同步。正顯示上次成功載入嘅資料，請再試同步。</p>` : ""}
      ${state.loading ? `<div class="card"><p class="muted">正在載入資料…</p></div>` : admin ? renderAdminView() : renderMemberView()}
    </main>
    ${state.modal ? renderModal() : ""}
  </div>`;
}

function viewTitle() {
  if(state.view==="admins")return "管理員管理";
  const map = { dashboard: "今日狀況", book: "預約服務", appointments: state.profile.role === "admin" ? "預約管理" : "我的預約", rewards: "電子印花", profile: "會員資料", members: "會員管理", "member-detail": "會員資料", sales: "消費及印花", "revenue-details": "營業額明細", settings: "服務設定", audit: "操作記錄" };
  return map[state.view] || "K.Hair Studio";
}

function renderMemberView() {
  if (state.view === "book") return renderBooking();
  if (state.view === "appointments") return renderMemberAppointments();
  if (state.view === "rewards") return renderRewards();
  if (state.view === "profile") return renderProfile();
  return renderMemberDashboard();
}

function renderMemberDashboard() {
  const upcoming = (state.data.appointments || []).filter(item => ["pending", "confirmed"].includes(item.status) && new Date(item.start_at) >= new Date()).sort((a,b) => new Date(a.start_at)-new Date(b.start_at));
  const next = upcoming[0];
  return `<div class="grid">
    <section class="hero-card card">
      <p class="eyebrow">Hello, ${esc(state.profile.name)}</p>
      <h2>${next ? `下一次靚髮時刻<br>${formatDateTime(next.start_at)}` : "準備好轉換<br>全新造型？"}</h2>
      <p>${next ? `${serviceName(next.service_id)} · ${stylistName(next.stylist_id)} · ${APPOINTMENT_LABELS[next.status]}` : "選擇喜愛服務及髮型師，30秒完成預約。"}</p>
      <button class="button gold" data-view="book">${next ? "再預約" : "立即預約"}</button>
    </section>
    ${stampCard()}
    <div class="grid cols-2">
      <section class="card"><div class="card-head"><h3>近期預約</h3><button class="text-button" data-view="appointments">查看全部</button></div>${appointmentList(upcoming.slice(0,3), false)}</section>
      <section class="card"><div class="card-head"><h3>最近消費</h3><span class="muted small">按實收金額計印花</span></div>${saleList((state.data.sales || []).slice(0,3))}</section>
    </div>
  </div>`;
}

function stampCard() {
  const balance = Number(state.data.balance || 0);
  const display = Math.min(balance, 8);
  const nextTier = balance < 4 ? 4 : 8;
  const remaining = Math.max(0, nextTier - balance);
  return `<section class="card stamp-card">
    <div class="card-head"><div><p class="eyebrow">Stamp Wallet</p><h2>${balance} 個電子印花</h2></div><strong>${balance >= 8 ? "可享85折" : balance >= 4 ? "可享9折" : `尚欠${remaining}個`}</strong></div>
    <div class="stamp-row">${Array.from({length:8}, (_,i) => `<div class="stamp ${i < display ? "filled" : ""}">${i < display ? "K" : i+1}</div>`).join("")}</div>
    <div class="progress-track"><div class="progress-bar" style="width:${Math.min(100, balance / nextTier * 100)}%"></div></div>
    <p class="muted small">有做服務才計印花：使用印花優惠前每滿 HK$600 得1印（產品按會員95折價計），新印花即時可用於同一張單。4印9折、8印85折；淨產品消費不適用印花。</p>
  </section>`;
}

function renderBooking() {
  const services = activeCatalogItems().filter(item => item.kind === "service");
  const first = services[0];
  return `<section class="card">
    <div class="card-head"><div><p class="eyebrow">New Appointment</p><h2>選擇預約資料</h2></div><span class="badge pending">預約後待確認</span></div>
    <form id="booking-form" class="form-grid">
      <label class="field"><span>服務</span><select name="serviceId" id="booking-service" required>${services.map(item => `<option value="${item.id}" data-duration="${item.duration_minutes}">${esc(item.name)} · ${formatMoney(item.price)} · ${item.duration_minutes}分鐘</option>`).join("")}</select></label>
      <label class="field"><span>髮型師</span><select name="stylistId" required>${state.data.stylists.map(item => `<option value="${item.id}">${esc(item.name)}</option>`).join("")}</select></label>
      <label class="field"><span>日期</span><input name="date" type="date" required min="${localDate(new Date())}"></label>
      <label class="field"><span>開始時間</span><select name="time" id="booking-time" required>${generateTimeSlots(first?.duration_minutes).map(time => `<option>${time}</option>`).join("")}</select></label>
      <label class="field span-2"><span>備註（選填）</span><textarea name="note" placeholder="例如想修薄少少、對染髮劑敏感等"></textarea></label>
      <div class="span-2"><button class="button primary" type="submit">提交預約</button></div>
    </form>
  </section>`;
}

function renderMemberAppointments() {
  return `<section class="card"><div class="card-head"><h2>全部預約</h2><button class="button small" data-view="book">＋ 新預約</button></div>${appointmentList(state.data.appointments || [], true)}</section>`;
}

function renderRewards() {
  return `<div class="grid">${stampCard()}<section class="card"><div class="card-head"><h2>印花明細</h2><span class="muted small">所有變動均可追查</span></div>${stampLedgerList(state.data.stamps || [])}</section></div>`;
}

function renderProfile() {
  const membership = membershipInfo(state.profile);
  return `<div class="grid cols-2"><section class="card"><p class="eyebrow">Member Profile</p><h2>${esc(state.profile.name)}</h2><div class="list">
    ${profileRow("電郵", state.profile.email)}${profileRow("電話", state.profile.phone || "—")}${profileRow("生日（月日）", formatBirthday(state.profile.birthday))}${profileRow("入會年份", membership.joinedYear ?? "未記錄")}${profileRow("會員年資", membership.label)}${profileRow("介紹編號", state.profile.referral_code || "—")}
  </div></section><section class="card"><h2>會員優惠</h2><div class="list">${profileRow("髮型產品", "會員95折")}${profileRow("生日月份", "消費額外1印花")}${profileRow("介紹朋友", "首次消費含服務且實收滿$600：介紹人獲1印花；否則指定剪吹獲1次剪吹次數；淨產品無獎賞")}</div></section></div>`;
}

function renderAdminView() {
  if (!can(state.profile, state.view === "member-detail" ? "members" : state.view)) return `<section class="card"><p>你沒有此頁面權限。</p></section>`;
  if (state.view === "appointments") return renderAdminAppointments();
  if (state.view === "member-detail") return renderMemberDetail();
  if (state.view === "members") return renderMembers();
  if (state.view === "sales") return renderSales();
  if (state.view === "revenue-details") return `<div id="revenue-report"></div>`;
  if (state.view === "settings") return renderSettings();
  if (state.view === "audit") return renderAuditLog();
  if (state.view === "admins") return renderAdmins();
  return renderAdminDashboard();
}

function renderAdminDashboard() {
  const today = localDate(new Date());
  const todayAppointments = state.data.appointments.filter(item => localDate(new Date(item.start_at)) === today);
  const pending = state.data.appointments.filter(item => item.status === "pending");
  const members = state.data.profiles.filter(item => item.role === "member");
  const expiry = expiryNoticeView(members, state.data.rewardWallets, new Date(), {showEmpty:true,canSeePhone:can(state.profile,"phone.read"),noticeRows:state.expiryNoticeRows});
  if (!can(state.profile,"revenue")) return `<div class="grid">${expiry}<div class="grid cols-2"><section class="card"><div class="card-head"><h2>待確認預約</h2></div>${adminAppointmentList(pending)}</section><section class="card"><div class="card-head"><h2>今日行程</h2><span>11:00–21:00</span></div>${adminAppointmentList(todayAppointments.sort((a,b)=>new Date(a.start_at)-new Date(b.start_at)))}</section></div></div>`;
  const revenue = summarizeRevenue(state.data.sales);
  return `<div class="grid">
    ${api.backendMode && !api.testingMode && can(state.profile,"migration") && !members.length ? `<section class="card"><h2>先匯入原有資料</h2><p>請在原本有會員及消費資料的裝置操作；匯入前先下載完整備份。此程序不會刪除本機原資料。</p><button class="button" data-action="import-local-data">匯入原本裝置資料</button></section>` : ""}
    ${expiry}
    <div class="grid cols-3">
      ${statCard("今日營業額", formatMoney(revenue.todayRevenue), "按已完成消費的實收金額")}
      ${statCard("本月營業額", formatMoney(revenue.currentRevenue), `${revenue.currentMonth} · 香港時間`)}
      ${statCard("上月營業額", formatMoney(revenue.previousRevenue), `${revenue.previousMonth} · 香港時間`)}
      ${statCard("今日預約", todayAppointments.length, `${pending.length} 個待確認`)}
      ${statCard("會員人數", members.length, "有效會員帳戶")}
      ${statCard("本月消費", revenue.currentCount, "完成交易宗數")}
    </div>
    <div class="grid cols-2">
      <section class="card"><div class="card-head"><h2>待確認預約</h2><button class="text-button" data-view="appointments">管理全部</button></div>${adminAppointmentList(pending.slice(0,5))}</section>
      <section class="card"><div class="card-head"><h2>今日行程</h2><span class="muted small">11:00–21:00</span></div>${adminAppointmentList(todayAppointments.sort((a,b)=>new Date(a.start_at)-new Date(b.start_at)))}</section>
    </div>
    <section class="card"><div class="card-head"><div><h2>歷月營業額</h2><p class="muted small">按實收金額統計，月份轉換不會清除過往消費。</p></div>${can(state.profile,"revenue-details") ? `<button class="button small" data-view="revenue-details">營業額明細</button>` : `<button class="button ghost small" data-action="export-data">匯出 Excel</button>`}</div>
      <div class="table-wrap"><table><thead><tr><th>月份（香港）</th><th>消費宗數</th><th>營業額</th></tr></thead><tbody>${revenue.months.map(item => `<tr><td>${can(state.profile,"revenue-details") ? `<button class="text-button" data-view="revenue-details" data-month="${item.month}">${item.month} ›</button>` : item.month}</td><td>${item.count}</td><td>${formatMoney(item.revenue)}</td></tr>`).join("")}</tbody><tfoot><tr><th>歷來總營業額</th><td></td><th>${formatMoney(revenue.totalRevenue)}</th></tr></tfoot></table></div>
      ${api.demoMode ? `<p class="demo-note">目前資料只保存在此瀏覽器／裝置，未接駁雲端備份。請定期匯出 Excel；清除網站資料或更換裝置可能令紀錄無法取回。</p>` : ""}
    </section>
  </div>`;
}

function renderAdminAppointments() {
  return `<section class="card"><div class="card-head"><h2>預約清單</h2><div class="actions"><div class="segmented"><button class="active">全部</button></div><button class="button small" data-action="new-appointment">＋ 新增預約</button></div></div>${adminAppointmentTable(state.data.appointments)}</section>`;
}

function renderMembers() {
  const members = state.data.profiles.filter(item => item.role === "member");
  return `${expiryNoticeView(members, state.data.rewardWallets,new Date(),{canSeePhone:can(state.profile,"phone.read"),noticeRows:state.expiryNoticeRows})}<section class="card"><div class="card-head"><h2>會員名單</h2><div class="actions"><span class="muted">${members.length} 位會員</span><button class="button small" data-action="new-member">＋ 新增會員</button></div></div>
    <div class="filter-bar"><input id="member-search" placeholder="🔍 搜尋電話、姓名或電郵"></div>
    <div class="table-wrap"><table><thead><tr><th>會員</th>${can(state.profile,"phone.read") ? "<th>電話</th>" : ""}<th>生日（月日）</th><th>入會年份</th><th>會員年資</th><th>印花</th><th>介紹編號</th><th>操作</th></tr></thead><tbody id="member-table-body">${members.map(memberRow).join("")}</tbody></table></div>
  </section>`;
}

function renderMemberDetail() {
  const detail = buildMemberDetail(state.data, state.selectedMemberId);
  if (!detail) return `<section class="card"><button class="text-button" data-view="members">← 返回會員名單</button>${empty("找不到此會員資料")}</section>`;
  const { member, appointments, sales, stamps, balance, totalSpend, referrer, referredMembers, rewardedReferralCount, referralStampCount, referralHairCount } = detail;
  const membership = membershipInfo(member);
  const referralNames = referredMembers.length ? referredMembers.map(item => item.name).join("、") : "未有介紹會員";
  return `<div class="grid member-detail-page">
    <section class="card member-profile-hero">
      <button class="text-button member-back" data-view="members">← 返回會員名單</button>
      <div class="member-profile-heading">
        <div><p class="eyebrow">Member Profile</p><h2>${esc(member.name)}</h2><p class="muted">${can(state.profile,"phone.read") ? `${esc(member.phone || "未有電話")} · ` : ""}${esc(member.email || "未有電郵")}</p></div>
        <div class="actions member-profile-actions"><button class="button gold" data-action="sale-member" data-member="${esc(member.id)}">＋ 新增消費</button><button class="button ghost" data-action="stamps-member" data-member="${esc(member.id)}">調整印花</button></div>
      </div>
    </section>
    ${memberRewardView(member, state.data.rewardWallets?.[member.id])}
    ${api.backendMode && !state.data.rewardWallets?.[member.id] && can(state.profile,"members.joined-date") ? `<section class="card"><button class="button" data-action="review-rewards" data-member="${esc(member.id)}">核對入會日期及新制起始紀錄</button></section>` : ""}
    <div class="grid cols-4">
      ${statCard("現有印花", memberBalance(member.id), state.data.rewardWallets?.[member.id] ? "本輪累積進度；可用優惠另列" : member.import_opening ? "原表紀錄；可用優惠待核對" : balance >= 8 ? "可享85折" : balance >= 4 ? "可享9折" : `尚欠${Math.max(0, 4 - balance)}個享9折`)}
      ${statCard("累積消費", formatMoney(totalSpend), `${sales.length} 宗消費紀錄`)}
      ${statCard("預約紀錄", appointments.length, "包括待確認及已完成")}
      ${statCard("介紹會員", referredMembers.length, `${rewardedReferralCount} 位已獲介紹獎賞`)}
    </div>
    <div class="grid cols-2">
      <section class="card"><div class="card-head"><h2>基本資料</h2><span class="badge active">有效會員</span></div><div class="list">
        ${profileRow("姓名", member.name)}${can(state.profile,"phone.read") ? profileRow("電話", member.phone || "—") : ""}${profileRow("電郵", member.email || "—")}${profileRow("生日（月日）", formatBirthday(member.birthday))}${profileRow("會員編號", member.referral_code || "—")}${profileRow("入會日期", membership.joinedDate || "未記錄")}${profileRow("入會年份", membership.joinedYear ?? "未記錄")}${profileRow("會員年資", membership.label)}
      </div><p class="muted small">年資按已記錄的入會日期及香港日期自動計算已滿年、月；未有日期不會估算。</p></section>
      <section class="card"><div class="card-head"><h2>介紹紀錄</h2></div><div class="list">
        ${profileRow("介紹人", referrer ? `${referrer.name}${can(state.profile,"phone.read") ? ` · ${referrer.phone || "未有電話"}` : ""}` : "沒有介紹人")}${profileRow("已介紹會員人數", String(referredMembers.length))}${profileRow("已獲介紹印花", String(referralStampCount))}${profileRow("已獲介紹剪吹次數", String(referralHairCount))}${profileRow("已介紹會員", referralNames)}
      </div></section>
    </div>
    <div class="grid cols-2">
      <section class="card"><div class="card-head"><h2>消費紀錄</h2><button class="button small" data-action="sale-member" data-member="${esc(member.id)}">＋ 新增消費</button></div>${memberSaleHistory(sales)}</section>
      <section class="card"><div class="card-head"><h2>預約紀錄</h2><span class="muted small">共 ${appointments.length} 項</span></div>${appointmentList(appointments, false)}</section>
    </div>
    <section class="card"><div class="card-head"><h2>印花紀錄</h2><button class="button ghost small" data-action="stamps-member" data-member="${esc(member.id)}">調整印花</button></div>${stampLedgerList(stamps)}</section>
    <section class="card member-remarks"><div class="card-head"><h2>備註 Remark</h2>${api.backendMode && can(state.profile,"members.remarks") ? `<button class="button ghost small" data-action="edit-member-remarks" data-member="${esc(member.id)}">＋ 新增備註</button>` : ""}</div>${normalizeRemarks(member.remarks).length ? `<ul class="remark-list">${normalizeRemarks(member.remarks).map((line,index)=>`<li><span>${esc(line)}</span>${api.backendMode && can(state.profile,"members.remarks") ? `<button class="button ghost small" data-action="delete-member-remark" data-member="${esc(member.id)}" data-index="${index}">刪除</button>` : ""}</li>`).join("")}</ul>` : ""}</section>
  </div>`;
}

function renderSales() {
  return `<div class="grid cols-2">
    <section class="card"><div class="card-head"><h2>完成消費</h2><button class="button small" data-action="new-sale">＋ 新增消費</button></div>${saleList(state.data.sales.slice(0,10), true)}</section>
    <section class="card"><div class="card-head"><h2>最近印花變動</h2><button class="button ghost small" data-action="adjust-stamps">調整印花</button></div>${stampLedgerList(state.data.stamps.slice(0,12), true)}</section>
  </div>`;
}

function renderSettings() {
  if (!can(state.profile,"settings")) return `<section class="card">你沒有此頁面權限。</section>`;
  const catalog = activeCatalogItems();
  const stylists = activeStylistItems();
  const assistants = activeAssistantItems();
  return `<div class="grid cols-2">
    <section class="card"><div class="card-head"><h2>服務及產品</h2><button class="button small" data-action="new-catalog-item">＋ 新增項目</button></div><p class="muted small">舊服務只停用，不刪除過往消費。新價目時長暫沿用原有分類設定（漂染沿用染髮），可按需要修改。</p>${catalog.length ? `<div class="list">${catalog.map(item => `<div class="list-item"><div class="list-item-main"><strong>${esc(item.name)}</strong><span>${item.kind === "product" ? "髮型產品" : `${item.duration_minutes}分鐘`}</span></div><div class="list-item-side"><strong>${formatMoney(item.price)}</strong><div class="actions catalog-actions"><button class="button ghost small" data-action="edit-catalog-item" data-id="${esc(item.id)}">修改</button><button class="button ghost small catalog-delete" data-action="delete-catalog-item" data-id="${esc(item.id)}">刪除</button></div></div></div>`).join("")}</div>` : empty("暫時未有服務或產品")}</section>
    <section class="card"><div class="card-head"><div><h2>髮型師</h2><span class="muted small">預約及消費跟進人員</span></div><button class="button small" data-action="new-stylist">＋ 新增髮型師</button></div>${stylists.length ? `<div class="list">${stylists.map(item => `<div class="list-item"><div class="list-item-main"><strong>${esc(item.name)}</strong><span>服務中</span></div><div class="list-item-side"><span class="badge active">服務中</span><div class="actions catalog-actions"><button class="button ghost small catalog-delete" data-action="delete-stylist" data-id="${esc(item.id)}">刪除</button></div></div></div>`).join("")}</div>` : empty("暫時未有髮型師")}</section>
    <section class="card"><div class="card-head"><div><h2>髮型助理</h2><span class="muted small">消費跟進時可選填</span></div><button class="button small" data-action="new-assistant">＋ 新增髮型助理</button></div>${assistants.length ? `<div class="list">${assistants.map(item => `<div class="list-item"><div class="list-item-main"><strong>${esc(item.name)}</strong><span>服務中</span></div><div class="list-item-side"><span class="badge active">服務中</span><div class="actions catalog-actions"><button class="button ghost small catalog-delete" data-action="delete-assistant" data-id="${esc(item.id)}">刪除</button></div></div></div>`).join("")}</div>` : empty("暫時未有髮型助理")}</section>
  </div>`;
}

function renderAdmins() {
  if(!api.backendMode || api.testingMode || !can(state.profile,"admins.manage"))return `<section class="card">你沒有此頁面權限。</section>`;
  const active=state.adminAccounts.filter(a=>a.active),inactive=state.adminAccounts.filter(a=>!a.active);
  return `<div class="grid"><section class="card"><div class="card-head"><h2>管理員帳戶</h2><button class="button" data-action="new-admin">＋ 新增管理員</button></div>
    <p class="muted">只有 Howood 可以新增或刪減管理員。新帳戶為一般管理員，不可查看會員電話、營業額、服務設定或操作記錄。</p>
    <div class="list">${active.map(a=>`<div class="list-item"><div class="list-item-main"><strong>${esc(a.name)}</strong><span>登入名稱：${esc(a.username)}</span></div><div class="list-item-side">${a.username==="howood" ? `<span class="badge active">主帳戶・不可刪除</span>` : `<button class="button ghost small" data-action="delete-admin" data-id="${esc(a.id)}">刪除管理員</button>`}</div></div>`).join("")}</div>
    <p class="muted small">刪除會停用帳戶並撤銷登入，過往消費與操作紀錄保留；密碼不會在此顯示。</p></section>
    ${inactive.length ? `<section class="card"><h2>已停用帳戶</h2><div class="list">${inactive.map(a=>`<div class="list-item"><strong>${esc(a.name)} · ${esc(a.username)}</strong><span>已停用</span></div>`).join("")}</div></section>` : ""}</div>`;
}

function adminModal() {
  if(api.testingMode || !can(state.profile,"admins.manage"))return "";
  const account=state.adminAccounts.find(a=>a.id===state.modal.adminId);
  const deleting=state.modal.type==="admin-delete";
  return `<div class="modal-backdrop"><section class="modal"><div class="modal-head"><h2>${deleting ? "刪除管理員" : "新增管理員"}</h2><button class="icon-button" data-action="close-modal">×</button></div>${deleting ? `
    <p>確認停用 ${esc(account?.name)}（${esc(account?.username)}）？該帳戶將無法登入，過往操作紀錄不會刪除。</p><div class="actions"><button class="button ghost" data-action="close-modal">取消</button><button class="button danger" data-action="confirm-delete-admin" data-id="${esc(account?.id)}">確認停用</button></div>` : `
    <form id="admin-form" class="form-grid"><label class="field span-2"><span>管理員名稱</span><input name="name" maxlength="80" required autocomplete="off"></label>
    <label class="field span-2"><span>登入名稱</span><input name="username" pattern="[A-Za-z][A-Za-z0-9_\\x2d]{2,31}" minlength="3" maxlength="32" required autocapitalize="none" autocomplete="off"><small>3–32個英文字母、數字、_ 或 -；以英文字母開頭，不分大小寫。</small></label>
    <label class="field span-2"><span>登入密碼（至少8個字元）</span><input name="password" type="password" minlength="8" maxlength="128" required autocomplete="new-password"></label>
    <p class="muted small span-2">權限：一般管理員。密碼只會以安全雜湊儲存，請另行告知該管理員。</p><button class="button primary span-2" type="submit">建立管理員</button></form>`}</section></div>`;
}

function renderAuditLog() {
  if (!can(state.profile,"audit")) return `<section class="card">你沒有此頁面權限。</section>`;
  const items = state.data.auditLog || [];
  if (!items.length) return `<section class="card"><div class="card-head"><div><h2>操作記錄</h2><p class="muted small">資料更新後會自動記錄登入者、時間及內容。</p></div></div>${empty("暫時未有操作記錄")}</section>`;
  return `<section class="card"><div class="card-head"><div><h2>操作記錄</h2><p class="muted small">記錄新增會員、預約、項目、消費、印花及狀態更改。</p></div><span class="muted">${items.length} 項記錄</span></div>
    <div class="table-wrap"><table><thead><tr><th>時間</th><th>登入者</th><th>操作</th><th>內容</th></tr></thead><tbody>${items.map(item => `<tr><td>${formatDateTime(item.created_at)}</td><td><strong>${esc(item.actor_username || item.actor_name || "管理員")}</strong></td><td>${esc(item.action_label || item.action)}</td><td>${esc(item.summary || "—")}</td></tr>`).join("")}</tbody></table></div>
  </section>`;
}

function renderModal() {
  if(["member-remarks","member-remark-delete"].includes(state.modal.type))return memberRemarksModal();
  if (["admin-new","admin-delete"].includes(state.modal.type)) return adminModal();
  if (state.modal.type === "legacy-import") return legacyImportModal();
  if (state.modal.type === "reward-opening") return rewardOpeningModal();
  if (state.modal.type === "member") return memberModal();
  if (state.modal.type === "appointment") return appointmentModal();
  if (state.modal.type === "catalog") return catalogModal();
  if (state.modal.type === "catalog-delete") return catalogDeleteModal();
  if (state.modal.type === "stylist") return stylistModal();
  if (state.modal.type === "stylist-delete") return stylistDeleteModal();
  if (state.modal.type === "assistant") return assistantModal();
  if (state.modal.type === "assistant-delete") return assistantDeleteModal();
  if (state.modal.type === "sale") return saleModal();
  if (state.modal.type === "stamps") return stampModal();
  return "";
}

function legacyImportModal(){
  return `<div class="modal-backdrop"><section class="modal"><div class="modal-head"><h2>匯入原本裝置資料</h2><button class="icon-button" data-action="close-modal">×</button></div><p>只會匯入此瀏覽器原有的會員、消費、印花、預約等紀錄。若其他裝置另有資料，請先核對，唔好混合覆蓋。</p><button class="button ghost" data-action="backup-local-data">1. 下載完整JSON備份</button><form id="legacy-import-form"><label class="field"><span><input name="confirmed" type="checkbox" required> 我已確認備份已儲存，並選擇此裝置作匯入來源</span></label><button class="button primary" type="submit" ${state.modal.backupDigest ? "" : "disabled"}>2. 傳送至已連接後端</button></form></section></div>`;
}

function rewardOpeningModal(){
  const member=state.data.profiles.find(m=>m.id===state.modal.memberId),membership=membershipInfo(member);
  if(!member)return "";
  const opening=member.import_opening || {};
  const field=(name,label,max)=>`<label class="field"><span>${label}</span><input type="number" name="${name}" required min="0" max="${max}" step="1" value="${esc(name==="stampProgress" ? opening.stamps ?? "" : name==="hairVisits" ? opening.hairVisits ?? "" : "")}" placeholder="請核對後填寫，包括0"></label>`;
  return `<div class="modal-backdrop"><section class="modal wide"><div class="modal-head"><h2>核對 ${esc(member.name)} 的新制起始紀錄</h2><button class="icon-button" data-action="close-modal">×</button></div><p class="demo-note">原有印花帳簿合計 ${memberBalance(member.id)} 個。以下不會自動推算舊優惠是否已用；請按實際紀錄填寫，歷史消費不會重算。</p><form id="reward-opening-form" class="form-grid"><label class="field"><span>實際入會日期（請核對）</span><input name="joinedDate" type="date" required max="${localDate(new Date())}" value="${esc(membership.joinedDate || "")}"></label>${field("stampProgress","本輪已累積印花（0–7）",7)}${field("hairVisits","三款剪吹已累積次數（0–9）",9)}${field("stamp4Coupons","尚未使用的4印9折優惠張數",50)}${field("stamp8Coupons","尚未使用的8印85折優惠張數",50)}${field("hairCoupons","尚未使用的剪吹10次9折優惠張數",50)}<label class="field span-2"><span>核對依據／原因</span><textarea name="reason" required></textarea></label><label class="field span-2"><span><input name="confirmed" type="checkbox" required> 已核對日期、次數及未用優惠，確認一次性建立起始紀錄</span></label><button class="button primary span-2" type="submit">確認及保存核對紀錄</button></form></section></div>`;
}

function appointmentModal() {
  state.modal.requestId ||= crypto.randomUUID();
  const services = activeCatalogItems().filter(item => item.kind === "service");
  const firstService = services[0];
  return `<div class="modal-backdrop"><section class="modal"><div class="modal-head"><div><p class="eyebrow">Admin Appointment</p><h2>新增預約</h2></div><button class="icon-button" data-action="close-modal">×</button></div>
    <form id="appointment-form" class="form-grid">
      <input type="hidden" name="requestId" value="${esc(state.modal.requestId)}">
      ${api.backendMode ? `<label class="field span-2"><span>客人類型</span><select name="customerType" id="appointment-customer-type"><option value="existing">已有會員</option><option value="new">新客人（預約時自動入會）</option></select></label>` : ""}
      <fieldset id="appointment-existing-customer" class="span-2" style="border:0;padding:0;margin:0;min-width:0">${memberPhoneLookup({ name: "memberId", inputId: "appointment-member-phone", label: "會員（輸入電話搜尋）", required: true })}</fieldset>
      ${api.backendMode ? `<fieldset id="appointment-new-customer" class="span-2" style="border:0;padding:0;margin:0;min-width:0" hidden disabled><div class="form-grid">
        <p class="muted span-2">提交時同時建立會員及預約，入會日期為今天；如電話已登記，請改用已有會員搜尋。</p>
        <label class="field"><span>新客人姓名</span><input name="newName" required maxlength="80" autocomplete="off"></label>
        <label class="field"><span>新客人電話</span><input name="newPhone" type="tel" inputmode="tel" required maxlength="20" placeholder="香港8位電話" autocomplete="off"></label>
        <label class="field"><span>電郵（選填）</span><input name="newEmail" type="email" maxlength="254" autocomplete="off"></label>
        ${memberPhoneLookup({name:"referrerId",inputId:"appointment-referrer-phone",label:"介紹人（選填，輸入電話搜尋）"})}
        <div class="field"><span>生日（選填，可只填月份）</span><div class="birthday-fields"><select name="birthdayMonth" id="member-birthday-month" aria-label="生日月份"><option value="">月份</option>${Array.from({length:12},(_,i)=>`<option value="${i+1}">${i+1}月</option>`).join("")}</select><select name="birthdayDay" id="member-birthday-day" aria-label="生日日期（選填）" disabled>${birthdayDayOptions("")}</select></div></div>
      </div></fieldset>` : ""}
      <label class="field"><span>服務</span><select name="serviceId" id="appointment-service" required>${services.map(item => `<option value="${item.id}" data-duration="${item.duration_minutes}">${esc(item.name)} · ${formatMoney(item.price)}</option>`).join("")}</select></label>
      <label class="field"><span>髮型師</span><select name="stylistId" required>${activeStylistItems().map(item => `<option value="${item.id}">${esc(item.name)}</option>`).join("")}</select></label>
      <label class="field"><span>日期</span><input name="date" type="date" required min="${localDate(new Date())}"></label>
      <label class="field"><span>開始時間</span><select name="time" id="appointment-time" required>${generateTimeSlots(firstService?.duration_minutes).map(time => `<option>${time}</option>`).join("")}</select></label>
      <label class="field"><span>狀態</span><select name="status"><option value="confirmed">已確認</option><option value="pending">待確認</option></select></label>
      <label class="field span-2"><span>備註（選填）</span><textarea name="note" placeholder="例如：客人要求、敏感事項"></textarea></label>
      <button class="button primary full span-2" type="submit" ${services.length && activeStylistItems().length ? "" : "disabled"}>建立預約</button>
    </form>
  </section></div>`;
}

function catalogModal() {
  const item = state.modal.catalogId ? state.data.catalog.find(row => row.id === state.modal.catalogId && row.active !== false) : null;
  const editing = Boolean(item);
  const kind = item?.kind || "service";
  const duration = Number(item?.duration_minutes || 60);
  return `<div class="modal-backdrop"><section class="modal"><div class="modal-head"><div><p class="eyebrow">Service & Product</p><h2>${editing ? "修改項目" : "新增項目"}</h2></div><button class="icon-button" data-action="close-modal">×</button></div>
    <form id="catalog-form" class="form-grid">
      <input type="hidden" name="catalogId" value="${esc(item?.id || "")}">
      <label class="field"><span>類型</span><select name="kind" id="catalog-kind"><option value="service" ${kind === "service" ? "selected" : ""}>服務</option><option value="product" ${kind === "product" ? "selected" : ""}>產品</option></select></label>
      <label class="field"><span>名稱</span><input name="name" required maxlength="80" placeholder="例如：挑染" value="${esc(item?.name || "")}"></label>
      <label class="field"><span>價格（HK$）</span><input name="price" type="number" min="0" step="1" required placeholder="0" value="${esc(item?.price ?? "")}"></label>
      <label class="field"><span>所需時間</span><select name="durationMinutes" id="catalog-duration" ${kind === "product" ? "disabled" : ""}>${[30,60,90,120,150,180].map(value => `<option value="${value}" ${duration === value ? "selected" : ""}>${value}分鐘</option>`).join("")}</select></label>
      <button class="button primary full span-2" type="submit">${editing ? "儲存修改" : "新增至項目清單"}</button>
    </form>
  </section></div>`;
}

function catalogDeleteModal() {
  const item = state.data.catalog.find(row => row.id === state.modal.catalogId && row.active !== false);
  if (!item) return "";
  return `<div class="modal-backdrop"><section class="modal confirmation-modal"><div class="modal-head"><div><p class="eyebrow">Delete Item</p><h2>刪除「${esc(item.name)}」？</h2></div><button class="icon-button" data-action="close-modal">×</button></div>
    <p class="muted">刪除後，此項目不會再出現在新預約或新消費選單；過往紀錄仍會保留。</p>
    <div class="confirmation-actions"><button class="button ghost" type="button" data-action="close-modal">取消</button><button class="button danger" type="button" data-action="confirm-delete-catalog" data-id="${esc(item.id)}">確認刪除</button></div>
  </section></div>`;
}

function stylistModal() {
  return `<div class="modal-backdrop"><section class="modal confirmation-modal"><div class="modal-head"><div><p class="eyebrow">Hair Stylist</p><h2>新增髮型師</h2></div><button class="icon-button" data-action="close-modal">×</button></div>
    <form id="stylist-form">
      <label class="field"><span>髮型師名稱</span><input name="name" required maxlength="80" autocomplete="off" placeholder="例如：Stylist May"></label>
      <button class="button primary full" type="submit">加入髮型師名單</button>
    </form>
  </section></div>`;
}

function stylistDeleteModal() {
  const item = state.data.stylists.find(row => row.id === state.modal.stylistId && row.active !== false);
  if (!item) return "";
  return `<div class="modal-backdrop"><section class="modal confirmation-modal"><div class="modal-head"><div><p class="eyebrow">Remove Stylist</p><h2>刪除「${esc(item.name)}」？</h2></div><button class="icon-button" data-action="close-modal">×</button></div>
    <p class="muted">刪除後，此髮型師不會再出現在新預約選單；過往預約仍會保留其名稱。</p>
    <div class="confirmation-actions"><button class="button ghost" type="button" data-action="close-modal">取消</button><button class="button danger" type="button" data-action="confirm-delete-stylist" data-id="${esc(item.id)}">確認刪除</button></div>
  </section></div>`;
}

function assistantModal() {
  return `<div class="modal-backdrop"><section class="modal confirmation-modal"><div class="modal-head"><div><p class="eyebrow">Hair Assistant</p><h2>新增髮型助理</h2></div><button class="icon-button" data-action="close-modal">×</button></div>
    <form id="assistant-form">
      <label class="field"><span>髮型助理名稱</span><input name="name" required maxlength="80" autocomplete="off" placeholder="例如：Assistant May"></label>
      <button class="button primary full" type="submit">加入髮型助理名單</button>
    </form>
  </section></div>`;
}

function assistantDeleteModal() {
  const item = state.data.assistants.find(row => row.id === state.modal.assistantId && row.active !== false);
  if (!item) return "";
  return `<div class="modal-backdrop"><section class="modal confirmation-modal"><div class="modal-head"><div><p class="eyebrow">Remove Assistant</p><h2>刪除「${esc(item.name)}」？</h2></div><button class="icon-button" data-action="close-modal">×</button></div>
    <p class="muted">刪除後，此髮型助理不會再出現在新消費選單；過往消費紀錄仍會保留其名稱。</p>
    <div class="confirmation-actions"><button class="button ghost" type="button" data-action="close-modal">取消</button><button class="button danger" type="button" data-action="confirm-delete-assistant" data-id="${esc(item.id)}">確認刪除</button></div>
  </section></div>`;
}

function memberModal() {
  return `<div class="modal-backdrop"><section class="modal"><div class="modal-head"><div><p class="eyebrow">Hong Kong Member</p><h2>新增會員</h2></div><button class="icon-button" data-action="close-modal">×</button></div>
    <form id="member-form" class="form-grid">
      <label class="field span-2"><span>會員姓名</span><input name="name" required maxlength="80" autocomplete="off"></label>
      <label class="field"><span>香港電話</span><input name="phone" type="tel" inputmode="numeric" required maxlength="13" placeholder="9123 4567" autocomplete="off"></label>
      <label class="field"><span>入會日期</span><input name="joinedDate" type="date" required max="${localDate(new Date())}" value="${localDate(new Date())}"></label>
      <div class="field"><span id="member-birthday-label">生日（選填，可只填月份）</span><div class="birthday-fields" role="group" aria-labelledby="member-birthday-label"><select name="birthdayMonth" id="member-birthday-month" aria-label="生日月份"><option value="">月份</option>${Array.from({length:12},(_,i)=>`<option value="${i+1}">${i+1}月</option>`).join("")}</select><select name="birthdayDay" id="member-birthday-day" aria-label="生日日期（選填）" disabled>${birthdayDayOptions("")}</select></div><small>日期可留空，無需出生年份。</small></div>
      <label class="field span-2"><span>電郵（選填）</span><input name="email" type="email" autocomplete="off" placeholder="沒有可留空"></label>
      <label class="field span-2"><span>備註 Remark（選填，每行一點）</span><textarea name="remarks" maxlength="30000" rows="4"></textarea></label>
      ${memberPhoneLookup({ name: "referrerId", inputId: "referrer-member-phone", label: "介紹人（選填，以電話搜尋）" })}
      <p class="muted small span-2">生日無需填出生年份。請核對實際入會日期；年資及印花年度按此日期計算。會員不會獲得登入帳戶。</p>
      <button class="button primary full span-2" type="submit">建立會員</button>
    </form>
  </section></div>`;
}

function birthdayDayOptions(month, selected = "") {
  return `<option value="">日期（選填）</option>${Array.from({length:birthdayDaysInMonth(month)},(_,i)=>`<option value="${i+1}" ${Number(selected)===i+1?"selected":""}>${i+1}日</option>`).join("")}`;
}

function memberRemarksModal(){
  if(!api.backendMode || !can(state.profile,"members.remarks"))return "";
  const member=state.data.profiles.find(p=>p.id===state.modal.memberId && p.role==="member");
  if(!member)return "";
  const deleting=state.modal.type==="member-remark-delete";
  return `<div class="modal-backdrop"><section class="modal"><div class="modal-head"><div><h2>${deleting?"刪除備註":"新增備註 Remark"}</h2><p>${esc(member.name)}</p></div><button class="icon-button" data-action="close-modal">×</button></div>${deleting?`<p>確認刪除以下一點備註？</p><p>${esc(normalizeRemarks(member.remarks)[state.modal.index])}</p><div class="actions"><button class="button ghost" data-action="close-modal">取消</button><button class="button danger" data-action="confirm-delete-member-remark">確認刪除</button></div>`:`<form id="member-remarks-form"><label class="field"><span>每行一點</span><textarea name="remarks" rows="6" maxlength="30000" required></textarea></label><button class="button primary full" type="submit">新增備註</button></form>`}</section></div>`;
}

function saleModal() {
  if(api.backendMode) return backendSaleModal();
  const members = state.data.profiles.filter(item => item.role === "member");
  const selectedMember = state.modal.memberId || members[0]?.id;
  const balance = memberBalance(selectedMember);
  const appointment = state.data.appointments.find(item => item.id === state.modal.appointmentId && item.member_id === selectedMember);
  const stylists = activeStylistItems();
  const assistants = activeAssistantItems();
  const selectedStylist = state.modal.stylistId || appointment?.stylist_id || stylists[0]?.id || "";
  const selectedAssistant = state.modal.assistantId || "";
  const appointmentService = appointment ? activeCatalogItems().find(item => item.id === appointment.service_id) : null;
  if (!state.saleItems.length) {
    const catalog = activeCatalogItems();
    // Never expose archived services in a selection or silently substitute a
    // different service for an old booking. Require an explicit current choice.
    if (appointment && !appointmentService) state.saleItems = [{ catalogId: "", kind: "service", name: "", quantity: 1, unitPrice: 0 }];
    else {
      const initial = appointmentService || catalog[0];
      if (initial) state.saleItems = [catalogToSaleItem(initial)];
    }
  }
  const hasUnselectedItem = state.saleItems.some(item => !activeCatalogItems().some(row => row.id === item.catalogId));
  const birthdayStamps = birthdayStampAward(members.find(item => item.id === selectedMember), state.data.stamps);
  const summary = calculateSale(state.saleItems, balance, state.modal.redemption || 0, birthdayStamps);
  return `<div class="modal-backdrop"><section class="modal wide"><div class="modal-head"><h2>記錄消費</h2><button class="icon-button" data-action="close-modal">×</button></div>
    <form id="sale-form">
      <div class="form-grid">
        <label class="field"><span>會員</span><select name="memberId" id="sale-member">${members.map(item => `<option value="${item.id}" ${item.id===selectedMember?"selected":""}>${esc(item.name)} · ${esc(item.phone||item.email)}</option>`).join("")}</select></label>
        <label class="field"><span>相關預約（選填）</span><select name="appointmentId" id="sale-appointment"><option value="">沒有</option>${state.data.appointments.filter(item=>item.member_id===selectedMember && ["confirmed","pending"].includes(item.status)).map(item=>`<option value="${item.id}" ${item.id===state.modal.appointmentId?"selected":""}>${formatDateTime(item.start_at)} · ${serviceName(item.service_id)}</option>`).join("")}</select></label>
        <label class="field"><span>是次跟進髮型師</span><select name="stylistId" id="sale-stylist" required>${stylists.map(item => `<option value="${item.id}" ${item.id===selectedStylist?"selected":""}>${esc(item.name)}</option>`).join("")}</select></label>
        <label class="field"><span>是次跟進髮型助理（選填）</span><select name="assistantId" id="sale-assistant"><option value="">沒有／不適用</option>${assistants.map(item => `<option value="${item.id}" ${item.id===selectedAssistant?"selected":""}>${esc(item.name)}</option>`).join("")}</select></label>
      </div>
      <div class="card-head"><h3>消費項目</h3><button class="button ghost small" type="button" data-action="add-sale-item">＋ 新增項目</button></div>
      ${appointment && !appointmentService ? `<p class="demo-note">此預約原有項目已停用，請選擇現行項目及確認價錢；原預約及過往消費紀錄不會更改。</p>` : ""}
      <div id="sale-items" class="list">${state.saleItems.map((item,index)=>saleItemRow(item,index)).join("")}</div>
      <label class="field"><span>使用印花（原有 ${balance} 個；${summary.stampEligible?`本次 +${summary.earnedStamps}${summary.bonusStamps?`＋生日獎賞 ${summary.bonusStamps}`:""}，本單可用 ${balance+summary.earnedStamps+summary.bonusStamps} 個`:"淨產品消費不適用印花"}）</span><select name="requestedRedemption" id="sale-redemption"><option value="0" ${!state.modal.redemption?"selected":""}>不使用</option>${[4,8].map(tier => `<option value="${tier}" ${state.modal.redemption===tier?"selected":""} ${summary.availableRedemptions.includes(tier)?"":"disabled"}>${tier}個印花・全單${tier===4?"9":"85"}折${summary.availableRedemptions.includes(tier)?"":summary.stampEligible?"（印花不足）":"（淨產品不適用）"}</option>`).join("")}</select></label>
      <p class="muted small">先按使用印花優惠前的消費金額計印花（產品按會員95折價計），每滿 HK$600 得 1 印，不足部分不累積。本次新印花可立即於本單兌換，不會因兌換折扣而減少已計算的新印花。淨買產品只享會員95折，不發印花亦不兌換印花優惠。</p>
      ${summary.redemptionAllowed ? "" : `<p class="demo-note" role="alert">${esc(summary.redemptionError)}</p>`}
      <div class="sale-summary"><div><span>原價</span><strong>${formatMoney(summary.subtotal)}</strong></div><div><span>${summary.discountLabel}</span><strong>−${formatMoney(summary.discount)}</strong></div><div class="total"><span>實收</span><strong>${formatMoney(summary.finalAmount)}</strong></div><div><span>計印花金額（使用印花優惠前）</span><strong>${summary.stampEligible?formatMoney(summary.stampEarningAmount):"不適用"}</strong></div><div><span>本次消費所得印花</span><strong>+${summary.earnedStamps}</strong></div>${summary.bonusStamps?`<div><span>生日月份獎賞</span><strong>+${summary.bonusStamps}</strong></div>`:""}<div><span>本次使用印花</span><strong>−${summary.redemption.stamps}</strong></div><div><span>完成後印花結餘</span><strong>${summary.redemptionAllowed?summary.remainingStamps:"請重新選擇優惠"}</strong></div></div>
      <button class="button primary full" type="submit" ${members.length && stylists.length && state.saleItems.length && !hasUnselectedItem && summary.redemptionAllowed && summary.subtotal>0 ? "" : "disabled"}>確認消費、付款及發放印花</button>
    </form>
  </section></div>`;
}

function backendSaleQuote(couponId = state.modal.couponId || null) {
  const members=state.data.profiles.filter(p=>p.role==="member");
  const member=members.find(p=>p.id===state.modal.memberId);
  if(!member)throw new Error("請先用電話搜尋並選擇會員。");
  const wallet=state.data.rewardWallets?.[member?.id];
  return quoteRewards({wallet,items:state.saleItems,saleId:state.modal.requestId,couponId,birthdayBonus:birthdayStampAward(member,state.data.stamps)});
}

function saleDiscountRows(receipt, itemized = true) {
  if (!(Number(receipt.discount) > 0)) return "";
  const product = itemized && Number(receipt.productDiscount) > 0 ? `<div><span>只限產品95折減免</span><strong>−${formatMoney(receipt.productDiscount)}</strong></div>` : "";
  const hair = itemized && Number(receipt.hairDiscount) > 0 ? `<div><span>第10次剪吹項目減免</span><strong>−${formatMoney(receipt.hairDiscount)}</strong></div>` : "";
  return `${product}${hair}<div><span>優惠合計：${esc(receipt.discountLabel)}</span><strong>−${formatMoney(receipt.discount)}</strong></div>`;
}

function backendSaleModal() {
  const members=state.data.profiles.filter(p=>p.role==="member");
  const selected=state.modal.memberId || "";
  const appointment=state.data.appointments.find(a=>a.id===state.modal.appointmentId && a.member_id===selected);
  const catalog=activeCatalogItems(),stylists=activeStylistItems(),assistants=activeAssistantItems();
  state.modal.requestId ||= crypto.randomUUID();
  if(!state.saleItems.length){
    const first=appointment ? catalog.find(c=>c.id===appointment.service_id) : catalog[0];
    state.saleItems=first ? [catalogToSaleItem(first)] : [{catalogId:"",name:"",kind:"service",quantity:1,unitPrice:0}];
  }
  return `<div class="modal-backdrop"><section class="modal wide"><div class="modal-head"><h2>記錄消費</h2><button class="icon-button" data-action="close-modal">×</button></div><form id="sale-form">
    <div class="form-grid">${memberPhoneLookup({name:"memberId",inputId:"sale-member-phone",label:"會員（電話搜尋）",required:true,selectedId:selected})}
    <label class="field"><span>相關預約（選填）</span><select name="appointmentId" id="sale-appointment"><option value="">沒有</option>${state.data.appointments.filter(a=>a.member_id===selected && ["pending","confirmed"].includes(a.status)).map(a=>`<option value="${esc(a.id)}" ${a.id===state.modal.appointmentId?"selected":""}>${formatDateTime(a.start_at)} · ${serviceName(a.service_id)}</option>`).join("")}</select></label>
    <label class="field"><span>是次跟進髮型師</span><select name="stylistId" id="sale-stylist" required>${stylists.map(s=>`<option value="${esc(s.id)}" ${s.id===(state.modal.stylistId || appointment?.stylist_id || stylists[0]?.id)?"selected":""}>${esc(s.name)}</option>`).join("")}</select></label>
    <label class="field"><span>是次跟進髮型助理（選填）</span><select name="assistantId" id="sale-assistant"><option value="">沒有／不適用</option>${assistants.map(a=>`<option value="${esc(a.id)}" ${a.id===state.modal.assistantId?"selected":""}>${esc(a.name)}</option>`).join("")}</select></label></div>
    <div class="card-head"><h3>消費項目</h3><button type="button" class="button ghost small" data-action="add-sale-item">＋ 新增項目</button></div><p class="demo-note">可直接修改「本次單價」，優惠及實收即時重算；只影響本次消費，不會更改價目表。</p><div class="list">${state.saleItems.map(saleItemRow).join("")}</div>
    <div id="sale-financials" aria-live="polite">${backendSaleFinancials()}</div></form></section></div>`;
}

function backendSaleFinancials(){
  let quote,baseQuote,error="";
  try{baseQuote=backendSaleQuote(null);quote=backendSaleQuote();}catch(e){error=e.message;}
  const catalog=activeCatalogItems(),stylists=activeStylistItems();
  const labels={hair10:"剪吹10次・9折",stamp4:"4印花・9折",stamp8:"8印花・85折"};
  return `<label class="field"><span>選擇本單優惠</span><select id="sale-coupon" name="couponId">${error && state.modal.couponId ? `<option selected disabled>原優惠不適用，請重新選擇</option>` : ""}<option value="">自動計算產品及第10次剪吹優惠</option>${(baseQuote?.availableCoupons || []).map(c=>`<option value="${esc(c.id)}" ${c.id===state.modal.couponId?"selected":""}>${labels[c.kind]}</option>`).join("")}</select></label>
    <p class="muted small">三款剪吹共同累積，第10次可為一個剪吹項目打9折。選用印花優惠時，剪吹優惠會保留至下次。剪吹項目不發印花；產品95折只計產品，其他服務不會因此打95折；其他服務及其加購產品按優惠前金額每滿$600得1印花（產品按95折計，剪吹金額不計入）。4印花獲9折後繼續累積，8印花獲85折後重新計算；同一消費新獲優惠可即時使用。</p>
    ${error?`<p class="demo-note" role="alert">${esc(error)}</p>`:`<div class="sale-summary"><div><span>原價</span><strong>${formatMoney(quote.receipt.subtotal)}</strong></div>${saleDiscountRows(quote.receipt,!state.modal.couponId)}<div class="total"><span>實收</span><strong>${formatMoney(quote.receipt.finalAmount)}</strong></div><div><span>新增印花</span><strong>+${quote.receipt.earnedStamps}${quote.receipt.bonusStamps?`＋生日 ${quote.receipt.bonusStamps}`:""}</strong></div><div><span>本輪印花進度</span><strong>${quote.receipt.stampProgress}／8</strong></div><div><span>剪吹累積次數</span><strong>${quote.receipt.hairVisits}／10</strong></div></div>`}
    <button class="button primary full" type="submit" ${error || !stylists.length || state.saleItems.some(i=>!catalog.some(c=>c.id===i.catalogId)) ? "disabled" : ""}>確認消費、付款及更新優惠</button>`;
}

function saleItemRow(item,index) {
  return `<div class="list-item sale-item-card ${item.justAdded ? "sale-item-new" : ""}"><div class="form-grid" style="flex:1">
    <label class="field span-2"><span>項目</span><select data-sale-catalog data-index="${index}" required>${catalogOptions(item.catalogId)}</select></label>
    <label class="field"><span>數量</span><input data-sale-field="quantity" data-index="${index}" type="number" min="1" value="${item.quantity}"></label>
    <label class="field"><span>本次單價（可修改）</span><input data-sale-field="unitPrice" data-index="${index}" type="number" inputmode="decimal" min="0" max="1000000" step="0.01" required value="${esc(item.unitPrice)}"></label>
  </div>${state.saleItems.length>1?`<button class="icon-button" type="button" data-action="remove-sale-item" data-index="${index}">×</button>`:""}</div>`;
}

function stampModal() {
  const members=state.data.profiles.filter(m=>m.role==="member");
  const member=members.find(m=>m.id===state.modal.memberId),allowed=can(state.profile,"stamps.adjust");
  if(state.modal.memberId && !member)return `<div class="modal-backdrop"><section class="modal"><p>找不到指定會員，沒有更改印花。</p><button data-action="close-modal">關閉</button></section></div>`;
  const heading=member ? `${esc(member.name)}・印花資料` : "管理員調整印花";
  const identity=member ? `<div class="card"><strong>${esc(member.name)}</strong><p>現有印花：${memberBalance(member.id)} 個</p></div><input type="hidden" name="memberId" value="${esc(member.id)}">` : `<label class="field"><span>會員</span><select name="memberId">${members.map(m=>`<option value="${esc(m.id)}">${esc(m.name)} · 現有${memberBalance(m.id)}個</option>`).join("")}</select></label>`;
  return `<div class="modal-backdrop"><section class="modal"><div class="modal-head"><h2>${heading}</h2><button class="icon-button" data-action="close-modal">×</button></div>
    ${member && state.data.rewardWallets?.[member.id] ? memberRewardView(member,state.data.rewardWallets[member.id]) : ""}
    ${allowed ? `<form id="stamp-form">${identity}
      <label class="field"><span>加／減印花</span><input name="delta" type="number" step="1" required placeholder="例如 1 或 -1"></label>
      <label class="field"><span>原因（必填）</span><textarea name="reason" required placeholder="例如：更正錯誤"></textarea></label>
      <button class="button primary full" type="submit">儲存此會員調整紀錄</button></form>` : `${identity}<p class="muted">只供查閱；印花調整由 Howood 或 Sally 操作。</p>`}
    ${member ? `<h3>此會員印花紀錄</h3>${stampLedgerList(state.data.stamps.filter(row=>row.member_id===member.id))}` : ""}
  </section></div>`;
}

function appointmentList(items, cancellable) {
  if (!items.length) return empty("暫時未有預約");
  return `<div class="list">${items.map(item => `<div class="list-item"><div class="list-item-main"><strong>${formatDateTime(item.start_at)} · ${serviceName(item.service_id)}</strong><span>${stylistName(item.stylist_id)}${item.note?` · ${esc(item.note)}`:""}</span></div><div class="list-item-side"><span class="badge ${statusClass(item.status)}">${APPOINTMENT_LABELS[item.status]}</span>${cancellable&&["pending","confirmed"].includes(item.status)?`<div><button class="text-button small" data-action="cancel-appointment" data-id="${item.id}">取消</button></div>`:""}</div></div>`).join("")}</div>`;
}

function adminAppointmentList(items) {
  if (!items.length) return empty("沒有相關預約");
  return `<div class="list">${items.map(item => `<div class="list-item"><div class="list-item-main"><strong>${formatDateTime(item.start_at)} · ${memberName(item.member_id)}</strong><span>${serviceName(item.service_id)} · ${stylistName(item.stylist_id)}</span></div><span class="badge ${statusClass(item.status)}">${APPOINTMENT_LABELS[item.status]}</span></div>`).join("")}</div>`;
}

function adminAppointmentTable(items) {
  if (!items.length) return empty("未有預約");
  return `<div class="table-wrap"><table><thead><tr><th>日期時間</th><th>會員</th><th>服務</th><th>髮型師</th><th>狀態</th><th>操作</th></tr></thead><tbody>${items.map(item => `<tr><td>${formatDateTime(item.start_at)}</td><td>${memberName(item.member_id)}</td><td>${serviceName(item.service_id)}</td><td>${stylistName(item.stylist_id)}</td><td><span class="badge ${statusClass(item.status)}">${APPOINTMENT_LABELS[item.status]}</span></td><td><div class="actions">${item.status==="pending"?`<button class="button small" data-action="appointment-status" data-id="${item.id}" data-status="confirmed">確認</button>`:""}${["pending","confirmed"].includes(item.status)?`<button class="button ghost small" data-action="appointment-status" data-id="${item.id}" data-status="cancelled">取消</button>`:""}${item.status==="confirmed"?`<button class="button gold small" data-action="sale-from-appointment" data-id="${item.id}" data-member="${item.member_id}">完成消費</button>`:""}</div></td></tr>`).join("")}</tbody></table></div>`;
}

function memberRow(item) {
  const membership = membershipInfo(item);
  return `<tr data-member-id="${esc(item.id)}" data-member-search="${esc(`${item.name} ${can(state.profile,"phone.read") ? item.phone || "" : ""} ${item.email || ""}`.toLowerCase())}"><td><button class="member-link" data-action="view-member" data-member="${esc(item.id)}"><strong>${esc(item.name)}</strong><span>${esc(item.email || "未有電郵")}</span></button></td>${can(state.profile,"phone.read") ? `<td>${esc(item.phone||"—")}</td>` : ""}<td>${esc(formatBirthday(item.birthday))}</td><td>${esc(membership.joinedYear ?? "未記錄")}</td><td>${esc(membership.label)}</td><td>${memberBalance(item.id)}</td><td>${esc(item.referral_code||"—")}</td><td><div class="actions"><button class="button small" data-action="view-member" data-member="${esc(item.id)}">查看資料</button><button class="button ghost small" data-action="sale-member" data-member="${esc(item.id)}">消費</button><button class="button ghost small" data-action="stamps-member" data-member="${esc(item.id)}">印花</button></div></td></tr>`;
}

function memberSaleHistory(items) {
  if (!items.length) return empty("暫時未有消費紀錄");
  return `<div class="list">${items.map(item => {
    const itemNames = item.items.length
      ? item.items.map(line => `${esc(line.name)} ×${Number(line.quantity) || 1}`).join("、")
      : "未有項目明細";
    return `<div class="list-item"><div class="list-item-main"><strong>${formatMoney(item.final_amount)}</strong><span>${formatDateTime(item.completed_at)} · ${itemNames}</span><span>跟進：${esc(saleTeamText(item))}</span><span>${esc(item.discount_label || "沒有折扣")}</span></div><div class="list-item-side"><strong>${item.stamp_redeemed ? `−${item.stamp_redeemed}印花` : "已付款"}</strong></div></div>`;
  }).join("")}</div>`;
}

function saleList(items, admin = false) {
  if (!items.length) return empty("暫時未有消費紀錄");
  return `<div class="list">${items.map(item=>`<div class="list-item"><div class="list-item-main"><strong>${admin?`${memberName(item.member_id)} · `:""}${formatMoney(item.final_amount)}</strong><span>${formatDateTime(item.completed_at)} · ${esc(item.discount_label||"沒有折扣")}</span><span>跟進：${esc(saleTeamText(item))}</span></div><div class="list-item-side"><strong>${item.stamp_redeemed?`−${item.stamp_redeemed}印花`:"已付款"}</strong></div></div>`).join("")}</div>`;
}

function stampLedgerList(items, admin = false) {
  if (!items.length) return empty("暫時未有印花紀錄");
  return `<div class="list">${items.map(item=>`<div class="list-item"><div class="list-item-main"><strong>${admin?`${memberName(item.member_id)} · `:""}${esc(item.reason)}</strong><span>${formatDateTime(item.created_at)} · ${stampType(item.type)}</span></div><strong style="color:${item.delta>=0?"var(--green)":"var(--red)"}">${item.delta>=0?"+":""}${item.delta}</strong></div>`).join("")}</div>`;
}

function bindForms() {
  const report = root.querySelector("#revenue-report");
  if (report) mountRevenueView(report, state.profile, state.data, state.revenueFilters);
  root.querySelector("#member-remarks-form")?.addEventListener("submit",onMemberRemarks);
  root.querySelector("#admin-form")?.addEventListener("submit",onAdminAccount);
  root.querySelector("#legacy-import-form")?.addEventListener("submit",onLegacyImport);
  root.querySelector("#reward-opening-form")?.addEventListener("submit",onRewardOpening);
  root.querySelector("#login-form")?.addEventListener("submit", onLogin);
  root.querySelector("#member-form")?.addEventListener("submit", onMember);
  root.querySelector("#member-birthday-month")?.addEventListener("change", event => {
    const daySelect = root.querySelector("#member-birthday-day");
    daySelect.innerHTML = birthdayDayOptions(event.target.value, daySelect.value);
    daySelect.disabled = !event.target.value;
  });
  root.querySelector("#appointment-form")?.addEventListener("submit", onAdminAppointment);
  root.querySelector("#appointment-customer-type")?.addEventListener("change", updateAppointmentCustomerType);
  root.querySelector("#catalog-form")?.addEventListener("submit", onCatalogItem);
  root.querySelector("#stylist-form")?.addEventListener("submit", onStylist);
  root.querySelector("#assistant-form")?.addEventListener("submit", onAssistant);
  root.querySelector("#booking-form")?.addEventListener("submit", onBooking);
  root.querySelector("#sale-form")?.addEventListener("submit", onSale);
  root.querySelector("#stamp-form")?.addEventListener("submit", onStampAdjustment);
  root.querySelector("#booking-service")?.addEventListener("change", updateBookingTimes);
  root.querySelector("#appointment-service")?.addEventListener("change", updateAdminAppointmentTimes);
  root.querySelector("#catalog-kind")?.addEventListener("change", updateCatalogDuration);
  root.querySelector("#member-search")?.addEventListener("input", filterMembers);
  root.querySelectorAll("[data-member-lookup-input]").forEach(input => input.addEventListener("input", updateMemberLookupResults));
  root.querySelector("#sale-member")?.addEventListener("change", event => {
    state.modal.memberId = event.target.value;
    state.modal.appointmentId = null;
    state.modal.stylistId = null;
    state.modal.couponId = null;
    render();
  });
  root.querySelector("#sale-appointment")?.addEventListener("change", event => {
    state.modal.appointmentId = event.target.value || null;
    const appointment = state.data.appointments.find(item => item.id === state.modal.appointmentId);
    if (appointment) state.modal.stylistId = appointment.stylist_id;
    render();
  });
  root.querySelector("#sale-stylist")?.addEventListener("change", event => { state.modal.stylistId = event.target.value; });
  root.querySelector("#sale-assistant")?.addEventListener("change", event => { state.modal.assistantId = event.target.value || null; });
  root.querySelector("#sale-redemption")?.addEventListener("change", event => { state.modal.redemption = Number(event.target.value); render(); });
  bindSaleCoupon();
  root.querySelectorAll("[data-sale-field]").forEach(input => input.addEventListener(api.backendMode ? "input" : "change", updateSaleItem));
  root.querySelectorAll("[data-sale-catalog]").forEach(input => input.addEventListener("change", updateSaleCatalog));
}

root.addEventListener("click", async event => {
  if (!state.profile) return;
  const navigation = event.target.closest("[data-view]");
  const view = navigation?.dataset.view;
  if (view) {
    if (!can(state.profile,view)) { toast("你沒有此頁面權限。",true); return; }
    if (view === "revenue-details" && navigation.dataset.month) state.revenueFilters = {month: navigation.dataset.month};
    state.view = view;
    closeMenu();
    render();
    if (view === "revenue-details") root.querySelector(".main")?.scrollIntoView({block: "start"});
    return;
  }
  const target = event.target.closest("[data-action]");
  if (!target) return;
  const { action } = target.dataset;
  try {
    if(action==="edit-member-remarks"){
      if(!api.backendMode || !can(state.profile,"members.remarks"))throw new Error("你沒有此操作權限。");
      const member=state.data.profiles.find(p=>p.id===target.dataset.member);
      state.modal={type:"member-remarks",memberId:target.dataset.member,version:member?.remarks_version || 0};render();return;
    }
    if(action==="delete-member-remark"){
      if(!api.backendMode || !can(state.profile,"members.remarks"))throw new Error("你沒有此操作權限。");
      const member=state.data.profiles.find(p=>p.id===target.dataset.member);
      state.modal={type:"member-remark-delete",memberId:member.id,index:Number(target.dataset.index),version:member.remarks_version || 0};render();return;
    }
    if(action==="confirm-delete-member-remark"){
      if(!can(state.profile,"members.remarks") || state.modal?.type!=="member-remark-delete")throw new Error("你沒有此操作權限。");
      await busy(target,async()=>{await api.deleteMemberRemark(state.modal.memberId,state.modal.index,state.modal.version);state.modal=null;toast("指定備註已刪除，其他資料保留。");await refresh();});return;
    }
    if(["new-admin","delete-admin","confirm-delete-admin"].includes(action)){
      if(!api.backendMode || api.testingMode || !can(state.profile,"admins.manage"))throw new Error("你沒有此操作權限。");
      if(action==="confirm-delete-admin"){
        await busy(target,async()=>{await api.disableAdmin(target.dataset.id);state.modal=null;toast("管理員已停用，過往紀錄保留。");await refresh();});return;
      }
      state.modal={type:action==="new-admin"?"admin-new":"admin-delete",adminId:target.dataset.id};render();return;
    }
    if(action==="import-local-data"){if(api.testingMode || !api.backendMode || !can(state.profile,"migration"))throw new Error("測試版不可匯入真實資料，或你沒有此操作權限。");state.modal={type:"legacy-import"};render();return;}
    if(action==="backup-local-data"){await backupLocalData();return;}
    if(action==="review-rewards"){if(!api.backendMode || !can(state.profile,"members.joined-date"))throw new Error("你沒有此操作權限。");state.modal={type:"reward-opening",memberId:target.dataset.member};render();return;}
    const permission = action.includes("catalog") ? "catalog.write" : action.includes("stylist") || action.includes("assistant") ? "team.write" : action === "adjust-stamps" ? "stamps.adjust" : action === "export-data" ? "export" : null;
    if (permission && !can(state.profile,permission)) throw new Error("你沒有此操作權限。");
    if (action === "view-member") { state.selectedMemberId=target.dataset.member; state.view="member-detail"; closeMenu(); render(); return; }
    if (action === "select-member-lookup") { selectMemberLookup(target); return; }
    if (action === "clear-member-lookup") { clearMemberLookup(target); return; }
    if (action === "logout") {
      resetSession();
      const logoutVersion = refreshRequest;
      const revocation = api.signOut();
      render();
      try {
        await revocation;
      } catch {
        if (refreshRequest === logoutVersion && !state.session) {
          toast("此裝置已登出，伺服器暫時未能確認。", true);
        }
      }
      return;
    }
    if (action === "refresh") await refresh();
    if (action === "export-data") { const fileName=downloadAdminWorkbook(displayDataFor(state.profile,state.data)); toast(`${fileName} 已匯出。`); }
    if (action === "toggle-menu") document.querySelector("#sidebar")?.classList.toggle("open");
    if (action === "close-modal") { state.modal=null; state.saleItems=[]; render(); }
    if (action === "cancel-appointment") { await api.cancelAppointment(target.dataset.id,state.profile.id); toast("預約已取消。"); await refresh(); }
    if (action === "appointment-status") { await api.updateAppointmentStatus(target.dataset.id,target.dataset.status); toast("預約狀態已更新。"); await refresh(); }
    if (action === "new-member") { state.modal={type:"member"}; render(); }
    if (action === "new-appointment") { state.modal={type:"appointment"}; render(); }
    if (action === "new-catalog-item") { state.modal={type:"catalog"}; render(); }
    if (action === "edit-catalog-item") { state.modal={type:"catalog",catalogId:target.dataset.id}; render(); }
    if (action === "delete-catalog-item") { state.modal={type:"catalog-delete",catalogId:target.dataset.id}; render(); }
    if (action === "confirm-delete-catalog") { await api.deleteCatalogItem(target.dataset.id); state.modal=null; toast("項目已刪除，過往紀錄不受影響。"); await refresh(); }
    if (action === "new-stylist") { state.modal={type:"stylist"}; render(); }
    if (action === "delete-stylist") { state.modal={type:"stylist-delete",stylistId:target.dataset.id}; render(); }
    if (action === "confirm-delete-stylist") { await api.deleteStylist(target.dataset.id); state.modal=null; toast("髮型師已從新預約選單移除。"); await refresh(); }
    if (action === "new-assistant") { state.modal={type:"assistant"}; render(); }
    if (action === "delete-assistant") { state.modal={type:"assistant-delete",assistantId:target.dataset.id}; render(); }
    if (action === "confirm-delete-assistant") { await api.deleteAssistant(target.dataset.id); state.modal=null; toast("髮型助理已從新消費選單移除。"); await refresh(); }
    if (["new-sale","sale-member","sale-from-appointment"].includes(action)) { state.modal={type:"sale",memberId:target.dataset.member||null,appointmentId:target.dataset.id||null,stylistId:null,assistantId:null,redemption:0}; state.saleItems=[]; render(); }
    if (["adjust-stamps","stamps-member"].includes(action)) { state.modal={type:"stamps",memberId:target.dataset.member||null}; render(); }
    if (action === "add-sale-item") {
      const first=activeCatalogItems()[0];
      if (first) {
        const newItem={...catalogToSaleItem(first),justAdded:true};
        state.saleItems.unshift(newItem);
        render();
        requestAnimationFrame(()=>{newItem.justAdded=false;});
      }
    }
    if (action === "remove-sale-item") { state.saleItems.splice(Number(target.dataset.index),1); render(); }
  } catch (error) { toast(error.message,true); }
});

function legacySource(){
  if(!can(state.profile,"migration"))throw new Error("你沒有此操作權限。");
  const raw=localStorage.getItem("khair-demo-v1");if(!raw)throw new Error("此裝置沒有原有資料；請勿當作已匯入或已復原。");
  let data;try{data=JSON.parse(raw);}catch{throw new Error("原有資料無法讀取，請勿清除網站資料。");}
  return data;
}
async function sourceDigest(data){const bytes=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(JSON.stringify(data)));return Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,"0")).join("");}
async function backupLocalData(){
  const data=legacySource(),url=URL.createObjectURL(new Blob([JSON.stringify(data)],{type:"application/json"}));
  const a=document.createElement("a");a.href=url;a.download=`KHair_完整資料備份_${localDate(new Date())}.json`;a.click();setTimeout(()=>URL.revokeObjectURL(url),30000);
  state.modal.backupDigest=await sourceDigest(data);render();
}
async function onLegacyImport(event){
  event.preventDefault();
  await busy(event.submitter,async()=>{
    if(!api.backendMode || !can(state.profile,"migration") || !new FormData(event.currentTarget).get("confirmed"))throw new Error("請先備份並確認來源。");
    const data=legacySource(),digest=await sourceDigest(data);if(digest!==state.modal.backupDigest)throw new Error("資料已有變動，請重新下載備份後再匯入。");
    const result=await api.importLegacy(data);if(result.checksum!==digest)throw new Error("匯入校驗未通過，請勿清除本機原資料。");
    state.modal=null;toast("資料已匯入並通過校驗；本機原資料仍然保留。");await refresh();
  });
}
async function onRewardOpening(event){
  event.preventDefault();const input=Object.fromEntries(new FormData(event.currentTarget));
  await busy(event.submitter,async()=>{
    if(!can(state.profile,"members.joined-date"))throw new Error("你沒有此操作權限。");
    for(const key of ["stampProgress","hairVisits","stamp4Coupons","stamp8Coupons","hairCoupons"]){if(input[key]==="" || input[key]==null)throw new Error("請填寫所有起始數字，包括0。");input[key]=Number(input[key]);}
    input.confirmed=!!input.confirmed;input.memberId=state.modal.memberId;
    await api.reviewRewardOpening(input);state.modal=null;toast("起始紀錄已保存，歷史消費未有重算。");await refresh();
  });
}

async function onLogin(event) {
  event.preventDefault(); const form = new FormData(event.currentTarget);
  await busy(event.submitter, async () => {
    state.session=await api.signIn(form.get("username"),form.get("password"));
    state.profile=await api.getProfile();
    if (!state.profile || state.profile.role !== "admin") {
      resetSession();
      await api.signOut();
      throw new Error("此系統只供管理員使用。");
    }
    state.view="dashboard";
    await refresh();
  });
}

async function onAdminAccount(event){
  event.preventDefault();
  const input=Object.fromEntries(new FormData(event.currentTarget));
  await busy(event.submitter,async()=>{
    if(!api.backendMode || api.testingMode || !can(state.profile,"admins.manage"))throw new Error("你沒有此操作權限。");
    await api.createAdmin(input);state.modal=null;toast("管理員已建立，可使用新帳戶登入。");await refresh();
  });
}

async function onMember(event) {
  event.preventDefault(); const form = Object.fromEntries(new FormData(event.currentTarget));
  const referrerSearch = event.currentTarget.querySelector("[data-member-lookup-input]")?.value.trim();
  if (referrerSearch && !form.referrerId) {
    toast("請從搜尋結果選擇介紹人，或清空電話搜尋欄。", true);
    return;
  }
  await busy(event.submitter, async () => {
    const birthday = birthdayFromParts(form.birthdayMonth, form.birthdayDay);
    await api.createMember({...form,birthday,adminId:state.profile.id});
    state.modal=null;
    toast("新會員已建立。");
    await refresh();
  });
}

async function onMemberRemarks(event){
  event.preventDefault();const remarks=new FormData(event.currentTarget).get("remarks");
  await busy(event.submitter,async()=>{
    if(!can(state.profile,"members.remarks"))throw new Error("你沒有此操作權限。");
    await api.addMemberRemarks(state.modal.memberId,remarks,state.modal.version);state.modal=null;toast("備註已新增。");await refresh();
  });
}

function updateAppointmentCustomerType(event){
  const isNew=event.target.value==="new";
  const existing=root.querySelector("#appointment-existing-customer"),customer=root.querySelector("#appointment-new-customer");
  existing.hidden=isNew;existing.disabled=isNew;customer.hidden=!isNew;customer.disabled=!isNew;
  root.querySelector('#appointment-form button[type="submit"]').textContent=isNew ? "建立會員及預約" : "建立預約";
}

async function onAdminAppointment(event) {
  event.preventDefault(); const form=Object.fromEntries(new FormData(event.currentTarget));
  const isNew=form.customerType==="new";
  if(isNew && event.currentTarget.querySelector?.("#appointment-referrer-phone")?.value.trim() && !form.referrerId){
    toast("請從搜尋結果選擇介紹人，或清空介紹人電話搜尋欄。",true);
    return;
  }
  if (!isNew && !form.memberId) {
    toast("請輸入會員電話，並從搜尋結果選擇會員。", true);
    return;
  }
  await busy(event.submitter, async()=>{
    const input=isNew ? {requestId:form.requestId,serviceId:form.serviceId,stylistId:form.stylistId,date:form.date,time:form.time,status:form.status,note:form.note,newMember:{name:form.newName,phone:form.newPhone,email:form.newEmail,birthday:birthdayFromParts(form.birthdayMonth,form.birthdayDay),referrerId:form.referrerId || null}} : form;
    await api.createAppointment(input);
    state.modal=null;
    toast(isNew ? "新客人已自動成為會員，預約已建立。" : "新預約已建立。");
    await refresh();
  });
}

async function onCatalogItem(event) {
  event.preventDefault(); const form=Object.fromEntries(new FormData(event.currentTarget));
  await busy(event.submitter, async()=>{
    const input={...form,durationMinutes:form.kind === "product" ? 0 : Number(form.durationMinutes)};
    if (form.catalogId) await api.updateCatalogItem(form.catalogId,input); else await api.createCatalogItem(input);
    state.modal=null;
    toast(form.catalogId ? "項目修改已儲存。" : "新項目已加入清單。");
    await refresh();
  });
}

async function onStylist(event) {
  event.preventDefault(); const form=Object.fromEntries(new FormData(event.currentTarget));
  await busy(event.submitter, async()=>{
    await api.createStylist(form.name);
    state.modal=null;
    toast("新髮型師已加入名單。");
    await refresh();
  });
}

async function onAssistant(event) {
  event.preventDefault(); const form=Object.fromEntries(new FormData(event.currentTarget));
  await busy(event.submitter, async()=>{
    await api.createAssistant(form.name);
    state.modal=null;
    toast("新髮型助理已加入名單。");
    await refresh();
  });
}

async function onBooking(event) {
  event.preventDefault(); const form=Object.fromEntries(new FormData(event.currentTarget));
  await busy(event.submitter, async()=>{ await api.createAppointment({...form,memberId:state.profile.id}); toast("預約已提交，待管理員確認。"); state.view="appointments"; await refresh(); });
}

async function onSale(event) {
  event.preventDefault(); const form=Object.fromEntries(new FormData(event.currentTarget));
  for(const input of event.currentTarget.querySelectorAll('[data-sale-field]'))setSaleItemInput(input);
  if (state.saleItems.some(item => !activeCatalogItems().some(row => row.id === item.catalogId))) {
    toast("請為所有消費項目選擇現行服務或產品。", true);
    return;
  }
  await busy(event.submitter, async()=>{ const quote=api.backendMode ? backendSaleQuote() : null; await api.completeSale({memberId:form.memberId,appointmentId:form.appointmentId||state.modal.appointmentId,stylistId:form.stylistId,assistantId:form.assistantId||null,items:state.saleItems,requestedRedemption:Number(form.requestedRedemption),couponId:state.modal.couponId,requestId:state.modal.requestId,expectedFinalAmount:quote?.receipt.finalAmount,adminId:state.profile.id}); state.modal=null; state.saleItems=[]; toast("消費、跟進人員及優惠已記錄。"); await refresh(); });
}

async function onStampAdjustment(event) {
  event.preventDefault(); const form=Object.fromEntries(new FormData(event.currentTarget));
  const memberId=state.modal.memberId||form.memberId;
  await busy(event.submitter,async()=>{ await api.adjustStamps({memberId,delta:Number(form.delta),reason:form.reason,adminId:state.profile.id}); state.modal=null; toast("印花調整已記錄。"); await refresh(); });
}

function updateBookingTimes(event) {
  const option=event.target.selectedOptions[0]; const select=root.querySelector("#booking-time");
  select.innerHTML=generateTimeSlots(Number(option.dataset.duration)).map(time=>`<option>${time}</option>`).join("");
}

function updateAdminAppointmentTimes(event) {
  const option=event.target.selectedOptions[0]; const select=root.querySelector("#appointment-time");
  select.innerHTML=generateTimeSlots(Number(option.dataset.duration)).map(time=>`<option>${time}</option>`).join("");
}

function updateCatalogDuration(event) {
  const duration=root.querySelector("#catalog-duration");
  const isProduct=event.target.value === "product";
  duration.disabled=isProduct;
  if(isProduct) duration.value="30";
}

function updateSaleCatalog(event) {
  const index=Number(event.target.dataset.index);
  const catalogItem=activeCatalogItems().find(item=>item.id===event.target.value);
  if(!catalogItem) return;
  const quantity=state.saleItems[index]?.quantity || 1;
  state.saleItems[index]={...catalogToSaleItem(catalogItem),quantity};
  render();
}

function updateSaleItem(event) {
  setSaleItemInput(event.target);
  const financials=api.backendMode && root.querySelector('#sale-financials');
  if(financials){financials.innerHTML=backendSaleFinancials();bindSaleCoupon();return;}
  render();
}

function setSaleItemInput(input){
  const index=Number(input.dataset.index),field=input.dataset.saleField;
  if(!state.saleItems[index] || !['quantity','unitPrice'].includes(field))return;
  state.saleItems[index][field]=input.value===''?'':Number(input.value);
}
function bindSaleCoupon(){root.querySelector('#sale-coupon')?.addEventListener('change',event=>{state.modal.couponId=event.target.value || null;const financials=root.querySelector('#sale-financials');if(financials){financials.innerHTML=backendSaleFinancials();bindSaleCoupon();}else render();});}

function catalogToSaleItem(item){return {catalogId:item.id,kind:item.kind,name:item.name,quantity:1,unitPrice:Number(item.price)||0};}
function catalogOptions(selectedId){
  const services=activeCatalogItems().filter(item=>item.kind==="service");
  const products=activeCatalogItems().filter(item=>item.kind==="product");
  const needsSelection=!activeCatalogItems().some(item=>item.id===selectedId);
  const options=items=>items.map(item=>`<option value="${item.id}" ${item.id===selectedId?"selected":""}>${esc(item.name)} · ${formatMoney(item.price)}</option>`).join("");
  return `${needsSelection?`<option value="" selected disabled>請選擇現行項目</option>`:""}${services.length?`<optgroup label="服務">${options(services)}</optgroup>`:""}${products.length?`<optgroup label="產品">${options(products)}</optgroup>`:""}`;
}

function activeCatalogItems() { return sortedActiveCatalog(state.data.catalog || []); }
function activeStylistItems() { return (state.data.stylists || []).filter(item => item.active !== false); }
function activeAssistantItems() { return (state.data.assistants || []).filter(item => item.active !== false); }

let memberSearchSequence=0;
async function filterMembers(event) {
  const input=event.target, query=input.value.trim().toLowerCase(),sequence=++memberSearchSequence;
  let ids=new Set();
  try {
    if(api.backendMode && normalizePhoneSearch(query).length>=3)ids=new Set((await api.searchMembers(query)).map(m=>m.id));
    if(sequence!==memberSearchSequence || !input.isConnected)return;
    root.querySelectorAll("[data-member-search]").forEach(row=>row.classList.toggle("hidden",!row.dataset.memberSearch.includes(query) && !ids.has(row.dataset.memberId)));
  }catch(error){if(sequence===memberSearchSequence)toast(error.message,true);}
}
function memberPhoneLookup({name,inputId,label,required=false,selectedId=""}) {
  const member=state.data.profiles.find(m=>m.id===selectedId && m.role==="member");
  return `<div class="field span-2 member-lookup" data-member-lookup>
    <label class="field-label" for="${inputId}">${esc(label)}</label>
    <div class="member-lookup-input"><span class="member-lookup-icon" aria-hidden="true">⌕</span><input id="${inputId}" data-member-lookup-input type="tel" autocomplete="off" placeholder="輸入最少3個電話數字" value="${esc(member ? (can(state.profile,"phone.read") ? member.phone || member.name : member.name) : "")}" ${required?"required":""}></div>
    <input type="hidden" name="${name}" data-member-lookup-value value="${esc(member?.id || "")}">
    <div class="member-lookup-results" data-member-lookup-results aria-live="polite"></div>
    <div class="member-lookup-selected" data-member-lookup-selected ${member?"":"hidden"}>${member?`已選擇：${esc(member.name)} <button type="button" data-action="clear-member-lookup">重新搜尋</button>`:""}</div>
  </div>`;
}
async function updateMemberLookupResults(event) {
  const input=event.target,lookup=input.closest("[data-member-lookup]"),results=lookup.querySelector("[data-member-lookup-results]"),selected=lookup.querySelector("[data-member-lookup-selected]"),value=lookup.querySelector("[data-member-lookup-value]");
  const query=input.value.trim(),sequence=Number(lookup.dataset.sequence||0)+1;lookup.dataset.sequence=String(sequence);
  value.value="";selected.hidden=true;selected.innerHTML="";
  if(lookup.closest("#sale-form")){state.modal.memberId="";state.modal.couponId=null;lookup.closest("form").querySelector('[type="submit"]').disabled=true;}
  if(!query){results.innerHTML="";return;}
  if(normalizePhoneSearch(query).length<3){results.innerHTML='<p class="member-lookup-hint">請輸入最少3個電話數字。</p>';return;}
  results.innerHTML='<p class="member-lookup-hint">搜尋中…</p>';
  try{
    const matches=api.backendMode ? await api.searchMembers(query) : findMembersByPhone(state.data.profiles,query);
    if(lookup.dataset.sequence!==String(sequence)||!input.isConnected)return;
    results.innerHTML=matches.length ? matches.map(m=>`<button class="member-lookup-result" type="button" data-action="select-member-lookup" data-member-id="${esc(m.id)}"><span>${esc(m.name)}</span>${can(state.profile,"phone.read")?`<strong>${esc(m.phone || "")}</strong>`:""}</button>`).join("") : '<p class="member-lookup-hint no-result">找不到會員，請核對電話。</p>';
  }catch(error){if(input.isConnected && lookup.dataset.sequence===String(sequence))results.textContent=error.message;}
}
function selectMemberLookup(target) {
  const lookup=target.closest("[data-member-lookup]"),member=state.data.profiles.find(m=>m.id===target.dataset.memberId && m.role==="member");if(!member)return;
  if(lookup.closest("#sale-form")){Object.assign(state.modal,{memberId:member.id,appointmentId:null,couponId:null,requestId:crypto.randomUUID()});render();return;}
  lookup.dataset.sequence=String(Number(lookup.dataset.sequence||0)+1);
  lookup.querySelector("[data-member-lookup-input]").value=can(state.profile,"phone.read")?member.phone || member.name:member.name;
  lookup.querySelector("[data-member-lookup-value]").value=member.id;
  lookup.querySelector("[data-member-lookup-results]").innerHTML="";
  const selected=lookup.querySelector("[data-member-lookup-selected]");selected.hidden=false;
  selected.innerHTML=`<span>已選擇：<strong>${esc(member.name)}</strong>${can(state.profile,"phone.read")?` · ${esc(member.phone || "")}`:""}</span><button type="button" data-action="clear-member-lookup">重新搜尋</button>`;
}
function clearMemberLookup(target) {
  const lookup=target.closest("[data-member-lookup]");
  if(lookup.closest("#sale-form")){Object.assign(state.modal,{memberId:"",appointmentId:null,couponId:null,requestId:crypto.randomUUID()});render();root.querySelector("#sale-member-phone")?.focus();return;}
  lookup.dataset.sequence=String(Number(lookup.dataset.sequence||0)+1);
  const input=lookup.querySelector("[data-member-lookup-input]");input.value="";
  lookup.querySelector("[data-member-lookup-value]").value="";lookup.querySelector("[data-member-lookup-results]").innerHTML="";
  const selected=lookup.querySelector("[data-member-lookup-selected]");selected.hidden=true;selected.innerHTML="";input.focus();
}

async function busy(button, fn) {
  const label=button?.innerHTML; if(button){button.disabled=true;button.innerHTML='<span class="spinner"></span>';}
  try { await fn(); } catch(error){toast(error.message,true);}
  finally { if(button&&button.isConnected){button.disabled=false;button.innerHTML=label;} }
}

function memberBalance(memberId) { const wallet=state.data.rewardWallets?.[memberId],member=state.data.profiles.find(m=>m.id===memberId);return wallet ? rewardStatus(wallet).stampProgress : member?.import_opening ? member.import_opening.stamps ?? "" : state.data.stamps.filter(item=>item.member_id===memberId).reduce((sum,item)=>sum+Number(item.delta),0); }
function memberName(id) { return state.data.profiles?.find(item=>item.id===id)?.name || "會員"; }
function serviceName(id) { return state.data.catalog?.find(item=>item.id===id)?.name || "服務"; }
function stylistName(id) { return state.data.stylists?.find(item=>item.id===id)?.name || "髮型師"; }
function assistantName(id) { return state.data.assistants?.find(item=>item.id===id)?.name || "髮型助理"; }
function saleTeamText(item) {
  const team = [];
  if (item.stylist_id) team.push(`髮型師 ${stylistName(item.stylist_id)}`);
  if (item.assistant_id) team.push(`髮型助理 ${assistantName(item.assistant_id)}`);
  return team.length ? team.join("、") : "未記錄";
}
function statusClass(status) { return status.replace("_","-"); }
function stampType(type) { return ({spending:"消費印花",birthday:"生日獎賞",referral:"介紹朋友",redemption:"兌換優惠",admin_adjustment:"管理員調整",opening_balance:"匯入起始印花"})[type]||type; }
function statCard(label,value,hint){return `<section class="card stat"><span class="label">${label}</span><strong class="value">${value}</strong><span class="hint">${hint}</span></section>`;}
function profileRow(label,value){return `<div class="list-item"><span class="muted">${label}</span><strong>${esc(value)}</strong></div>`;}
function empty(text){return `<div class="empty">${text}</div>`;}
function todayText(){return new Intl.DateTimeFormat("zh-HK",{dateStyle:"full",timeZone:"Asia/Hong_Kong"}).format(new Date());}
function localDate(date){
  const parts=new Intl.DateTimeFormat("en-CA",{timeZone:"Asia/Hong_Kong",year:"numeric",month:"2-digit",day:"2-digit"}).formatToParts(date);
  const values=Object.fromEntries(parts.map(part=>[part.type,part.value]));
  return `${values.year}-${values.month}-${values.day}`;
}
function closeMenu(){document.querySelector("#sidebar")?.classList.remove("open");}
function toast(message,error=false){toastEl.textContent=message;toastEl.className=`toast show ${error?"error":""}`;clearTimeout(toast.timer);toast.timer=setTimeout(()=>toastEl.className="toast",3200);}
function esc(value){return String(value??"").replace(/[&<>'"]/g,char=>({"&":"&amp;","<":"&lt;",">":"&gt;","'":"&#39;",'"':"&quot;"})[char]);}
