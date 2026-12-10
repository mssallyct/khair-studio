import { APPOINTMENT_LABELS, birthdayStampAward, calculateSale, hongKongDateKey, isValidBusinessSlot, normalizeBirthday, normalizeHongKongPhone, toHongKongIso } from "./rules.js";
import { buildServiceCatalog, prepareServiceCatalogUpdate, SERVICE_CATALOG_BACKUP_KEY, SERVICE_CATALOG_REVISION } from "./service-catalog.js";
import { dateOnly, membershipYear } from "./loyalty-v2.js";
import { normalizeRemarks } from "./member-remarks.js";

const STORAGE_KEY = "khair-demo-v1";
const CREDENTIALS_KEY = "khair-admin-credentials-v2";
const OPEN_APPOINTMENT_STATUSES = ["pending", "confirmed"];

export class AppointmentConflictError extends Error {}

const ADMIN_IDENTITIES = {
  sally: {
    profileId: "admin-sally",
    name: "Sally"
  },
  howood: {
    profileId: "admin-howood",
    name: "Howood"
  }
};

export class DemoStore {
  constructor({ accounts = ADMIN_IDENTITIES, credentialIterations = 310000 } = {}) {
    this.accounts = accounts;
    this.credentialIterations = credentialIterations;
    this.data = this.read();
    this.savedData = JSON.stringify(this.data);
    this.session = null;
  }

