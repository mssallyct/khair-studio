import { normalizePhoneSearch } from "./member-search.js";
import { hongKongDateKey } from "./rules.js";

const unassignedStaffId = "__unassigned__";
const monthFormat = /^(?!0000)\d{4}-(0[1-9]|1[0-2])$/;
const moneyFormat = /^(?:\d+(?:\.\d{1,2})?|\.\d{1,2})$/;

function moneyCents(value) {
  return Math.round((Number(value) + Number.EPSILON) * 100);
}

// Preserve the workbook's all-record ordering and running total.
export function revenueHistory(sales = []) {
  const sorted = [...sales].sort((a, b) =>
    new Date(a.completed_at) - new Date(b.completed_at) || String(a.id).localeCompare(String(b.id))
  );
  let cumulativeCents = 0;
  return sorted.map(sale => {
    cumulativeCents += moneyCents(sale.final_amount || 0);
    return { sale, cumulative: cumulativeCents / 100 };
  });
}

function previousMonthOf(month) {
  const previous = new Date(`${month}-01T00:00:00Z`);
  previous.setUTCMonth(previous.getUTCMonth() - 1);
  return previous.toISOString().slice(0, 7);
}

function staffOptions(byId, rows, field, unknownLabel, unassignedLabel) {
  const ids = new Set([...byId.keys(), ...rows.map(row => row[field])]);
  return [...ids].filter(Boolean).map(id => ({
    id,
    name: id === unassignedStaffId ? unassignedLabel : byId.get(id)?.name || `${unknownLabel}（${id}）`
  })).sort((a, b) => a.name.localeCompare(b.name, "zh-HK") || a.id.localeCompare(b.id));
}

export function prepareRevenueReport(data = {}, now = new Date()) {
  const currentMonth = hongKongDateKey(now).slice(0, 7);
  if (!monthFormat.test(currentMonth)) throw new Error("無效的統計日期。");

  const profiles = data.profiles || [];
  const members = profiles.filter(profile => profile.role === "member");
  const membersById = new Map(members.map(profile => [profile.id, profile]));
  const newMembers = members.filter(member => !member.import_source && !member.import_opening);
  const newMemberIds = new Set(newMembers.map(member => member.id));
  const admins = new Map(profiles.filter(profile => profile.role === "admin").map(profile => [profile.id, profile]));
  const stylists = new Map((data.stylists || []).map(stylist => [stylist.id, stylist]));
  const assistants = new Map((data.assistants || []).map(assistant => [assistant.id, assistant]));
  const serviceSales = new Set((data.saleItems || []).filter(item => item.kind === "service").map(item => item.sale_id));

  const saleMonths = new Map();
  const validSales = (data.sales || []).filter(sale => {
    const amount = sale.final_amount;
    if ((typeof amount !== "number" && typeof amount !== "string") || String(amount).trim() === "") return false;
    if (Number(amount) < 0 || !Number.isSafeInteger(moneyCents(amount))) return false;
    const month = hongKongDateKey(sale.completed_at).slice(0, 7);
    if (!monthFormat.test(month)) return false;
    saleMonths.set(sale, month);
    return true;
  });
  const firstServiceMonth = new Map();
  const rows = revenueHistory(validSales).map(({ sale, cumulative }) => {
    const member = membersById.get(sale.member_id);
    const admin = admins.get(sale.completed_by);
    const month = saleMonths.get(sale);
    const firstService = newMemberIds.has(sale.member_id) && serviceSales.has(sale.id) && !firstServiceMonth.has(sale.member_id);
    if (firstService) firstServiceMonth.set(sale.member_id, month);

    return {
      id: sale.id,
      completedAt: sale.completed_at,
      month,
      memberId: sale.member_id || "",
      memberName: member?.name || "",
      phone: member?.phone || "",
      subtotal: (moneyCents(sale.subtotal ?? 0) || 0) / 100,
      discount: (moneyCents(sale.discount ?? 0) || 0) / 100,
      amount: moneyCents(sale.final_amount) / 100,
      cumulative,
      stylistId: sale.stylist_id || unassignedStaffId,
      stylistName: stylists.get(sale.stylist_id)?.name || "",
      assistantId: sale.assistant_id || unassignedStaffId,
      assistantName: assistants.get(sale.assistant_id)?.name || "",
      completedBy: admin?.username || admin?.name || "",
      firstService
    };
  });

  const registrations = newMembers.map(member => ({
    month: hongKongDateKey(member.joined_date || member.created_at).slice(0, 7),
    firstServiceMonth: firstServiceMonth.get(member.id) || ""
  })).filter(registration => monthFormat.test(registration.month));
  const months = new Set([
    currentMonth,
    previousMonthOf(currentMonth),
    ...saleMonths.values(),
    ...registrations.map(registration => registration.month)
  ]);

  return {
    currentMonth,
    months: [...months].sort((a, b) => b.localeCompare(a)),
    stylists: staffOptions(stylists, rows, "stylistId", "未知髮型師", "未指定髮型師"),
    assistants: staffOptions(assistants, rows, "assistantId", "未知助理", "未指定助理"),
    rows,
    registrations
  };
}

