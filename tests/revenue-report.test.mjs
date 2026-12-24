import test from "node:test";
import assert from "node:assert/strict";
import { filterRevenueReport, prepareRevenueReport, revenueHistory } from "../js/revenue-report.js";

const now = new Date("2026-12-31T16:30:00Z");
const sale = (id, member_id, completed_at, final_amount, stylist_id = "current", assistant_id = "assistant") => ({
  id, member_id, completed_at, final_amount, stylist_id, assistant_id,
  completed_by: "admin", subtotal: 550, discount: 50
});
const member = (id, name, joined_date, extra = {}) => ({ id, name, joined_date, role: "member", ...extra });

function fixture() {
  return {
    profiles: [
      member("past", "Pat Set", "2026-11-10"),
      member("recent", "陳會員", "2026-12-20", { phone: "+852 6123 4567" }),
      member("joined-now", "新登記", "2027-01-02"),
      member("import", "匯入會員", "2027-01-02", { import_source: {} }),
      member("import-opening", "匯入會員乙", "2027-01-02", { import_opening: {} }),
      { id: "admin", name: "主管甲", username: "admin-fixture", role: "admin" }
    ],
    stylists: [{ id: "current", name: "現職髮型師" }, { id: "former", name: "舊髮型師", active: false }, { id: "never-used", name: "未有交易" }],
    assistants: [{ id: "assistant", name: "助理甲" }, { id: "former-assistant", name: "助理乙", active: false }],
    sales: [
      sale("jan-return", "past", "2027-01-03T05:00:00Z", 200.2, "current"),
      sale("jan-import", "import", "2027-01-05T05:00:00Z", 400.2),
      sale("dec-product", "recent", "2026-12-31T15:59:59Z", 20, "former", "former-assistant"),
      sale("jan-first-service", "recent", "2026-12-31T16:00:00Z", "100.01"),
      sale("jan-zero", "recent", "2026-12-31T16:00:00Z", 0, "current", "missing-assistant"),
      sale("jan-import-opening", "import-opening", "2027-01-06T05:00:00Z", 0),
      sale("jan-repeat", "recent", "2027-01-07T05:00:00Z", 50.5, "deleted-stylist"),
      sale("dec-first-service", "past", "2026-12-10T04:00:00Z", 100.05, "former", "former-assistant")
    ],
    saleItems: [
      { sale_id: "dec-product", kind: "product" },
      { sale_id: "jan-zero", kind: "product" },
      ...["jan-return", "jan-import", "jan-first-service", "jan-import-opening", "jan-repeat", "dec-first-service"].map(sale_id => ({ sale_id, kind: "service" }))
    ]
  };
}

test("用香港月份同實收金額比較上月，營業額包括產品，歷史可按舊員工查看", () => {
  const data = fixture();
  const before = structuredClone(data);
  const prepared = prepareRevenueReport(data, now);
  const report = filterRevenueReport(prepared);

  assert.equal(prepared.currentMonth, "2027-01");
  assert.deepEqual(prepared.months, ["2027-01", "2026-12", "2026-11"]);
  assert.equal(report.month, "2027-01");
  assert.equal(report.previousMonth, "2026-12");
  assert.deepEqual(report.totals, { amount: 750.91, orders: 6, members: 4, newMembers: 1, average: 125.15 });
  assert.deepEqual(report.previous, { amount: 120.05, orders: 2, members: 2, newMembers: 1, average: 60.03 });
  assert.deepEqual(report.byStylist.map(stylist => [
    stylist.id, stylist.name, stylist.totals.amount, stylist.previous.amount, stylist.totals.newMembers, stylist.previous.newMembers
  ]), [
    ["current", "現職髮型師", 700.41, 0, 1, 0],
    ["deleted-stylist", "未知髮型師（deleted-stylist）", 50.5, 0, 0, 0],
    ["former", "舊髮型師", 0, 120.05, 0, 1]
  ]);
  assert.ok(prepared.assistants.some(assistant => assistant.id === "missing-assistant"));
  assert.ok(prepared.stylists.some(stylist => stylist.id === "former"));
  assert.deepEqual(data, before);
});

test("入會同首次服務分開計，匯入不算新客，同一會員只在第一筆服務歸屬髮型師", () => {
  const prepared = prepareRevenueReport(fixture(), now);
  const january = filterRevenueReport(prepared);
  assert.equal(january.joined, 1);
  assert.equal(january.unassigned, 1);
  assert.deepEqual(january.rows.filter(row => row.firstService).map(row => row.id), ["jan-first-service"]);
  const december = filterRevenueReport(prepared, { month: "2026-12" });
  assert.equal(december.joined, 1);
  assert.equal(december.unassigned, 1);
  assert.deepEqual(december.rows.filter(row => row.firstService).map(row => row.id), ["dec-first-service"]);

  const onlyFormer = filterRevenueReport(prepared, { month: "", stylistId: "deleted-stylist" });
  assert.equal(onlyFormer.totals.newMembers, 0);
  assert.equal(onlyFormer.previousMonth, "");
  assert.deepEqual(onlyFormer.previous, { amount: 0, orders: 0, members: 0, newMembers: 0, average: 0 });
  assert.equal(onlyFormer.joined, 3);
  assert.equal(onlyFormer.unassigned, 1);
});

