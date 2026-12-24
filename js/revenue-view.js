import { requirePermission } from "./access-policy.js";
import { formatMoney } from "./rules.js";
import { filterRevenueReport, prepareRevenueReport } from "./revenue-report.js";

const PAGE_SIZE = 25;
const localTime = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "Asia/Hong_Kong", year: "numeric", month: "2-digit", day: "2-digit",
  hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23"
});
const escape = value => String(value ?? "").replace(/[&<>'"]/g, c => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", "'": "&#39;", '"': "&quot;"
})[c]);
const option = (value, label, selected) =>
  `<option value="${escape(value)}"${value === selected ? " selected" : ""}>${escape(label)}</option>`;

function filterForm(prepared, filters) {
  const selectedMonth = filters.month ?? prepared.currentMonth;
  const staff = (people, selected) => people.map(({ id, name }) => option(id, name, selected)).join("");
  const sorts = [["newest", "最新在先"], ["oldest", "最早在先"], ["highest", "實收由高至低"], ["lowest", "實收由低至高"]];
  return `<form id="revenue-filters" class="card" autocomplete="off" novalidate>
    <div class="card-head"><h2>篩選消費</h2><button type="button" class="button ghost small" data-reset-report>重設至本月</button></div>
    <div class="revenue-fields">
      <label class="field"><span>月份（香港）</span><select name="month">
        ${option("", "全部月份", selectedMonth)}
        ${prepared.months.map(month => option(month, month === prepared.currentMonth ? month + " 本月" : month, selectedMonth)).join("")}
      </select></label>
      <label class="field"><span>跟進髮型師</span><select name="stylistId">
        <option value="">全部髮型師</option>${staff(prepared.stylists, filters.stylistId)}
      </select></label>
      <label class="field"><span>跟進髮型助理</span><select name="assistantId">
        <option value="">全部助理</option>${staff(prepared.assistants, filters.assistantId)}
      </select></label>
      <label class="field"><span>明細排序</span><select name="sort">
        ${sorts.map(([id, label]) => option(id, label, filters.sort)).join("")}
      </select></label>
      <label class="field"><span>最低實收（HK$）</span><input type="text" inputmode="decimal" name="min" placeholder="不限" value="${escape(filters.min)}"></label>
      <label class="field"><span>最高實收（HK$）</span><input type="text" inputmode="decimal" name="max" placeholder="不限" value="${escape(filters.max)}"></label>
      <label class="field revenue-query"><span>搜尋會員或消費</span><input type="search" name="query" placeholder="姓名、電話或消費編號" value="${escape(filters.query)}"></label>
    </div>
    <label class="revenue-first-only"><input type="checkbox" name="firstOnly" value="yes"${filters.firstOnly ? " checked" : ""}>只看新客首訪</label>
  </form>`;
}

const metrics = [
  ["orders", "開單數"], ["members", "消費會員"], ["newMembers", "新客首訪"],
  ["amount", "實收營業額"], ["average", "平均每單"]
];

function metric(key, record, compare) {
  const money = key === "amount" || key === "average";
  const value = record.totals[key];
  const actual = money ? formatMoney(value) : value;
  if (!compare) return `<strong>${actual}</strong>`;
  const diff = Math.round((value - record.previous[key]) * 100) / 100;
  const sign = diff > 0 ? "+" : diff < 0 ? "−" : "";
  const change = money ? formatMoney(Math.abs(diff)) : Math.abs(diff);
  const direction = diff > 0 ? "up" : diff < 0 ? "down" : "same";
  return `<strong>${actual}</strong><small class="revenue-diff ${direction}">${diff ? sign + change : "持平"}</small>`;
}

function summary(report) {
  const period = report.month || "全部月份";
  const compare = report.previousMonth;
  const tiles = [metrics[3], ...metrics.slice(0, 3), metrics[4]].map(([key, label]) =>
    `<div class="revenue-stat"><span>${label}</span>${metric(key, report, compare)}</div>`
  ).join("");
  return `<section class="card revenue-overview" id="revenue-totals">
    <div class="revenue-caption"><h2>${escape(period)} · 篩選結果</h2>
      ${compare ? `<span>與 ${escape(compare)} 全月比較，套用相同篩選</span>` : ""}
    </div>
    <div class="revenue-stats">${tiles}</div>
    <p class="small">同期全店新入會 <b>${report.joined}</b> 人，當中 <b>${report.unassigned}</b> 人截至期末未有服務單。入會數只按月份統計，已剔除匯入舊會員。</p>
  </section>`;
}

function stylistTable(report, filters) {
  const compare = report.previousMonth;
  const key = filters.rank || "amount";
  const people = [...report.byStylist].sort((a, b) => b.totals[key] - a.totals[key]);
  const best = people[0]?.totals[key] || 0;
  const heading = metrics.map(([id, label]) => `<th scope="col"${id === key ? ' aria-sort="descending"' : ""}><button type="button" data-rank="${id}" title="按${label}由高至低排列">${label}${id === key ? " ↓" : ""}</button></th>`).join("");
  const rows = people.map(person => {
    const share = best > 0 ? Math.round(person.totals[key] / best * 100) : 0;
    const label = escape(person.name || "未記錄");
    const active = person.id === filters.stylistId;
    return `<tr><th scope="row"><button type="button" class="text-button" data-stylist="${escape(person.id)}" aria-pressed="${active}" title="${active ? "顯示全部髮型師" : "只看此髮型師"}">${label} ${active ? "×" : "›"}</button></th>
      ${metrics.map(([id, label]) => `<td data-title="${label}">${metric(id, person, compare)}${id === key ? `<progress max="100" value="${share}" aria-hidden="true"></progress>` : ""}</td>`).join("")}</tr>`;
  }).join("");
  return `<section class="card">
    <div class="revenue-caption"><h2>髮型師表現</h2>${filters.stylistId ? `<button class="button small ghost" type="button" data-stylist="">全部髮型師</button>` : ""}
    </div>
    ${rows ? `<p class="muted small">按姓名篩選，按欄目由高至低排列。${compare ? `數字下方顯示較 ${escape(compare)} 全月的增減。` : ""}</p>
      <div class="table-wrap" tabindex="0" role="region" aria-label="髮型師表現">
        <table id="revenue-stylists"><thead><tr><th scope="col">跟進髮型師</th>${heading}</tr></thead><tbody>${rows}</tbody></table>
      </div>` : `<p class="muted">暫時未有符合條件的髮型師紀錄。</p>`}
    <p class="muted small">消費會員按人數計，同一會員在每位髮型師名下只計一次，全店合計亦只計一次。新客首訪歸入首張含服務項目的消費單所記錄的髮型師，匯入舊會員除外。</p>
  </section>`;
}

