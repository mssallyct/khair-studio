import { DemoStore } from "./demo-store.js";
import { normalizeBirthday, toHongKongIso } from "./rules.js";
import { BackendApi } from "./backend-api.js";

const SESSION_KEY = "khair-supabase-session";

export class KhairApi {
  constructor(config = {}) {
    if(config.backendUrl) return new BackendApi(config);
    if(config.requiresBackend) throw new Error("後端尚未設定，已停止載入；不會轉用本機示範資料。");
    this.config = config;
    this.demoMode = config.demoMode !== false || !config.supabaseUrl || !config.supabaseAnonKey;
    this.demo = this.demoMode ? new DemoStore() : null;
    this.session = this.demoMode ? null : loadStoredSession();
  }

  async signIn(username, password) {
    if (this.demoMode) return this.demo.signIn(username, password);
    const session = await this.authRequest(`/token?grant_type=password`, { email: username, password });
    this.setSession(session); return session;
  }

  async signUp() {
    throw new Error("此系統不設會員自行註冊。");
  }

  async signOut() {
    if (this.demoMode) return this.demo.signOut();
    const headers = this.session?.access_token ? this.headers() : null;
    this.setSession(null);
    if (headers) {
      const response = await fetch(`${this.config.supabaseUrl}/auth/v1/logout`, {
        method: "POST", headers, keepalive: true
      });
      if (!response.ok && response.status !== 401) throw new Error("伺服器暫時未能確認登出。");
    }
  }

  async getSession() { return this.demoMode ? this.demo.getSession() : this.session; }

  async getProfile() {
    if (this.demoMode) return this.demo.getProfile();
    if (!this.session?.user?.id) return null;
    const rows = await this.rest(`/profiles?id=eq.${encodeURIComponent(this.session.user.id)}&select=*`);
    return rows[0] || null;
  }

  async getCatalog() {
    if (this.demoMode) return this.demo.getCatalog();
    return this.rest(`/catalog?active=eq.true&order=sort_order.asc&select=*`);
  }

  async getStylists() {
    if (this.demoMode) return this.demo.getStylists();
    return this.rest(`/stylists?active=eq.true&order=name.asc&select=*`);
  }

  async getAssistants() {
    if (this.demoMode) return this.demo.getAssistants();
    return this.rest(`/assistants?active=eq.true&order=name.asc&select=*`);
  }

  async getMemberDashboard(memberId) {
    if (this.demoMode) return this.demo.getMemberDashboard(memberId);
    const [appointments, sales, stamps, catalog, stylists, assistants, balanceRows] = await Promise.all([
      this.rest(`/appointments?member_id=eq.${memberId}&order=start_at.desc&select=*`),
      this.restAll(`/sales?member_id=eq.${memberId}&order=completed_at.desc,id.desc&select=*`),
      this.restAll(`/stamp_ledger?member_id=eq.${memberId}&order=created_at.desc,id.desc&select=*`),
      this.getCatalog(), this.getStylists(), this.getAssistants(),
      this.rest(`/member_stamp_balances?member_id=eq.${memberId}&select=balance`)
    ]);
    return { appointments, sales, stamps, catalog, stylists, assistants, balance: Number(balanceRows[0]?.balance || 0) };
  }

  async createAppointment({ memberId, stylistId, serviceId, date, time, note, status = "pending" }) {
    if (this.demoMode) return this.demo.createAppointment({ memberId, stylistId, serviceId, date, time, note, status });
    const catalog = await this.getCatalog();
    const service = catalog.find(item => item.id === serviceId);
    const startAt = toHongKongIso(date, time);
    const endAt = new Date(new Date(startAt).getTime() + Number(service.duration_minutes) * 60000).toISOString();
    const rows = await this.rest(`/appointments`, { method: "POST", body: { member_id: memberId, stylist_id: stylistId, service_id: serviceId, start_at: startAt, end_at: endAt, note: note || "", status: status === "confirmed" ? "confirmed" : "pending" }, prefer: "return=representation" });
    return rows[0];
  }