  read() {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw !== null) {
      let existing;
      try { existing = JSON.parse(raw); }
      catch { throw new Error("儲存資料無法讀取，原有資料未被覆蓋。請勿清除網站資料，請先聯絡管理員協助復原。"); }
      if (!existing?.profiles?.length || !Array.isArray(existing.sales)) throw new Error("儲存資料不完整，已停止載入以保護原有紀錄。請勿清除網站資料。");
      const migrated = migrateData(existing, this.accounts);
      localStorage.setItem(STORAGE_KEY, JSON.stringify(migrated));
      return migrated;
    }
    const seeded = seedData(this.accounts);
    localStorage.setItem(STORAGE_KEY, JSON.stringify(seeded));
    return seeded;
  }

  save() {
    const next = JSON.stringify(this.data);
    try {
      if (localStorage.getItem(STORAGE_KEY) !== this.savedData) {
        throw new Error("資料已由另一個分頁更新，請重新整理網頁後再操作。");
      }
      localStorage.setItem(STORAGE_KEY, next);
    } catch (error) {
      this.data = JSON.parse(this.savedData);
      if (error.message.includes("另一個分頁")) throw error;
      throw new Error("未能儲存，本次操作未完成。請勿重複收款或清除網站資料；請先匯出 Excel 備份並檢查裝置儲存空間。");
    }
    this.savedData = next;
  }
  id(prefix) { return `${prefix}-${crypto.randomUUID()}`; }

  actor() {
    const profile = this.data.profiles.find(item => item.id === this.session?.user?.id && item.role === "admin" && item.active);
    if (!profile) throw new Error("請先登入管理員帳戶。");
    return profile;
  }

  audit({ action, label, targetType, targetId, summary }) {
    const actor = this.actor();
    const row = {
      id: this.id("audit"),
      actor_id: actor.id,
      actor_username: actor.username,
      actor_name: actor.name,
      action,
      action_label: label,
      target_type: targetType,
      target_id: targetId || null,
      summary: summary || "",
      created_at: new Date().toISOString()
    };
    this.data.auditLog.push(row);
    return row;
  }

  readCredentials() {
    try {
      const value = JSON.parse(localStorage.getItem(CREDENTIALS_KEY));
      if (value?.accounts) return value;
    } catch {}
    return { version: 1, accounts: {} };
  }

  async signIn(username, password) {
    const normalizedUsername = String(username || "").trim().toLowerCase();
    const account = this.accounts[normalizedUsername];
    if (!account) throw new Error("登入名稱或密碼不正確。");
    const enteredPassword = String(password || "");
    if (enteredPassword.length < 8) throw new Error("登入名稱或密碼不正確。");
    const credentials = this.readCredentials();
    let credential = credentials.accounts?.[normalizedUsername];
    if (!credential) {
      credential = await createPasswordCredential(enteredPassword, this.credentialIterations);
      credentials.accounts[normalizedUsername] = credential;
      localStorage.setItem(CREDENTIALS_KEY, JSON.stringify(credentials));
    }
    const valid = await verifyPassword(enteredPassword, credential);
    if (!valid) throw new Error("登入名稱或密碼不正確。");
    const profile = this.data.profiles.find(item => item.id === account.profileId && item.role === "admin" && item.active);
    if (!profile) throw new Error("此管理員帳戶已停用。");
    this.session = { access_token: "demo", user: { id: profile.id, username: normalizedUsername } };
    try { this.applyServiceCatalogUpdate(); }
    catch (error) { this.session = null; throw error; }
    return this.session;
  }

  applyServiceCatalogUpdate() {
    const actor = this.actor();
    const prepared = prepareServiceCatalogUpdate(this.data, actor.id, new Date().toISOString());
    if (!prepared) return false;
    // Preserve the entire pre-replacement state locally before the single atomic
    // main-data write. Never overwrite an existing backup or a newer tab's data.
    if (localStorage.getItem(STORAGE_KEY) !== this.savedData) throw new Error("資料已由另一個分頁更新，請重新整理網頁後再操作。");
    try {
      if (localStorage.getItem(SERVICE_CATALOG_BACKUP_KEY) === null) localStorage.setItem(SERVICE_CATALOG_BACKUP_KEY, this.savedData);
    } catch {
      throw new Error("未能備份原有紀錄，已停止價目更新；請勿清除網站資料。");
    }
    this.data = prepared.data;
    try {
      this.audit({ action: "catalog.replaced", label: "更新服務價目", targetType: "服務清單", targetId: SERVICE_CATALOG_REVISION, summary: `停用 ${prepared.update.archived_count} 個舊服務，加入 ${prepared.update.added_count} 個新服務；產品、過往消費及預約保持原樣。` });
      this.save();
    } catch (error) {
      this.data = JSON.parse(this.savedData);
      throw error;
    }
    return true;
  }

  async signUp() {
    throw new Error("此系統不設會員自行註冊。");
  }

  async createMember({ name, phone, email, birthday, referrerId, adminId, joinedDate, remarks }) {
    const actor = this.actor();
    const joined = dateOnly(joinedDate || hongKongDateKey(new Date()));
    membershipYear(joined);
    const normalizedPhone = normalizeHongKongPhone(phone);
    const normalizedEmail = String(email || "").trim().toLowerCase();
    const normalizedBirthday = normalizeBirthday(birthday);
    const memberName = String(name || "").trim();
    if (!memberName) throw new Error("請輸入會員姓名。");
    if (this.data.profiles.some(item => item.role === "member" && String(item.phone || "").replace(/\D/g, "") === normalizedPhone.replace(/\D/g, ""))) throw new Error("此電話已登記會員。");
    if (normalizedEmail && this.data.profiles.some(item => String(item.email || "").toLowerCase() === normalizedEmail)) throw new Error("此電郵已登記。");
    const profile = { id: this.id("member"), email: normalizedEmail || null, name: memberName, phone: normalizedPhone, birthday: normalizedBirthday, referral_code: randomCode(memberName), role: "member", active: true, joined_date: joined, created_by: actor.id, created_at: new Date().toISOString() };
    profile.remarks=normalizeRemarks(remarks);
    this.data.profiles.push(profile);
    if (referrerId) {
      const referrer = this.data.profiles.find(item => item.id === referrerId && item.role === "member");
      if (referrer) this.data.referrals.push({ id: this.id("ref"), referrer_id: referrer.id, referred_member_id: profile.id, awarded_at: null });
    }
    this.audit({ action: "member.created", label: "新增會員", targetType: "會員", targetId: profile.id, summary: `${profile.name} · ${profile.phone}` });
    this.save();
    return profile;
  }

  async signOut() { this.session = null; }
  async getSession() { return this.session; }
  async getProfile() { return this.data.profiles.find(item => item.id === this.session?.user?.id) || null; }
  async getCatalog() { return this.data.catalog.filter(item => item.active !== false); }
  async getStylists() { return this.data.stylists.filter(item => item.active !== false); }
  async getAssistants() { return this.data.assistants.filter(item => item.active !== false); }
  stampBalance(memberId) { return this.data.stampLedger.filter(item => item.member_id === memberId).reduce((sum, item) => sum + item.delta, 0); }

  async getMemberDashboard(memberId) {
    const appointments = this.data.appointments.filter(item => item.member_id === memberId).sort(byNewest("start_at"));
    const sales = this.data.sales.filter(item => item.member_id === memberId).sort(byNewest("completed_at"));
    const stamps = this.data.stampLedger.filter(item => item.member_id === memberId).sort(byNewest("created_at"));
    return { appointments, sales, stamps, balance: this.stampBalance(memberId), catalog: await this.getCatalog(), stylists: await this.getStylists(), assistants: await this.getAssistants() };
  }

  async createAppointment({ memberId, stylistId, serviceId, date, time, note, status = "pending" }) {
    const actor = this.actor();
    const member = this.data.profiles.find(item => item.id === memberId && item.role === "member" && item.active);
    const service = this.data.catalog.find(item => item.id === serviceId && item.active !== false);
    const stylist = this.data.stylists.find(item => item.id === stylistId && item.active);
    if (!member) throw new Error("請選擇有效會員。");
    if (!service || service.kind !== "service") throw new Error("請選擇有效服務。");
    if (!stylist) throw new Error("請選擇有效髮型師。");
    if (!date || !time) throw new Error("請選擇預約日期及時間。");
    if (!isValidBusinessSlot(time, service.duration_minutes)) throw new Error("預約必須在11:00至21:00營業時間內。");
    const startAt = toHongKongIso(date, time);
    const start = new Date(startAt).getTime();
    const end = start + service.duration_minutes * 60000;
    const item = { id: this.id("apt"), member_id: memberId, stylist_id: stylistId, service_id: serviceId, start_at: startAt, end_at: new Date(end).toISOString(), status: status === "confirmed" ? "confirmed" : "pending", note: note || "", created_by: actor.id, created_at: new Date().toISOString() };
    ensureAppointmentSlotAvailable(this.data.appointments, item);
    this.data.appointments.push(item);
    this.audit({ action: "appointment.created", label: "新增預約", targetType: "預約", targetId: item.id, summary: `${member.name} · ${service.name} · ${date} ${time}` });
    this.save(); return item;
  }

  catalogFields({ name, kind, price, durationMinutes }, excludeId = null) {
    const itemName = String(name || "").trim();
    const itemKind = kind === "product" ? "product" : "service";
    const itemPrice = Number(price);
    const duration = itemKind === "product" ? 0 : Number(durationMinutes);
    if (!itemName) throw new Error("請輸入項目名稱。");
    if (!Number.isFinite(itemPrice) || itemPrice < 0) throw new Error("請輸入有效價格。");
    if (itemKind === "service" && (!Number.isInteger(duration) || duration < 30 || duration % 30 !== 0)) throw new Error("服務時間必須以30分鐘為單位。");
    if (this.data.catalog.some(item => item.id !== excludeId && item.active !== false && item.kind === itemKind && item.name.trim().toLowerCase() === itemName.toLowerCase() && Number(item.price) === itemPrice)) throw new Error("同名稱及價錢的項目已存在。");
    return { name: itemName, kind: itemKind, price: itemPrice, duration_minutes: duration };
  }

  async createCatalogItem(input) {
    const actor = this.actor();
    const fields = this.catalogFields(input);
    const row = { id: this.id("catalog"), ...fields, active: true, sort_order: Math.max(0, ...this.data.catalog.map(item => Number(item.sort_order) || 0)) + 10, created_by: actor.id, created_at: new Date().toISOString() };
    this.data.catalog.push(row);
    this.audit({ action: "catalog.created", label: "新增項目", targetType: row.kind === "product" ? "產品" : "服務", targetId: row.id, summary: `${row.name} · HK$${row.price}` });
    this.save(); return row;
  }

  async updateCatalogItem(id, input) {
    const actor = this.actor();
    const item = this.data.catalog.find(row => row.id === id && row.active !== false);
    if (!item) throw new Error("找不到服務或產品項目。");
    const before = `${item.name} · HK$${item.price}`;
    Object.assign(item, this.catalogFields(input, id), { updated_by: actor.id, updated_at: new Date().toISOString() });
    this.audit({ action: "catalog.updated", label: "修改項目", targetType: item.kind === "product" ? "產品" : "服務", targetId: item.id, summary: `${before} → ${item.name} · HK$${item.price}` });
    this.save(); return item;
  }

  async deleteCatalogItem(id) {
    const actor = this.actor();
    const item = this.data.catalog.find(row => row.id === id && row.active !== false);
    if (!item) throw new Error("找不到服務或產品項目。");
    item.active = false;
    item.deleted_by = actor.id;
    item.deleted_at = new Date().toISOString();
    this.audit({ action: "catalog.deleted", label: "刪除項目", targetType: item.kind === "product" ? "產品" : "服務", targetId: item.id, summary: `${item.name} · HK$${item.price}` });
    this.save(); return item;
  }

  async createStylist(name) {
    const actor = this.actor();
    const stylistName = String(name || "").trim();
    if (!stylistName) throw new Error("請輸入髮型師名稱。");
    if (this.data.stylists.some(item => item.active !== false && item.name.trim().toLowerCase() === stylistName.toLowerCase())) throw new Error("此髮型師名稱已存在。");
    const row = { id: this.id("stylist"), name: stylistName, active: true, created_by: actor.id, created_at: new Date().toISOString() };
    this.data.stylists.push(row);
    this.audit({ action: "stylist.created", label: "新增髮型師", targetType: "髮型師", targetId: row.id, summary: row.name });
    this.save(); return row;
  }

  async deleteStylist(id) {
    const actor = this.actor();
    const item = this.data.stylists.find(row => row.id === id && row.active !== false);
    if (!item) throw new Error("找不到髮型師。");
    item.active = false;
    item.deleted_by = actor.id;
    item.deleted_at = new Date().toISOString();
    this.audit({ action: "stylist.deleted", label: "刪除髮型師", targetType: "髮型師", targetId: item.id, summary: item.name });
    this.save(); return item;
  }

  async createAssistant(name) {
    const actor = this.actor();
    const assistantName = String(name || "").trim();
    if (!assistantName) throw new Error("請輸入髮型助理名稱。");
    if (this.data.assistants.some(item => item.active !== false && item.name.trim().toLowerCase() === assistantName.toLowerCase())) throw new Error("此髮型助理名稱已存在。");
    const row = { id: this.id("assistant"), name: assistantName, active: true, created_by: actor.id, created_at: new Date().toISOString() };
    this.data.assistants.push(row);
    this.audit({ action: "assistant.created", label: "新增髮型助理", targetType: "髮型助理", targetId: row.id, summary: row.name });
    this.save(); return row;
  }

  async deleteAssistant(id) {
    const actor = this.actor();
    const item = this.data.assistants.find(row => row.id === id && row.active !== false);
    if (!item) throw new Error("找不到髮型助理。");
    item.active = false;
    item.deleted_by = actor.id;
    item.deleted_at = new Date().toISOString();
    this.audit({ action: "assistant.deleted", label: "刪除髮型助理", targetType: "髮型助理", targetId: item.id, summary: item.name });
    this.save(); return item;
  }

  async cancelAppointment(id, memberId) {
    const actor = this.actor();
    const item = this.data.appointments.find(a => a.id === id && a.member_id === memberId);
    if (!item) throw new Error("此預約不能取消。");
    if (!OPEN_APPOINTMENT_STATUSES.includes(item.status)) throw new AppointmentConflictError("預約狀態已變更，請重新整理後核對。");
    item.status = "cancelled"; item.updated_by = actor.id;
    this.audit({ action: "appointment.cancelled", label: "取消預約", targetType: "預約", targetId: item.id, summary: `${memberLabel(this.data, item.member_id)} · ${serviceLabel(this.data, item.service_id)}` });
    this.save(); return item;
  }

  async getAdminDashboard() {
    return {
      profiles: [...this.data.profiles],
      appointments: [...this.data.appointments].sort(byNewest("start_at")),
      sales: [...this.data.sales].sort(byNewest("completed_at")),
      saleItems: [...this.data.saleItems],
      stamps: [...this.data.stampLedger].sort(byNewest("created_at")),
      referrals: [...this.data.referrals],
      auditLog: [...this.data.auditLog].sort(byNewest("created_at")),
      catalog: [...this.data.catalog].sort((a,b) => Number(a.sort_order || 0) - Number(b.sort_order || 0)),
      stylists: [...this.data.stylists].sort((a,b) => a.name.localeCompare(b.name, "zh-HK")),
      assistants: [...this.data.assistants].sort((a,b) => a.name.localeCompare(b.name, "zh-HK")),
      settings: [
        { key: "business_hours", value: { open: "11:00", close: "21:00", days: [1,2,3,4,5,6,0] } },
        { key: "service_catalog_update", value: this.data.catalogUpdates?.[SERVICE_CATALOG_REVISION] || null },
        { key: "stamp_rules", value: { threshold: 600, four_stamp_discount: 0.10, eight_stamp_discount: 0.15, product_member_discount: 0.05, same_sale_redemption: true, earning_basis: "before_stamp_discount", service_required: true } }
      ]
    };
  }

  async updateAppointmentStatus(id, status) {
    const actor = this.actor();
    const item = this.data.appointments.find(a => a.id === id);
    if (!item) throw new Error("找不到預約。");
    if (typeof status !== "string" || !Object.hasOwn(APPOINTMENT_LABELS, status)) throw new Error("預約狀態無效。");
    const previousStatus = item.status;
    if (previousStatus === status) return item;
    if (!OPEN_APPOINTMENT_STATUSES.includes(previousStatus) || status === "pending") {
      throw new AppointmentConflictError("預約狀態已變更，請重新整理後核對。");
    }
    if (status === "confirmed" || status === "completed") ensureAppointmentSlotAvailable(this.data.appointments, item);
    item.status = status; item.updated_by = actor.id;
    this.audit({ action: "appointment.status_updated", label: "更新預約狀態", targetType: "預約", targetId: item.id, summary: `${memberLabel(this.data, item.member_id)} · ${statusLabel(previousStatus)} → ${statusLabel(status)}` });
    this.save(); return item;
  }

  async adjustStamps({ memberId, delta, reason, adminId }) {
    const actor = this.actor();
    const value = Number(delta);
    if (!Number.isInteger(value) || value === 0) throw new Error("請輸入非零整數印花數目。");
    if (!reason?.trim()) throw new Error("必須填寫調整原因。");
    if (this.stampBalance(memberId) + value < 0) throw new Error("印花結餘不足。");
    const row = { id: this.id("stamp"), member_id: memberId, delta: value, type: "admin_adjustment", reason: reason.trim(), sale_id: null, created_by: actor.id, created_at: new Date().toISOString() };
    this.data.stampLedger.push(row);
    this.audit({ action: "stamps.adjusted", label: "調整印花", targetType: "會員", targetId: memberId, summary: `${memberLabel(this.data, memberId)} · ${value > 0 ? "+" : ""}${value} · ${row.reason}` });
    this.save(); return row;
  }

  async completeSale({ memberId, appointmentId, stylistId, assistantId, items, requestedRedemption, adminId }) {
    const actor = this.actor();
    const profile = this.data.profiles.find(item => item.id === memberId && item.role === "member" && item.active !== false);
    if (!profile) throw new Error("找不到會員。");
    if (!Array.isArray(items) || !items.length || items.some(item => !Number.isInteger(Number(item.quantity)) || Number(item.quantity) <= 0 || !Number.isFinite(Number(item.unitPrice)) || Number(item.unitPrice) < 0)) throw new Error("請檢查消費項目的數量及單價。");
    if (items.some(item => item.catalogId != null && !this.data.catalog.some(row => row.id === item.catalogId && row.active !== false))) throw new Error("請為所有消費項目選擇現行服務或產品。");
    const appointment = appointmentId ? this.data.appointments.find(item => item.id === appointmentId && item.member_id === memberId) : null;
    if (appointmentId && !appointment) throw new Error("找不到此會員的相關預約。");
    if (appointment && !OPEN_APPOINTMENT_STATUSES.includes(appointment.status)) {
      throw new AppointmentConflictError("此預約已處理，請重新整理後核對。");
    }
    const selectedStylistId = stylistId || appointment?.stylist_id;
    const stylist = this.data.stylists.find(item => item.id === selectedStylistId && item.active !== false);
    if (!stylist) throw new Error("請選擇有效髮型師。");
    const assistant = assistantId ? this.data.assistants.find(item => item.id === assistantId && item.active !== false) : null;
    if (assistantId && !assistant) throw new Error("請選擇有效髮型助理。");
    const existingBalance = this.stampBalance(memberId);
    const saleDate = new Date();
    const birthdayStamps = birthdayStampAward(profile, this.data.stampLedger, saleDate);
    const summary = calculateSale(items, existingBalance, requestedRedemption ?? 0, birthdayStamps);
    if (summary.subtotal <= 0) throw new Error("實收項目金額必須大於0。");
    if (!summary.redemptionAllowed) throw new Error(summary.redemptionError);
    const sale = { id: this.id("sale"), member_id: memberId, appointment_id: appointmentId || null, stylist_id: stylist.id, assistant_id: assistant?.id || null, subtotal: summary.subtotal, discount: summary.discount, final_amount: summary.finalAmount, discount_label: summary.discountLabel, stamp_redeemed: summary.redemption.stamps, completed_by: actor.id, completed_at: saleDate.toISOString() };
    this.data.sales.push(sale);
    for (const item of items) this.data.saleItems.push({ id: this.id("line"), sale_id: sale.id, kind: item.kind, name: item.name, quantity: Number(item.quantity), unit_price: Number(item.unitPrice) });
    if (summary.earnedStamps) this.data.stampLedger.push({ id: this.id("stamp"), member_id: memberId, delta: summary.earnedStamps, type: "spending", reason: `使用印花前計印花金額 HK$${summary.stampEarningAmount}；實收 HK$${summary.finalAmount}`, sale_id: sale.id, created_by: actor.id, created_at: sale.completed_at });
    const year = hongKongDateKey(saleDate).slice(0, 4);
    if (summary.bonusStamps) this.data.stampLedger.push({ id: this.id("stamp"), member_id: memberId, delta: 1, type: "birthday", reason: `${year} 生日月份獎賞`, sale_id: sale.id, created_by: actor.id, created_at: sale.completed_at });
    if (summary.redemption.stamps) this.data.stampLedger.push({ id: this.id("stamp"), member_id: memberId, delta: -summary.redemption.stamps, type: "redemption", reason: summary.discountLabel, sale_id: sale.id, created_by: actor.id, created_at: sale.completed_at });
    const referral = this.data.referrals.find(item => item.referred_member_id === memberId && !item.awarded_at);
    if (referral && summary.stampEligible) {
      referral.awarded_at = sale.completed_at;
      this.data.stampLedger.push({ id: this.id("stamp"), member_id: referral.referrer_id, delta: 1, type: "referral", reason: `成功介紹 ${profile.name}`, sale_id: sale.id, created_by: actor.id, created_at: sale.completed_at });
    }
    if (appointmentId) {
      if (appointment) appointment.status = "completed";
    }
    this.audit({ action: "sale.completed", label: "完成消費", targetType: "消費", targetId: sale.id, summary: `${profile.name} · 髮型師 ${stylist.name}${assistant ? ` · 助理 ${assistant.name}` : ""} · 實收 HK$${summary.finalAmount}` });
    this.save(); return { sale, summary, balance: this.stampBalance(memberId) };
  }
}