test("按跟進人員、姓名、香港電話、單號同實收篩選，上月沿用相同條件", () => {
  const prepared = prepareRevenueReport(fixture(), now);
  const filtered = filterRevenueReport(prepared, { query: "＋８５２ ６１２３", min: "0", max: "100.01", sort: "lowest" });
  assert.deepEqual(filtered.rows.map(row => row.id), ["jan-zero", "jan-repeat", "jan-first-service"]);
  assert.equal(filtered.previous.amount, 20);
  assert.equal(filtered.totals.members, 1);
  assert.equal(filtered.totals.newMembers, 1);
  assert.equal(filtered.rows.at(-1).completedBy, "admin-fixture");

  const former = filterRevenueReport(prepared, { assistantId: "former-assistant", stylistId: "former", query: " PAT " });
  assert.equal(former.totals.amount, 0);
  assert.equal(former.previous.amount, 100.05);
  const exact = filterRevenueReport(prepared, { query: "JAN-FIRST", min: "100.01", max: "100.01" });
  assert.deepEqual(exact.rows.map(row => row.id), ["jan-first-service"]);
  assert.equal(filterRevenueReport(prepared, { min: "0", max: "0" }).totals.orders, 2);

  const all = filterRevenueReport(prepared, { month: "", sort: "oldest" });
  assert.deepEqual(all.rows.slice(0, 4).map(row => row.id), ["dec-first-service", "dec-product", "jan-first-service", "jan-zero"]);
  assert.equal(filterRevenueReport(prepared, { sort: "highest" }).rows[0].id, "jan-import");
});

test("只看新客首訪可查閱指定髮型師的新客名單，篩選不會改寫首次服務歸屬", () => {
  const prepared = prepareRevenueReport(fixture(), now);
  const visits = filterRevenueReport(prepared, {firstOnly: true});
  assert.deepEqual(visits.rows.map(row => row.id), ["jan-first-service"]);
  assert.equal(visits.previous.amount, 100.05);
  assert.equal(visits.totals.members, 1);
  const current = filterRevenueReport(prepared, {firstOnly: true, stylistId: "current", month: ""});
  assert.deepEqual(current.rows.map(row => row.memberId), ["recent"]);
  assert.equal(filterRevenueReport(prepared, {firstOnly: true, min: "150"}).rows.length, 0);
  assert.equal(filterRevenueReport(prepared, {firstOnly: true, stylistId: "deleted-stylist"}).rows.length, 0);
});

test("未指定髮型師或助理的舊消費可獨立篩選及比較上月", () => {
  const data = fixture();
  data.sales.push(
    sale("jan-no-staff", "past", "2027-01-02T00:00:00Z", 25, null, null),
    sale("dec-no-staff", "past", "2026-12-29T00:00:00Z", 15, null, null)
  );
  const prepared = prepareRevenueReport(data, now);
  const id = "__unassigned__";
  assert.ok(prepared.stylists.some(stylist => stylist.id === id && stylist.name === "未指定髮型師"));
  assert.ok(prepared.assistants.some(assistant => assistant.id === id && assistant.name === "未指定助理"));

  const filtered = filterRevenueReport(prepared, { stylistId: id, assistantId: id });
  assert.deepEqual(filtered.rows.map(row => [row.id, row.stylistId, row.assistantId]), [["jan-no-staff", id, id]]);
  assert.equal(filtered.previous.amount, 15);
  assert.deepEqual(filtered.byStylist.map(stylist => [stylist.id, stylist.name]), [[id, "未指定髮型師"]]);
});

test("實收範圍拒絕負數、無效小數同上下限倒置，月報集合排除壞日期同金額", () => {
  const data = fixture();
  data.sales.push(
    sale("bad-date", "past", "bad-date", 100),
    sale("bad-negative", "past", "2027-01-02T00:00:00Z", -2),
    sale("bad-missing", "past", "2027-01-02T00:00:00Z", null),
    sale("bad-infinite", "past", "2027-01-02T00:00:00Z", Infinity),
    sale("bad-empty", "past", "2027-01-02T00:00:00Z", " ")
  );
  const prepared = prepareRevenueReport(data, now);
  assert.equal(prepared.rows.length, 8);

  for (const filters of [{ min: "-1" }, { max: "2.555" }, { min: "abc" }, { max: "Infinity" }, { min: "9007199254740992" }]) {
    const report = filterRevenueReport(prepared, filters);
    assert.match(report.error, /請輸入有效實收金額/);
    assert.deepEqual(report.rows, []);
  }
  assert.match(filterRevenueReport(prepared, { min: "100", max: "99.99" }).error, /最低實收金額不可高於/);
  assert.match(filterRevenueReport(prepared, { month: "2027-13" }).error, /有效月份/);
  assert.equal(filterRevenueReport(prepared, { min: ".5", max: " " }).error, "");
});

test("Excel 歷史累計按交易時間同單號排序，以分為單位，保留舊紀錄", () => {
  const timestamp = "2026-12-31T16:00:00Z";
  const pointTwo = sale("b", "recent", timestamp, 0.2);
  const pointOne = sale("a", "recent", timestamp, "0.10");
  const emptyLegacy = sale("c", "past", timestamp, null);
  assert.deepEqual(revenueHistory([pointTwo, emptyLegacy, pointOne]), [
    { sale: pointOne, cumulative: 0.1 },
    { sale: pointTwo, cumulative: 0.3 },
    { sale: emptyLegacy, cumulative: 0.3 }
  ]);
  assert.equal(filterRevenueReport(prepareRevenueReport({ sales: [pointTwo, pointOne] }, now)).totals.amount, 0.3);
});