  async createCatalogItem({ name, kind, price, durationMinutes }) {
    if (this.demoMode) return this.demo.createCatalogItem({ name, kind, price, durationMinutes });
    const rows = await this.rest(`/catalog`, { method: "POST", body: { name: String(name || "").trim(), kind: kind === "product" ? "product" : "service", price: Number(price), duration_minutes: kind === "product" ? 0 : Number(durationMinutes), active: true }, prefer: "return=representation" });
    return rows[0];
  }

  async updateCatalogItem(id, { name, kind, price, durationMinutes }) {
    if (this.demoMode) return this.demo.updateCatalogItem(id, { name, kind, price, durationMinutes });
    const rows = await this.rest(`/catalog?id=eq.${encodeURIComponent(id)}`, { method: "PATCH", body: { name: String(name || "").trim(), kind: kind === "product" ? "product" : "service", price: Number(price), duration_minutes: kind === "product" ? 0 : Number(durationMinutes) }, prefer: "return=representation" });
    return rows[0];
  }

  async deleteCatalogItem(id) {
    if (this.demoMode) return this.demo.deleteCatalogItem(id);
    const rows = await this.rest(`/catalog?id=eq.${encodeURIComponent(id)}`, { method: "PATCH", body: { active: false }, prefer: "return=representation" });
    return rows[0];
  }

  async createStylist(name) {
    if (this.demoMode) return this.demo.createStylist(name);
    const rows = await this.rest(`/stylists`, { method: "POST", body: { name: String(name || "").trim(), active: true }, prefer: "return=representation" });
    return rows[0];
  }

  async deleteStylist(id) {
    if (this.demoMode) return this.demo.deleteStylist(id);
    const rows = await this.rest(`/stylists?id=eq.${encodeURIComponent(id)}`, { method: "PATCH", body: { active: false }, prefer: "return=representation" });
    return rows[0];
  }

  async createAssistant(name) {
    if (this.demoMode) return this.demo.createAssistant(name);
    const rows = await this.rest(`/assistants`, { method: "POST", body: { name: String(name || "").trim(), active: true }, prefer: "return=representation" });
    return rows[0];
  }

  async deleteAssistant(id) {
    if (this.demoMode) return this.demo.deleteAssistant(id);
    const rows = await this.rest(`/assistants?id=eq.${encodeURIComponent(id)}`, { method: "PATCH", body: { active: false }, prefer: "return=representation" });
    return rows[0];
  }

  async cancelAppointment(id, memberId) {
    if (this.demoMode) return this.demo.cancelAppointment(id, memberId);
    const rows = await this.rest(`/appointments?id=eq.${id}&member_id=eq.${memberId}`, { method: "PATCH", body: { status: "cancelled" }, prefer: "return=representation" });
    return rows[0];
  }

  async getAdminDashboard() {
    if (this.demoMode) return this.demo.getAdminDashboard();
    const [profiles, appointments, sales, saleItems, stamps, referrals, catalog, stylists, assistants, settings] = await Promise.all([
      this.restAll(`/profiles?order=created_at.desc,id.desc&select=*`),
      this.restAll(`/appointments?order=start_at.desc,id.desc&select=*`),
      this.restAll(`/sales?order=completed_at.desc,id.desc&select=*`),
      this.restAll(`/sale_items?order=id.asc&select=*`),
      this.restAll(`/stamp_ledger?order=created_at.desc,id.desc&select=*`),
      this.restAll(`/referrals?order=created_at.desc,id.desc&select=*`),
      this.rest(`/catalog?order=sort_order.asc&select=*`), this.rest(`/stylists?order=name.asc&select=*`), this.rest(`/assistants?order=name.asc&select=*`),
      this.rest(`/settings?order=key.asc&select=*`)
    ]);
    return { profiles, appointments, sales, saleItems, stamps, referrals, auditLog: [], catalog, stylists, assistants, settings };
  }