function detailTable(report, filters) {
  const count = report.rows.length;
  const pages = Math.max(1, Math.ceil(count / PAGE_SIZE));
  const page = Math.min(pages, filters.page || 1);
  const start = (page - 1) * PAGE_SIZE;
  const rows = report.rows.slice(start, start + PAGE_SIZE).map(row => `<tr>
    <td><time datetime="${escape(row.completedAt)}">${localTime.format(new Date(row.completedAt))}</time></td>
    <td>${escape(row.memberName || "未記錄")}${row.firstService ? ' <span class="revenue-first">首訪</span>' : ""}</td>
    <td><strong>${formatMoney(row.amount)}</strong></td>
    <td>${escape(row.stylistName || "未記錄")}</td><td>${escape(row.assistantName || "—")}</td>
    <td>${escape(row.phone || "—")}</td><td>${formatMoney(row.subtotal)}</td>
    <td>${formatMoney(row.discount)}</td><td>${formatMoney(row.cumulative)}</td>
    <td>${escape(row.completedBy || "未記錄")}</td><td>${escape(row.id)}</td>
  </tr>`).join("");
  return `<section class="card" id="revenue-detail-list">
    <div class="revenue-caption"><h2>消費明細</h2><span>共 ${count} 單${count ? ` · 第 ${start + 1}–${Math.min(count, start + PAGE_SIZE)} 單` : ""}</span></div>
    ${count ? `<p class="muted small">向右捲動可看全部欄位。累計營業額與 Excel 一樣，由全店第一單計至該筆消費，不受篩選或排序影響。</p>
      <div class="table-wrap" tabindex="0" role="region" aria-label="消費明細">
        <table id="revenue-sales"><thead><tr>
          ${["完成時間（香港）", "會員姓名", "實收營業額", "跟進髮型師", "跟進髮型助理", "香港電話", "原價", "折扣", "累計營業額", "完成者", "消費編號"].map(label => `<th scope="col">${label}</th>`).join("")}
        </tr></thead><tbody>${rows}</tbody></table>
      </div>
      ${pages > 1 ? `<nav class="revenue-pages" aria-label="消費明細分頁">
        <button type="button" class="button ghost small" data-page="${page - 1}" ${page === 1 ? "disabled" : ""}>上一頁</button>
        <span>第 ${page} / ${pages} 頁</span>
        <button type="button" class="button ghost small" data-page="${page + 1}" ${page === pages ? "disabled" : ""}>下一頁</button>
      </nav>` : ""}` : `<p class="muted">沒有符合條件的消費紀錄。請調整月份或其他篩選條件。</p>`}
  </section>`;
}

// The report is derived from the already authorized workspace. Keep the form
// mounted while filtering so the caret stays in the active input.
export function mountRevenueView(container, principal, data, filters = {}, now = new Date()) {
  requirePermission(principal, "revenue-details");
  const prepared = prepareRevenueReport(data, now);
  container.innerHTML = filterForm(prepared, filters) + '<div id="revenue-results"></div>';
  const form = container.querySelector("#revenue-filters");
  const results = container.querySelector("#revenue-results");

  function update(page = 1) {
    Object.assign(filters, Object.fromEntries(new FormData(form)), {page, firstOnly: form.elements.firstOnly.checked});
    const report = filterRevenueReport(prepared, filters);
    results.innerHTML = report.error
      ? `<p class="card" role="alert">${escape(report.error)}</p>`
      : summary(report) + stylistTable(report, filters) + detailTable(report, filters);
  }
  form.addEventListener("submit", event => { event.preventDefault(); update(); });
  form.addEventListener("input", event => {
    if (event.target.tagName !== "SELECT" && !event.isComposing) update();
  });
  form.addEventListener("change", event => {
    if (event.target.tagName === "SELECT") update();
  });
  form.addEventListener("compositionend", () => update());
  form.querySelector("[data-reset-report]").addEventListener("click", () => {
    for (const field of ["stylistId", "assistantId", "min", "max", "query"]) form.elements[field].value = "";
    form.elements.month.value = prepared.currentMonth;
    form.elements.sort.value = "newest";
    form.elements.firstOnly.checked = false;
    filters.rank = "amount";
    update();
  });
  results.addEventListener("click", event => {
    const button = event.target.closest("button");
    if (!button) return;
    const { page, stylist, rank } = button.dataset;
    if (page) {
      update(Number(page));
      results.querySelector("#revenue-detail-list")?.scrollIntoView({ block: "start" });
    } else if (stylist !== undefined) {
      form.elements.stylistId.value = filters.stylistId === stylist ? "" : stylist;
      update();
      results.scrollIntoView({ block: "start" });
    } else if (rank) {
      filters.rank = rank;
      update(filters.page);
    }
  });
  update(filters.page);
}