function parseBound(value) {
  const text = String(value ?? "").trim();
  if (!text) return null;
  if (!moneyFormat.test(text)) return NaN;
  const cents = moneyCents(text);
  return Number.isSafeInteger(cents) ? cents : NaN;
}

function totalsFor(rows) {
  let cents = 0;
  let newMembers = 0;
  const memberIds = new Set();
  for (const row of rows) {
    cents += moneyCents(row.amount);
    if (row.memberId) memberIds.add(row.memberId);
    if (row.firstService) newMembers++;
  }
  return {
    amount: cents / 100,
    orders: rows.length,
    members: memberIds.size,
    newMembers,
    average: rows.length ? Math.round(cents / rows.length) / 100 : 0
  };
}

function groupByStylist(rows) {
  const groups = new Map();
  for (const row of rows) {
    if (!groups.has(row.stylistId)) groups.set(row.stylistId, []);
    groups.get(row.stylistId).push(row);
  }
  return groups;
}

function newest(a, b) {
  return new Date(b.completedAt) - new Date(a.completedAt) || String(a.id).localeCompare(String(b.id));
}

const orders = {
  newest,
  oldest: (a, b) => new Date(a.completedAt) - new Date(b.completedAt) || String(a.id).localeCompare(String(b.id)),
  highest: (a, b) => b.amount - a.amount || newest(a, b),
  lowest: (a, b) => a.amount - b.amount || newest(a, b)
};

export function filterRevenueReport(prepared, filters = {}) {
  const month = filters.month ?? prepared.currentMonth;
  const validMonth = typeof month === "string" && (month === "" || monthFormat.test(month));
  const previousMonth = validMonth && month ? previousMonthOf(month) : "";
  const minimum = parseBound(filters.min);
  const maximum = parseBound(filters.max);
  let error = "";
  if (!validMonth) error = "請選擇有效月份。";
  else if (Number.isNaN(minimum) || Number.isNaN(maximum)) error = "請輸入有效實收金額（最少 HK$0，最多兩位小數）。";
  else if (minimum !== null && maximum !== null && minimum > maximum) error = "最低實收金額不可高於最高實收金額。";

  const query = String(filters.query ?? "").normalize("NFKC").trim().toLowerCase();
  const phoneQuery = /^[+\d\s()-]+$/.test(query) ? normalizePhoneSearch(query) : "";
  const rows = [];
  const previousRows = [];
  if (!error) {
    for (const row of prepared.rows) {
      if (month && row.month !== month && row.month !== previousMonth) continue;
      if (filters.firstOnly && !row.firstService) continue;
      if (filters.stylistId && row.stylistId !== filters.stylistId) continue;
      if (filters.assistantId && row.assistantId !== filters.assistantId) continue;
      const cents = moneyCents(row.amount);
      if (minimum !== null && cents < minimum || maximum !== null && cents > maximum) continue;
      if (query &&
          !String(row.memberName).normalize("NFKC").toLowerCase().includes(query) &&
          !String(row.id).toLowerCase().includes(query) &&
          !(phoneQuery && normalizePhoneSearch(row.phone).includes(phoneQuery))) continue;

      if (month && row.month === previousMonth) previousRows.push(row);
      else rows.push(row);
    }
  }

  rows.sort(Object.hasOwn(orders, filters.sort) ? orders[filters.sort] : newest);
  const currentGroups = groupByStylist(rows);
  const previousGroups = groupByStylist(previousRows);
  const names = new Map(prepared.stylists.map(stylist => [stylist.id, stylist.name]));
  const byStylist = [...new Set([...currentGroups.keys(), ...previousGroups.keys()])].map(id => ({
    id,
    name: names.get(id),
    totals: totalsFor(currentGroups.get(id) || []),
    previous: totalsFor(previousGroups.get(id) || [])
  })).sort((a, b) => b.totals.amount - a.totals.amount || b.previous.amount - a.previous.amount || a.name.localeCompare(b.name, "zh-HK"));

  // Registrations are a shop-wide cohort. A member with no first service by
  // the selected month's end is not attributed to a stylist for that month.
  const registrations = prepared.registrations.filter(registration => !month || registration.month === month);
  const unassigned = registrations.filter(registration =>
    !registration.firstServiceMonth || month && registration.firstServiceMonth > month
  ).length;

  return {
    month,
    previousMonth,
    rows,
    totals: totalsFor(rows),
    previous: totalsFor(previousRows),
    byStylist,
    joined: registrations.length,
    unassigned,
    error
  };
}