  async createMember({ name, phone, email, birthday, referrerId, adminId, joinedDate }) {
    if (this.demoMode) return this.demo.createMember({ name, phone, email, birthday, referrerId, adminId, joinedDate });
    if (joinedDate) throw new Error("新版入會日期尚待後端更新；未有建立會員。");
    const monthDay = normalizeBirthday(birthday);
    return this.rpc("create_member", {
      p_name: name,
      p_phone: phone,
      p_email: email || null,
      // The existing SQL date column requires a year: 2000 is a leap-year
      // transport placeholder, never a member's birth year or a displayed age.
      p_birthday: monthDay ? `2000-${monthDay}` : null,
      p_referrer_id: referrerId || null
    });
  }

  async updateAppointmentStatus(id, status) {
    if (this.demoMode) return this.demo.updateAppointmentStatus(id, status);
    const rows = await this.rest(`/appointments?id=eq.${id}`, { method: "PATCH", body: { status }, prefer: "return=representation" });
    return rows[0];
  }

  async adjustStamps({ memberId, delta, reason, adminId }) {
    if (this.demoMode) return this.demo.adjustStamps({ memberId, delta, reason, adminId });
    return this.rpc("adjust_stamps", { p_member_id: memberId, p_delta: Number(delta), p_reason: reason });
  }

  async completeSale({ memberId, appointmentId, stylistId, assistantId, items, requestedRedemption, adminId }) {
    if (this.demoMode) return this.demo.completeSale({ memberId, appointmentId, stylistId, assistantId, items, requestedRedemption, adminId });
    return this.rpc("complete_sale", { p_member_id: memberId, p_appointment_id: appointmentId || null, p_items: items.map(item => ({ kind: item.kind, name: item.name, quantity: Number(item.quantity), unit_price: Number(item.unitPrice) })), p_redeem_stamps: Number(requestedRedemption) || 0, p_stylist_id: stylistId, p_assistant_id: assistantId || null });
  }

  async rpc(name, body) { return this.rest(`/rpc/${name}`, { method: "POST", body, prefer: "return=representation" }); }

  async restAll(path) {
    // Supabase applies a per-response row limit. Read every page so older
    // revenue and stamps cannot silently disappear as the history grows.
    const rows = [];
    const firstIds = new Set();
    for (;;) {
      const page = await this.rest(`${path}${path.includes("?") ? "&" : "?"}limit=500&offset=${rows.length}`);
      if (!Array.isArray(page)) throw new Error("資料讀取不完整，請重新同步。");
      if (!page.length) return rows;
      if (firstIds.has(page[0].id)) throw new Error("未能讀取完整歷史紀錄，請重新同步。");
      firstIds.add(page[0].id);
      rows.push(...page);
    }
  }

  async authRequest(path, body) {
    const response = await fetch(`${this.config.supabaseUrl}/auth/v1${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", apikey: this.config.supabaseAnonKey },
      body: JSON.stringify(body)
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.msg || data.error_description || data.message || "登入失敗。");
    return data;
  }

  async rest(path, { method = "GET", body, prefer } = {}) {
    const response = await fetch(`${this.config.supabaseUrl}/rest/v1${path}`, {
      method,
      headers: { ...this.headers(), ...(prefer ? { Prefer: prefer } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body)
    });
    const text = await response.text();
    const data = text ? JSON.parse(text) : null;
    if (!response.ok) throw new Error(data?.message || data?.hint || "資料操作失敗。");
    return data;
  }

  headers() {
    return { "Content-Type": "application/json", apikey: this.config.supabaseAnonKey, Authorization: `Bearer ${this.session?.access_token || this.config.supabaseAnonKey}` };
  }

  setSession(session) {
    this.session = session;
    if (session) localStorage.setItem(SESSION_KEY, JSON.stringify(session)); else localStorage.removeItem(SESSION_KEY);
  }
}

function loadStoredSession() {
  try { return JSON.parse(localStorage.getItem(SESSION_KEY)); } catch { return null; }
}