function byNewest(key) { return (a, b) => new Date(b[key]) - new Date(a[key]); }
function randomCode(name) { return `${String(name || "KH").replace(/\s/g, "").slice(0,2).toUpperCase()}${Math.random().toString(36).slice(2,6).toUpperCase()}`; }

async function verifyPassword(password, account) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt: hexBytes(account.salt), iterations: account.iterations }, key, 256);
  const actual = new Uint8Array(bits);
  const expected = hexBytes(account.verifier);
  let difference = actual.length ^ expected.length;
  for (let index = 0; index < Math.max(actual.length, expected.length); index++) difference |= (actual[index] || 0) ^ (expected[index] || 0);
  return difference === 0;
}

async function createPasswordCredential(password, iterations) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations }, key, 256);
  return { salt: bytesHex(salt), verifier: bytesHex(new Uint8Array(bits)), iterations };
}

function hexBytes(value) {
  const pairs = String(value || "").match(/.{1,2}/g) || [];
  return Uint8Array.from(pairs.map(pair => Number.parseInt(pair, 16)));
}

function bytesHex(bytes) { return Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join(""); }

function migrateData(data, accounts) {
  data.auditLog = Array.isArray(data.auditLog) ? data.auditLog : [];
  data.saleItems = Array.isArray(data.saleItems) ? data.saleItems : [];
  data.assistants = Array.isArray(data.assistants) ? data.assistants : [];
  data.referrals = Array.isArray(data.referrals) ? data.referrals : [];
  data.stampLedger = Array.isArray(data.stampLedger) ? data.stampLedger : [];
  const firstAccount = Object.entries(accounts)[0];
  if (firstAccount) {
    const replacementId = firstAccount[1].profileId;
    for (const profile of data.profiles) if (profile.created_by === "admin-1") profile.created_by = replacementId;
    for (const item of data.appointments || []) {
      if (item.created_by === "admin-1") item.created_by = replacementId;
      if (item.updated_by === "admin-1") item.updated_by = replacementId;
    }
    for (const item of data.catalog || []) {
      if (item.active === undefined) item.active = true;
      if (item.created_by === "admin-1") item.created_by = replacementId;
      if (item.updated_by === "admin-1") item.updated_by = replacementId;
      if (item.deleted_by === "admin-1") item.deleted_by = replacementId;
    }
    for (const item of data.stylists || []) {
      if (item.active === undefined) item.active = true;
      if (item.created_by === "admin-1") item.created_by = replacementId;
      if (item.deleted_by === "admin-1") item.deleted_by = replacementId;
    }
    for (const item of data.assistants) {
      if (item.active === undefined) item.active = true;
      if (item.created_by === "admin-1") item.created_by = replacementId;
      if (item.deleted_by === "admin-1") item.deleted_by = replacementId;
    }
    for (const item of data.sales || []) if (item.completed_by === "admin-1") item.completed_by = replacementId;
    for (const item of data.stampLedger) if (item.created_by === "admin-1") item.created_by = replacementId;
    for (const item of data.auditLog) if (item.actor_id === "admin-1") item.actor_id = replacementId;
  }
  data.profiles = data.profiles.filter(profile => profile.id !== "admin-1");
  const now = new Date().toISOString();
  for (const [username, account] of Object.entries(accounts)) {
    const existing = data.profiles.find(profile => profile.id === account.profileId);
    const fields = { id: account.profileId, username, email: null, name: account.name, phone: "", birthday: null, referral_code: `ADMIN-${username.toUpperCase()}`, role: "admin", active: true };
    if (existing) Object.assign(existing, fields);
    else data.profiles.unshift({ ...fields, created_at: now });
  }
  return data;
}

function memberLabel(data, id) { return data.profiles.find(item => item.id === id)?.name || "會員"; }
function serviceLabel(data, id) { return data.catalog.find(item => item.id === id)?.name || "服務"; }
function statusLabel(status) { return APPOINTMENT_LABELS[status] || status; }

function ensureAppointmentSlotAvailable(appointments, appointment) {
  const start = new Date(appointment.start_at).getTime();
  const end = new Date(appointment.end_at).getTime();
  const conflict = appointments.some(item =>
    item.id !== appointment.id &&
    item.stylist_id === appointment.stylist_id &&
    !["cancelled", "no_show"].includes(item.status) &&
    start < new Date(item.end_at).getTime() &&
    end > new Date(item.start_at).getTime()
  );
  if (conflict) throw new AppointmentConflictError("此髮型師在所選時段已有預約，請選擇其他時間。");
}

function seedData(accounts) {
  const now = new Date();
  const tomorrow = new Date(now.getTime() + 86400000);
  const dayAfter = new Date(now.getTime() + 2 * 86400000);
  const isoAt = (date, hour) => { const d = new Date(date); d.setHours(hour, 0, 0, 0); return d.toISOString(); };
  return {
    profiles: [
      ...Object.entries(accounts).map(([username, account]) => ({ id: account.profileId, username, email: null, name: account.name, phone: "", birthday: null, referral_code: `ADMIN-${username.toUpperCase()}`, role: "admin", active: true, created_at: now.toISOString() })),
      { id: "member-1", email: null, name: "示範會員 A", phone: "", birthday: null, referral_code: "DEMOA", role: "member", active: true, created_at: now.toISOString() },
      { id: "member-2", email: null, name: "示範會員 B", phone: "", birthday: null, referral_code: "DEMOB", role: "member", active: true, created_at: now.toISOString() }
    ],
    stylists: [
      { id: "sty-a", name: "Hair Stylist A", active: true },
      { id: "sty-b", name: "Hair Stylist B", active: true },
      { id: "sty-c", name: "Hair Stylist C", active: true }
    ],
    assistants: [
      { id: "assistant-a", name: "Hair Assistant A", active: true },
      { id: "assistant-b", name: "Hair Assistant B", active: true }
    ],
    catalogUpdates: { [SERVICE_CATALOG_REVISION]: { applied_at: now.toISOString(), applied_by: null, archived_count: 0, added_count: 30, source: "initial_catalog" } },
    catalog: [
      ...buildServiceCatalog([], { createdAt: now.toISOString() }),
      { id: "prd-shampoo", name: "專業洗髮水", kind: "product", price: 260, duration_minutes: 0, active: true }
    ],
    appointments: [
      { id: "apt-1", member_id: "member-1", stylist_id: "sty-a", service_id: "svc-20261119-01", start_at: isoAt(tomorrow, 13), end_at: isoAt(tomorrow, 14), status: "pending", note: "", created_at: now.toISOString() },
      { id: "apt-2", member_id: "member-2", stylist_id: "sty-b", service_id: "svc-20261119-05", start_at: isoAt(dayAfter, 15), end_at: isoAt(dayAfter, 17), status: "confirmed", note: "", created_at: now.toISOString() }
    ],
    sales: [], saleItems: [], referrals: [],
    auditLog: [],
    stampLedger: [
      { id: "stamp-1", member_id: "member-1", delta: 3, type: "spending", reason: "過往消費印花", sale_id: null, created_by: Object.values(accounts)[0]?.profileId || null, created_at: now.toISOString() }
    ]
  };
}
