/* ==========================================================
   現場ダッシュボード（現場詳細画面の上部）。2つのタブに分ける。
   ・現場掲示: 作業員・業者に見せる内容（A3「今日の現場シート」と同じ考え方）。監督向けの
     確認事項・日誌状況は出さない。請求人工は出さない。
   ・監督管理: 今日の確認事項・危険予知活動表の受付・現場概要・昨日→今日・巡回点検・日誌・日誌状況。
     日報カレンダー（#reportCalendar。描画は site-detail-view.js）も監督管理タブの中に移して表示する。
   日誌の内容は表示するだけ（編集は日誌で行う）。危険予知活動表だけは、日報とは別の提出物として
   監督管理タブで受け付ける（js/ky/kySubmissions.js）。
   集計は js/dashboard/siteDashboardModel.js、A3「今日の現場シート」は todaySheetHtml.js。
   ========================================================== */

import { listReportsBySite } from "../reports.js";
import { dbGetAll } from "../db.js";
import { hasPermission } from "../auth.js";
import { escapeHtml } from "../utils.js";
import { navigate } from "../router.js";
import { buildDashboardModel, countVendors, countTrades } from "../dashboard/siteDashboardModel.js";
import { labelOf, DAY_STATUSES } from "../dashboard/dailyFlow.js";
import { buildTodaySheetHtml } from "../dashboard/todaySheetHtml.js";
import { BOARD_SECTIONS, BOARD_LAYOUT_VERSION, KY_BOARD_LABELS, buildInfoBand } from "../dashboard/boardContent.js";
import { openReportPrintDialog } from "./report-print-dialog.js";
import { openBoardPdfDialog } from "./board-pdf.js";
import { openChoreiDialog } from "./chorei-dialog.js";
import { listKySubmissions, listKyRemovedNames, syncKyFromReports, addKyVendor, setKyState, deleteKyVendor } from "../ky/kySubmissions.js";
import { showMessage } from "./common.js";

const root = document.getElementById("siteDashboard");
let current = { site: null, date: null, onFilter: null, onOpenDay: null };
// 表示中のタブ（board=現場掲示 / manage=監督管理）。端末ごとの表示の好みとして覚える（保存できなくても動く）
const TAB_KEY = "siteDashboardTab";
let currentTab = (() => { try { return localStorage.getItem(TAB_KEY) === "manage" ? "manage" : "board"; } catch { return "board"; } })();

export const todayIso = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

const shiftDate = (iso, days) => {
  const d = new Date(`${iso}T00:00:00`);
  d.setDate(d.getDate() + days);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

const fmtDate = (iso, weekday) => {
  const [, m, d] = iso.split("-").map(Number);
  return `${m}/${d}（${weekday}）`;
};

const fmtShortDate = (iso) => { const [, m, d] = String(iso || "").split("-").map(Number); return m ? `${m}/${d}` : ""; };

async function loadModel(site, date) {
  const reports = (await listReportsBySite(site.id)).filter((r) => !r.isDeleted);
  const ids = new Set(reports.map((r) => r.id));
  const signatures = (await dbGetAll("signatures")).filter((s) => ids.has(s.reportId));
  // 日報の業者から、その日の危険予知活動表の提出対象を自動で作る（未提出で作る。監督が外した業者は戻さない）。
  // 保存に失敗したら、作れたように見せずに画面で知らせる
  let kySyncError = "";
  try { await syncKyFromReports({ siteId: site.id, date }); }
  catch (err) { kySyncError = `日報の業者から危険予知活動表の提出対象を作れませんでした（保存に失敗）: ${err?.message || err}`; }
  const kySubmissions = await listKySubmissions(site.id, date);
  const kyRemovedNames = await listKyRemovedNames(site.id, date);
  const model = buildDashboardModel({ site, reports, signatures, date, kySubmissions, kyRemovedNames });
  model.ky.syncError = kySyncError;
  return model;
}

/** 上部の情報帯（工期・本日・工事○日目・工期経過・残り・進捗・天気）。A3の印刷と同じ buildInfoBand から作る */
function infoBandHtml(model) {
  return buildInfoBand(model).map((it) => `<span class="dash-chip dash-band-${it.key}${it.missing ? " is-missing" : ""}">${escapeHtml(it.label)} <b>${escapeHtml(it.value)}</b></span>`).join("");
}

function progressHistoryHtml(h) {
  if (!h.progressHistory?.length) return "";
  const md = (iso) => { const [, m, d] = iso.split("-").map(Number); return `${m}/${d}`; };
  return `<p class="dash-sub dash-progress-history">進捗の推移: ${h.progressHistory.map((p) => `${md(p.date)} ${p.value}%`).join(" → ")}</p>`;
}

function render(model) {
  const h = model.header;
  const canEdit = hasPermission("editReports") && !current.site.completedAt;
  const empty = (text) => `<p class="dash-empty">${escapeHtml(text)}</p>`;

  const flowHtml = model.flow.length
    ? `<ol class="dash-flow">${model.flow
        .map((f) => `<li class="dash-flow-item${f.kind === "delivery" ? ` is-delivery${f.direction === "out" ? " is-out" : ""}` : ""}${f.cancelled ? " is-cancelled" : ""}">
          <span class="dash-flow-time">${escapeHtml(f.time || "--:--")}</span>
          <span class="dash-flow-mark" aria-hidden="true">${f.mark}</span>
          <span class="dash-flow-body"><span class="dash-flow-title">${f.kind !== "delivery" && f.kindLabel && f.title !== f.kindLabel && !(f.flowKind === "break" && String(f.title || "").includes("休憩")) ? `<span class="dash-kind">${escapeHtml(f.kindLabel)}</span>` : ""}${escapeHtml(f.title)}</span>${f.note ? `<span class="dash-flow-note">${escapeHtml(f.note)}</span>` : ""}</span>
          ${f.status ? `<span class="dash-badge">${escapeHtml(f.status)}</span>` : ""}
        </li>`)
        .join("")}</ol>`
    : empty(model.reportId ? "日誌の「本日の現場の流れ」「搬入・搬出」に入力すると、ここに時刻順で表示されます。" : "この日の日誌はまだありません。");

  // 1行目: 時刻・区分（◆搬入／◇搬出）・品名・数量・状況、2行目: 業者、3行目: 元 → 先。タップで車両・備考まで開く
  const deliveryHtml = model.deliveries.length
    ? model.deliveries
        .map((d) => `<details class="dash-delivery${d.direction === "out" ? " is-out" : ""}${d.status === "cancelled" ? " is-cancelled" : ""}">
          <summary><span class="dash-flow-time">${escapeHtml(d.time || "--:--")}</span><span class="dash-dir">${d.mark} ${escapeHtml(d.directionLabel)}</span>
            <span class="dash-dlv-main"><b>${escapeHtml(d.item || d.directionLabel)}</b>${d.quantity ? ` ${escapeHtml(d.quantity)}` : ""}</span><span class="dash-badge">${escapeHtml(d.statusLabel)}</span>
            ${d.vendor ? `<span class="dash-sub">${escapeHtml(d.vendor)}</span>` : ""}
            ${d.origin || d.destination ? `<span class="dash-sub">${escapeHtml(d.origin || "―")} → ${escapeHtml(d.destination || "―")}</span>` : ""}</summary>
          <dl class="dash-dl">
            ${[[`${d.directionLabel}業者`, d.vendor], ["数量", d.quantity], [`${d.directionLabel}元`, d.origin], [`${d.directionLabel}先`, d.destination], ["車両", d.vehicle], ["備考", d.note]]
              .filter(([, v]) => v)
              .map(([k, v]) => `<dt>${k}</dt><dd>${escapeHtml(v).replace(/\n/g, "<br>")}</dd>`)
              .join("")}
          </dl>
        </details>`)
        .join("")
    : empty("本日の搬入・搬出はありません。");
  const inCount = model.deliveries.filter((d) => d.direction === "in").length;
  const outCount = model.deliveries.length - inCount;

  const s = model.staff;
  const staffHtml = `
    <div class="dash-big">${s.today}<small>人</small></div>
    <p class="dash-sub">本日の実績人数${s.plannedToday ? `（予定 ${s.plannedToday}人）` : ""}</p>
    <dl class="dash-dl dash-dl-row">
      ${s.byOccupation.map((o) => `<dt>${escapeHtml(o.occupation)}</dt><dd>${o.count}人<small class="dash-sub">（累計${o.cumulative}人）</small>${(o.vendors || []).length ? `<small class="dash-sub dash-trade-vendors">${o.vendors.map((v) => `${escapeHtml(v.vendor)} ${v.today}人${v.buildings?.length ? `（${escapeHtml(v.buildings.join("・"))}）` : ""}`).join("・")}</small>` : ""}</dd>`).join("")}
      <dt>職長</dt><dd>${s.foremen}人</dd><dt>業者</dt><dd>${s.vendors}社</dd><dt>工種</dt><dd>${s.trades}種</dd>
      ${s.supervisors ? `<dt>監督・職員</dt><dd>${s.supervisors}人</dd>` : ""}
      ${s.supervisors ? `<dt>計（監督・職員を含む）</dt><dd>${s.totalToday}人</dd>` : ""}
      <dt>累計（監督・職員を含む）</dt><dd>${s.cumulative.toLocaleString()}人</dd>
      <dt>延べ労働時間</dt><dd>${s.laborHoursCumulative.toLocaleString()}時間</dd>
    </dl>`;

  // 本日の稼働: 現場作業員（業者の稼働人数。03-2の業者の行）と監督・職員（03-2の「社員」の行）を分けて出す。
  // 人工はどちらも1人＝1人工（請求人工ではない）。休工日はどちらも0人
  const cr = s.crew;
  const staffCell = cr.staff == null ? "未入力" : `${cr.staff}人${cr.staffSource === "names" ? "（現場監督の氏名から）" : ""}`;
  const crewHtml = `<div class="dash-table-wrap"><table class="dash-table dash-crew">
      <thead><tr><th></th><th class="num">稼働人数（延べ）</th><th class="num">人工</th><th class="num">累計人数（延べ）</th></tr></thead>
      <tbody>
        <tr><th>現場作業員</th><td class="num"><b>${cr.workers}</b>人</td><td class="num">${cr.workerManDays}</td><td class="num">${cr.workersCumulative}人</td></tr>
        <tr><th>監督・職員</th><td class="num"><b>${escapeHtml(staffCell)}</b></td><td class="num">${cr.staffManDays ?? "-"}</td><td class="num">${cr.staffCumulative}人</td></tr>
      </tbody>
      <tfoot><tr><th>全体</th><td class="num"><b>${cr.total}</b>人</td><td class="num">${cr.totalManDays}</td><td class="num">${cr.totalCumulative}人</td></tr></tfoot>
    </table></div>
    ${cr.staffWork ? `<p class="dash-sub">監督・職員の作業内容：${escapeHtml(cr.staffWork).replace(/\n/g, "<br>")}</p>` : ""}
    <p class="dash-sub">人工は1人＝1人工の現場集計の値です。監督・職員は03-2の稼動人数表の「社員」の行に入り、計・延労働時間に含まれます。現場作業員の人数は、各作業行の実績人数の合計（延べ人数）です（同じ人が複数の行に出ても見分けられないため、実人数ではありません）。</p>`;

  // 工種別の延べ人数（棟・業者ごと。2026-11-15）: 同じ工種でも、棟・業者が違えば別の行（塗装をA棟はX社・B棟はY社が担当、など）
  const tb = model.staff?.tradeBreakdown || [];
  const tradeBreakdownHtml = tb.length
    ? `<div class="dash-table-wrap"><table class="dash-table dash-trade-breakdown">
        <thead><tr><th>工種</th><th>棟</th><th>業者</th><th class="num">本日（延べ）</th><th class="num">累計（延べ）</th></tr></thead>
        <tbody>${tb.map((g) => `<tr class="dash-building-total"><th>${escapeHtml(g.trade)}</th><td colspan="2">計（${g.lines.length}組）</td><td class="num"><b>${g.today}</b>人</td><td class="num">${g.cumulative}人</td></tr>${g.lines.map((l) => `<tr><td></td><td>${escapeHtml(l.buildingSet ? l.building : "（棟未設定）")}</td><td>${escapeHtml(l.vendor)}</td><td class="num">${l.today}人</td><td class="num">${l.cumulative}人</td></tr>`).join("")}`).join("")}</tbody>
        <tfoot><tr><th colspan="3">合計</th><td class="num"><b>${tb.reduce((s, g) => s + g.today, 0)}</b>人</td><td class="num">${tb.reduce((s, g) => s + g.cumulative, 0)}人</td></tr></tfoot>
      </table></div><p class="dash-sub">本日稼働した工種だけ。同じ工種でも棟・業者が違えば別の行です。人数は作業行の実績人数の合計（延べ人数）、累計は同じ棟・工種・業者の工期開始から表示日までの合計です。03-2 の稼動人数表は様式どおり工種ごとにまとめて書きます。</p>`
    : "";

  // 棟別の延べ人数（2026-11-01。棟×工種×業者。03-2・業者別稼働と同じ集計 attendanceBreakdown の buildings）。
  // 棟を1つも使っていない現場では出さない。棟が未設定の行（以前の日報を含む）は「（棟未設定）」
  const bl = model.staff?.attendance?.buildings || [];
  const buildingHtml = bl.some((b) => b.key)
    ? `<div class="dash-table-wrap"><table class="dash-table dash-buildings">
        <thead><tr><th>棟</th><th>工種・業者</th><th class="num">本日（延べ）</th><th class="num">累計（延べ）</th></tr></thead>
        <tbody>${bl.map((b) => `<tr class="dash-building-total"><th>${escapeHtml(b.label)}</th><td>計</td><td class="num"><b>${b.today}</b>人</td><td class="num">${b.cumulative}人</td></tr>${b.lines.map((l) => `<tr><td></td><td>${escapeHtml(l.trade)}・${escapeHtml(l.vendor)}</td><td class="num">${l.today}人</td><td class="num">${l.cumulative}人</td></tr>`).join("")}`).join("")}</tbody>
        <tfoot><tr><th colspan="2">合計</th><td class="num"><b>${bl.reduce((s, b) => s + b.today, 0)}</b>人</td><td class="num">${bl.reduce((s, b) => s + b.cumulative, 0)}人</td></tr></tfoot>
      </table></div><p class="dash-sub">人数は各作業行の実績人数の合計（延べ人数）です。棟別の合計は全体の合計と同じです。</p>`
    : "";

  const d = model.diary;
  const diaryHtml = d
    ? `<dl class="dash-dl">
        <dt>天候</dt><dd>${escapeHtml(d.weather || "-")}${d.temperature ? `　${escapeHtml(d.temperature)}` : ""}</dd>
        <dt>作業</dt><dd>${model.works.length ? model.works.map((w) => escapeHtml(`${w.vendor ? w.vendor + "：" : ""}${w.content || w.occupation || ""}`)).join("<br>") : "-"}</dd>
        ${d.tomorrowPlan ? `<dt>明日の予定</dt><dd>${escapeHtml(d.tomorrowPlan).replace(/\n/g, "<br>")}</dd>` : ""}
      </dl>
      <p class="dash-sub">${d.confirmed ? "確認済み" : "未確認"}・${d.printed ? "印刷済み" : "未印刷"}</p>`
    : empty("この日の日誌はまだありません。");

  // 業者別 稼働状況（人工は稼働人数を 1人＝1人工 として数えた現場集計の値。請求人工は表示しない）
  const fmtNum = (n) => (n == null ? "-" : Number.isInteger(n) ? String(n) : n.toFixed(2).replace(/0$/, ""));
  const vendorRows = model.works.filter((w) => w.vendor || w.actual);
  const hasBuilding = vendorRows.some((w) => w.building); // 棟を使っている日だけ棟の列を出す
  const totalWorkers = vendorRows.reduce((s, w) => s + (w.actual || 0), 0);
  const totalManDays = vendorRows.reduce((s, w) => s + (w.manDays || 0), 0);
  const vendorHtml = vendorRows.length
    ? `<div class="dash-table-wrap"><table class="dash-table dash-vendors">
        <thead><tr>${hasBuilding ? "<th>棟</th>" : ""}<th>業者</th><th>工種</th><th class="num">延べ人数</th><th>作業時間</th><th class="num">人工</th><th class="num">累計人工</th></tr></thead>
        <tbody>${vendorRows.map((w) => `<tr>${hasBuilding ? `<td>${escapeHtml(w.building || "（未設定）")}</td>` : ""}<td><b>${escapeHtml(w.vendor || "（業者名なし）")}</b></td><td>${escapeHtml(w.occupation)}</td><td class="num dash-workers"><b>${w.actual ?? "-"}</b>人</td><td>${escapeHtml(w.hours || "-")}${w.hoursDuration ? `<br><small class="dash-sub">${escapeHtml(w.hoursDuration)}</small>` : ""}</td><td class="num">${fmtNum(w.manDays)}</td><td class="num">${fmtNum(w.cumulativeManDays)}</td></tr>`).join("")}</tbody>
        <tfoot><tr><th colspan="${hasBuilding ? 3 : 2}">合計（${countVendors(vendorRows)}社・${countTrades(vendorRows)}工種）</th><th class="num"><b>${totalWorkers}</b>人</th><th></th><th class="num">${fmtNum(totalManDays)}</th><th></th></tr></tfoot>
      </table></div><p class="dash-sub">延べ人数は作業行ごとの実績人数（同じ人が複数の行に出ても見分けられないため、実人数ではありません）。人工は1人＝1人工として数えた現場集計の値です。同じ業者が複数の棟・工種を担当する日は作業行ごとに分かれます（累計人工は業者×工種ごと）。</p>`
    : empty(model.reportId ? "日誌の業者欄に入力すると、ここに業者別の稼働人数が表示されます。" : "この日の日誌はまだありません。");
  const textCard = (text, none) => (text ? `<p class="dash-notice">${escapeHtml(text).replace(/\n/g, "<br>")}</p>` : empty(model.reportId ? none : "この日の日誌はまだありません。"));
  const focusHtml = textCard(model.diary?.focusInstructions, "日誌の「本日の重点指示」に入力すると、ここに表示されます。");
  const coordHtml = textCard(model.diary?.workCoordination, "日誌の「作業間の連絡・調整」に入力すると、ここに表示されます。");

  // 業者別の安全注意事項・連絡事項・巡回点検（いずれも日誌の入力から）
  const safetyHtml = model.safety.length
    ? model.safety.map((v) => `<div class="dash-safety"><b>${escapeHtml(v.vendor)}</b>${v.occupation ? ` <span class="dash-sub">${escapeHtml(v.occupation)}</span>` : ""}<ul>${v.items.map((i) => `<li>${escapeHtml(i)}</li>`).join("")}</ul></div>`).join("")
    : empty(model.reportId ? "日誌の業者ごとの「安全注意事項」に入力すると、ここに業者別に表示されます。" : "この日の日誌はまだありません。");
  const notice = model.diary?.remarks || "";
  const noticeHtml = notice ? `<p class="dash-notice">${escapeHtml(notice).replace(/\n/g, "<br>")}</p>` : empty(model.reportId ? "日誌の「連絡事項」に入力すると、ここに表示されます。" : "この日の日誌はまだありません。");
  const p = model.patrol;
  const ps = model.patrolStatus;
  // 巡回点検の状況（表示時に判定。休工日等で記録が無ければ未実施、日報が無ければ記録なし）
  const patrolStateHtml = `<p class="dash-patrol-state is-${ps.state}">巡回点検：<b>${escapeHtml(ps.label)}</b></p>`;
  const patrolHtml = p && ps.state !== "notdone"
    ? `${patrolStateHtml}<dl class="dash-dl dash-dl-row"><dt>良好 ○</dt><dd>${p.good}</dd><dt>不良 ×</dt><dd>${p.bad}</dd><dt>該当なし</dt><dd>${p.na}</dd><dt>未記入</dt><dd>${p.unset}</dd></dl>
      ${p.badItems.length || p.comment
        ? `<div class="dash-patrol-attention"><h4>巡回点検・要確認</h4>
            ${p.badItems.length ? `<ul class="dash-bad">${p.badItems.map((i) => `<li>${escapeHtml(i)}　<b>×</b></li>`).join("")}</ul>` : ""}
            ${p.comment ? `<p class="dash-sub">是正指示あり（その日の巡回点検全体への指示）</p><p>${escapeHtml(p.comment).replace(/\n/g, "<br>")}</p>` : ""}
            <p class="dash-sub">対応したかどうか（対応状況）は記録していないため、ここでは「要確認」として表示しています。</p></div>`
        : ""}
      ${p.inspector ? `<p class="dash-sub">巡回者: ${escapeHtml(p.inspector)}</p>` : ""}`
    : `${patrolStateHtml}<p class="dash-sub">${ps.state === "none" ? "この日の日報が無いため、巡回点検の記録はありません（未実施とは判定しません）。" : "巡回点検の記録はありません（03-2の巡回点検の欄は斜線になります）。"}</p>`;
  // 現場掲示用の巡回点検（状況・件数・×の項目・是正指示。対応状況は推測しない）
  const patrolBoardHtml = `${patrolStateHtml}${p && ps.state !== "notdone" && ps.state !== "blank" ? `<p class="dash-sub">良好○ ${p.good}　不良× ${p.bad}　該当なし－ ${p.na}${p.unset ? `　未記入 ${p.unset}` : ""}</p>${p.badItems.length || p.comment ? `<div class="dash-patrol-attention"><h4>巡回点検・要確認</h4>${p.badItems.length ? `<ul class="dash-bad">${p.badItems.map((i) => `<li>${escapeHtml(i)}　<b>×</b></li>`).join("")}</ul>` : ""}${p.comment ? `<p class="dash-sub">是正指示</p><p>${escapeHtml(p.comment).replace(/\n/g, "<br>")}</p>` : ""}</div>` : ""}` : ""}`;

  // ① 今日の状態（日報なし／通常作業／現場作業なし／休工日／雨天作業不可日／事務作業日）
  const rainDetail = model.dayStatus === "rain" ? `<br><small>中止となった予定作業：<b>${escapeHtml(model.diary?.rainCancelledWork || "未入力")}</b>${model.diary?.rainReason ? `　中止理由・状況：${escapeHtml(model.diary.rainReason)}` : ""}</small>` : "";
  const STATE_NOTE = {
    nowork: "現場作業員の稼働人数・人工には数えません（監督・職員は別に数えます）",
    holiday: "完全休工。現場作業員・監督/職員とも0人",
    rain: "現場作業員の稼働人数・人工には数えません（監督・職員は別に数えます）",
    office: "現場作業員の稼働人数・人工には数えません（監督・職員は別に数えます）"
  };
  const stateHtml = !model.reportId
    ? `<div class="dash-state is-missing">この日の日報は<b>未入力</b>です</div>`
    : STATE_NOTE[model.dayStatus]
      ? `<div class="dash-state is-${model.dayStatus}">本日は<b>${escapeHtml(labelOf(DAY_STATUSES, model.dayStatus))}</b>（${STATE_NOTE[model.dayStatus]}）${rainDetail}</div>`
      : "";
  // ② 今日の確認事項・要確認（日報DBの値から判定）
  const att = model.attention;
  const checksHtml = `
    <div class="dash-attention${att.length ? " has-items" : ""}">
      <h4>要確認 ${att.length}件（${escapeHtml(fmtShortDate(model.header.date))}の日報）</h4>
      ${att.length ? `<ul>${att.map((c, i) => `<li>${canEdit && c.target ? `<button type="button" class="dash-att-go" data-att="${i}"><b>${escapeHtml(c.label)}</b>　${escapeHtml(c.value)}</button>` : `<b>${escapeHtml(c.label)}</b>　${escapeHtml(c.value)}`}</li>`).join("")}</ul>` : `<p class="dash-sub">要確認の項目はありません。</p>`}
    </div>
    <dl class="dash-checks">${model.checks.map((c) => `<dt>${escapeHtml(c.label)}</dt><dd class="lv-${c.level}">${escapeHtml(c.value)}</dd>`).join("")}</dl>`;
  // 昨日 → 今日（片方の日報が無ければ比較しない）
  const cmp = model.compare;
  const fig = (x, key, unit) => (!x ? "日報なし" : x.state ? x.state : x[key] == null ? "未入力" : `${fmtNum(x[key])}${unit}`);
  const cmpRows = [["作業員", "workers", "人"], ["人工", "manDays", ""], ["進捗率", "progress", "%"], ["業者数", "vendors", "社"], ["工種数", "trades", "種"]]
    .map(([label, key, unit]) => `<tr><th>${label}</th><td>${escapeHtml(fig(cmp.prev, key, unit))}</td><td>→</td><td><b>${escapeHtml(fig(cmp.now, key, unit))}</b></td></tr>`).join("");
  const md2 = (iso) => { const [, m2, d2] = iso.split("-").map(Number); return `${m2}/${d2}`; };
  const compareHtml = `<table class="dash-compare"><thead><tr><th></th><th>${md2(cmp.prevDate)}（前日）</th><th></th><th>${md2(h.date)}</th></tr></thead><tbody>${cmpRows}</tbody></table>${!cmp.prev || !cmp.now ? `<p class="dash-sub">日報が無い日は比較しません。</p>` : ""}`;
  // 現場概要（自動）
  const ov = model.overview;
  const overviewHtml = `<dl class="dash-dl dash-dl-row">
      ${ov.constructionNumber ? `<dt>工事番号</dt><dd>${escapeHtml(ov.constructionNumber)}</dd>` : ""}
      <dt>進捗率</dt><dd>${ov.progress != null ? `${ov.progress}%` : "未入力"}</dd>
      <dt>本日稼働</dt><dd>${ov.workers != null ? `${ov.workers}人` : escapeHtml(ov.stateLabel)}</dd>
      <dt>人工</dt><dd>${ov.manDays != null ? fmtNum(ov.manDays) : "-"}</dd>
      <dt>業者</dt><dd>${ov.vendors != null ? `${ov.vendors}社` : "-"}</dd>
      <dt>工種</dt><dd>${ov.trades != null ? `${ov.trades}種` : "-"}</dd>
      <dt>要確認</dt><dd>${ov.attentionCount}件</dd>
    </dl>${ov.focus ? `<p class="dash-sub">本日の重点指示: ${escapeHtml(ov.focus)}</p>` : ""}`;

  const st = model.status;
  const statusRow = (label, value, filter) =>
    `<button type="button" class="dash-status-row"${filter ? ` data-filter="${filter}"` : " disabled"}><span>${label}</span><b>${value == null ? "-" : value}</b></button>`;
  const statusHtml = `
    ${st.scheduled == null ? `<p class="dash-sub">工事開始日を入れると提出予定・未提出を数えます。</p>` : ""}
    ${statusRow("提出予定", st.scheduled, null)}
    ${statusRow("未提出", st.missing, "missing")}
    ${statusRow("未署名", st.unsigned, null)}
    ${statusRow("未承認（未確認）", st.unconfirmed, "unconfirmed")}
    ${statusRow("未印刷", st.unprinted, "unprinted")}
    <p class="dash-sub">${escapeHtml(fmtDate(h.date, h.weekday))}までの日誌</p>`;

  // 現場掲示に出す日の状態（作業なし・休工日だけ。日報未入力は監督向けの情報なので出さない）
  const boardStateHtml = STATE_NOTE[model.dayStatus] && model.reportId ? `<div class="dash-state is-${model.dayStatus}">本日は<b>${escapeHtml(labelOf(DAY_STATUSES, model.dayStatus))}</b>${rainDetail}</div>` : "";

  // 危険予知活動表（紙のKY活動表が提出されたか。日報とは別の提出物）。掲示は業者ごとの提出済み／未提出だけ（時刻は出さない）
  const ky = model.ky;
  const kyManageSummary = `<p class="dash-ky-summary">対象 <b>${ky.targetCount}</b>業者　提出済み <b>${ky.submittedCount}</b>業者　未提出 <b>${ky.notSubmittedCount}</b>業者　対象外 <b>${ky.excludedCount}</b>業者</p>`;
  const kyItems = (rows) => rows.map((r) => `<li class="is-${r.state}"><b>${escapeHtml(r.vendorName)}</b>　${KY_BOARD_LABELS[r.state]}</li>`).join("");
  // 棟を使う現場は棟ごと（同じ業者が複数の棟にあれば各棟に出す。件数は業者ごと）
  const kyBoardHtml = ky.rows.length
    ? `${ky.groups ? ky.groups.map((g) => `<p class="dash-ky-group">${escapeHtml(g.label)}</p><ul class="dash-ky-list">${kyItems(g.rows)}</ul>`).join("") : `<ul class="dash-ky-list">${kyItems(ky.rows)}</ul>`}<p class="dash-ky-summary">対象 <b>${ky.targetCount}</b>業者　提出済み <b>${ky.submittedCount}</b>業者　未提出 <b>${ky.notSubmittedCount}</b>業者${ky.excludedCount ? `　対象外 <b>${ky.excludedCount}</b>業者` : ""}</p>`
    : empty("本日の危険予知活動表の対象業者は、まだありません。");
  const hhmm = (iso) => { if (!iso) return "—"; const t = new Date(iso); return Number.isNaN(t.getTime()) ? "—" : `${t.getHours()}:${String(t.getMinutes()).padStart(2, "0")}`; };
  const kyRowHtml = (r) => `<tr class="ky-${r.state}"><td><b>${escapeHtml(r.vendorName)}</b>${r.inReport ? "" : `<br><small class="dash-sub dash-ky-noreport">この日の日報に無い業者</small>`}</td>
      <td><div class="dash-ky-states" role="group" aria-label="${escapeHtml(r.vendorName)}の提出状況">${[["submitted", "提出済み"], ["not_submitted", "未提出"], ["excluded", "対象外"]]
        .map(([v, label]) => `<button type="button" class="dash-ky-state${r.state === v ? " is-on" : ""}" data-ky-id="${escapeHtml(r.id)}" data-ky-state="${v}" aria-pressed="${r.state === v}"${canEdit ? "" : " disabled"}>${label}</button>`).join("")}</div></td>
      <td class="num">${hhmm(r.submittedAt)}</td>
      <td>${canEdit ? `<button type="button" class="dash-ky-delete" data-ky-delete="${escapeHtml(r.id)}" data-ky-name="${escapeHtml(r.vendorName)}" data-ky-time="${escapeHtml(r.submittedAt ? hhmm(r.submittedAt) : "")}">削除</button>` : ""}</td></tr>`;
  const candidateChips = (names) => names.map((n) => `<button type="button" class="dash-ky-add" data-ky-add="${escapeHtml(n)}"${canEdit ? "" : " disabled"}>＋ ${escapeHtml(n)}</button>`).join("");
  const prevLabel = ky.candidates.previousDate ? (() => { const [, pm, pd] = ky.candidates.previousDate.split("-").map(Number); return `${pm}/${pd}`; })() : "";
  const kyManageHtml = `
    ${ky.syncError ? `<p class="dash-ky-missing dash-ky-sync-error" role="alert">${escapeHtml(ky.syncError)}</p>` : ""}
    ${kyManageSummary}
    ${ky.notSubmittedCount ? `<p class="dash-ky-missing">未提出: ${ky.notSubmittedNames.map((n) => escapeHtml(n)).join("・")}</p>` : ""}
    ${ky.rows.length
      ? `<div class="dash-table-wrap"><table class="dash-table dash-ky-table"><thead><tr><th>業者</th><th>状態</th><th class="num">提出時刻</th><th>操作</th></tr></thead><tbody>${ky.groups ? ky.groups.map((g) => `<tr class="dash-ky-group-row"><th colspan="4">${escapeHtml(g.label)}</th></tr>${g.rows.map(kyRowHtml).join("")}`).join("") : ky.rows.map(kyRowHtml).join("")}</tbody></table></div>`
      : `<p class="dash-sub">この日の日報の業者が、提出対象（未提出）に自動で入ります。日報がまだ無いときは、業者名を入れて登録できます。</p>`}
    ${canEdit
      ? `<div class="dash-ky-candidates">
          ${ky.candidates.removed.length ? `<p class="dash-sub">提出対象から外した業者（日報にあっても自動では戻りません。押すと対象に戻します・未提出から）</p><div class="dash-ky-chips dash-ky-removed">${candidateChips(ky.candidates.removed)}</div>` : ""}
          ${ky.candidates.today.length ? `<p class="dash-sub">この日の日報の業者（押すと対象に追加）</p><div class="dash-ky-chips">${candidateChips(ky.candidates.today)}</div>` : ""}
          ${ky.candidates.previous.length ? `<p class="dash-sub">前の作業日（${prevLabel}）の業者（候補。押した業者だけ対象に追加）</p><div class="dash-ky-chips">${candidateChips(ky.candidates.previous)}</div>` : ""}
          <form class="dash-ky-form"><input type="text" class="dash-ky-name" placeholder="業者名を入力（日報に無い業者も登録できます）" aria-label="追加する業者名"><button type="submit" class="secondary-btn">追加</button></form>
        </div>`
      : ""}
    <p class="dash-sub">会社指定の紙のKY活動表が現場に提出されたかだけを記録します（KYの内容は記録しません）。「未提出」は紙がまだ提出されていないという意味です。この日の日報の業者は提出対象に自動で入りますが、提出状況は日報の入力・確認・署名とは連動しません（日報を直しても・消しても提出状況と提出時刻は残ります）。「提出済み」を押した時刻を提出時刻として記録します。業者は業者名で区別します（表記が違えば別の業者）。不要な業者は［削除］で提出対象から外せます。</p>`;

  const worksHtml = model.works.length
    ? `<div class="dash-table-wrap"><table class="dash-table">
        <thead><tr><th>業者</th><th>工種</th><th>予定/実績</th><th>作業時間</th><th>作業内容</th><th>職長</th><th>使用機械</th></tr></thead>
        <tbody>${model.works
          .map((w) => `<tr><td>${escapeHtml(w.vendor)}</td><td>${escapeHtml(w.occupation)}</td><td class="num">${w.planned ?? "-"} / ${w.actual ?? "-"}</td><td>${escapeHtml(w.hours)}${w.hoursDuration ? `<br><small class="dash-sub">${escapeHtml(w.hoursDuration)}</small>` : ""}</td><td>${escapeHtml(w.content)}</td><td>${escapeHtml(w.foreman)}</td><td>${escapeHtml(w.machinery)}</td></tr>`)
          .join("")}</tbody></table></div>`
    : empty("本日の作業（日誌の業者欄）はまだありません。");

  // 現場掲示の欄（欄名・並びは boardContent.js の BOARD_SECTIONS。A3の印刷も同じ定義を使う）
  // 監督予定・社内連絡（日報の supervisorSchedule。全件・開始時刻の順。A3も同じデータ）
  const scheduleHtml = (model.schedule || []).length
    ? `<div class="dash-table-wrap"><table class="dash-table dash-schedule"><thead><tr><th>時間</th><th>内容</th><th>場所・所在</th><th>連絡事項</th></tr></thead><tbody>${model.schedule
        .map((r) => `<tr><td class="t">${escapeHtml(r.start)}${r.start || r.end ? "～" : ""}${escapeHtml(r.end)}</td><td>${escapeHtml(r.title)}</td><td>${escapeHtml(r.place)}</td><td>${escapeHtml(r.note)}</td></tr>`)
        .join("")}</tbody></table></div>`
    : empty(model.reportId ? "日誌の「監督予定・社内連絡」に入力すると、ここに表示されます。" : "この日の日誌はまだありません。");
  const BOARD_ICONS = { schedule: "📢", works: "👷", flow: "", deliveries: "🚚", focus: "🎯", ky: "📝", patrol: "🔍", safety: "⚠️", staff: "👷", coordination: "🤝", notice: "📢", tomorrow: "📅" };
  const tomorrowHtml = textCard(model.diary?.tomorrowPlan, "日誌の「明日の予定」に入力すると、ここに表示されます。");
  const boardBody = {
    works: model.isWork ? vendorHtml + `<h4 class="dash-subhead">作業内容・職長・使用機械</h4>` + worksHtml : "",
    flow: flowHtml,
    schedule: scheduleHtml,
    deliveries: deliveryHtml,
    focus: focusHtml,
    ky: kyBoardHtml,
    patrol: patrolBoardHtml,
    safety: safetyHtml,
    staff: staffHtml,
    coordination: coordHtml,
    notice: noticeHtml,
    tomorrow: tomorrowHtml
  };
  const boardHtml = BOARD_SECTIONS.filter((sec) => boardBody[sec.key])
    .map((sec) => `<section class="dash-card${sec.key === "works" ? " dash-card-wide" : ""}${sec.key === "flow" ? " dash-card-flow" : ""}${sec.key === "ky" ? " dash-ky-board" : ""}" data-board-section="${sec.key}"><h3>${BOARD_ICONS[sec.key] ? BOARD_ICONS[sec.key] + " " : ""}${escapeHtml(sec.title)}${sec.key === "deliveries" && model.deliveries.length ? `<span class="dash-dlv-count">搬入${inCount}件・搬出${outCount}件</span>` : ""}</h3>${boardBody[sec.key]}</section>`)
    .join("");

  parkCalendar();
  root.innerHTML = `
    <div class="dash-head">
      <div class="dash-title-row">
        <h2 class="dash-title">🏗 現場ダッシュボード</h2>
        <div class="dash-date">
          <button type="button" class="secondary-btn dash-nav" data-shift="-1" aria-label="前の日">◀</button>
          <input type="date" class="dash-date-input" value="${escapeHtml(h.date)}" aria-label="表示する日">
          <button type="button" class="secondary-btn dash-nav" data-shift="1" aria-label="次の日">▶</button>
          <button type="button" class="secondary-btn dash-nav" data-today="1">今日</button>
        </div>
      </div>
      <p class="dash-site">${escapeHtml(h.siteName)}　<span class="dash-sub">${escapeHtml(fmtDate(h.date, h.weekday))}</span></p>
      <div class="dash-chips">
        ${h.constructionNumber ? `<span class="dash-chip">工事番号 ${escapeHtml(h.constructionNumber)}</span>` : ""}
        ${infoBandHtml(model)}
      </div>
      ${progressHistoryHtml(h)}
      ${model.sameDayCount > 1 ? `<p class="dash-sub">この日の日誌が${model.sameDayCount}件あります（最後に更新したものを表示）。</p>` : ""}
    </div>
    <div class="dash-tabs" role="tablist">
      <button type="button" role="tab" class="dash-tab${currentTab === "board" ? " is-active" : ""}" data-tab="board" aria-selected="${currentTab === "board"}">📋 現場掲示</button>
      <button type="button" role="tab" class="dash-tab${currentTab === "manage" ? " is-active" : ""}" data-tab="manage" aria-selected="${currentTab === "manage"}">🛠 監督管理</button>
      <button type="button" class="dash-cal-jump" data-action="calendar">📅 日報カレンダー</button>
    </div>
    <div class="dash-grid dash-panel" data-panel="board"${currentTab === "board" ? "" : " hidden"}>
      ${boardStateHtml ? `<section class="dash-card dash-card-wide">${boardStateHtml}</section>` : ""}
      ${boardHtml}
      <p class="dash-sub dash-board-ver">現場掲示レイアウト ${escapeHtml(BOARD_LAYOUT_VERSION)}版（「🖨 現場掲示をA3印刷」も同じ内容・同じ版で印刷します）</p>
    </div>
    <div class="dash-grid dash-panel" data-panel="manage"${currentTab === "manage" ? "" : " hidden"}>
      <section class="dash-card dash-card-wide dash-today"><h3>✅ 今日の確認事項</h3>${stateHtml}${checksHtml}</section>
      <section class="dash-card dash-card-wide dash-ky"><h3>📝 本日の危険予知活動表 提出状況</h3>${kyManageHtml}</section>
      <section class="dash-card dash-card-wide"><h3>👥 本日の稼働（現場作業員・監督/職員）</h3>${crewHtml}</section>
      ${tradeBreakdownHtml ? `<section class="dash-card dash-card-wide"><h3>🔧 工種別の延べ人数（棟・業者ごと）</h3>${tradeBreakdownHtml}</section>` : ""}
      ${buildingHtml ? `<section class="dash-card dash-card-wide"><h3>🏢 棟別の延べ人数（本日・累計）</h3>${buildingHtml}</section>` : ""}
      <section class="dash-card"><h3>🏗 現場概要</h3>${overviewHtml}</section>
      <section class="dash-card"><h3>📈 昨日 → 今日</h3>${compareHtml}</section>
      <section class="dash-card"><h3>🔍 本日の巡回点検（03-2の巡回点検記録）</h3>${patrolHtml}</section>
      <section class="dash-card"><h3>📋 今日の日誌</h3>${diaryHtml}</section>
      <section class="dash-card"><h3>📊 日誌状況</h3>${statusHtml}</section>
      <section class="dash-card dash-card-wide"><h3>📅 日報カレンダー</h3><div class="dash-calendar-slot"></div></section>
    </div>
    <div class="dash-actions">
      ${canEdit ? `<button type="button" data-action="chorei" class="dash-chorei-btn">🗣 朝礼入力（今日の人数）</button><button type="button" data-action="diary">＋日誌</button><button type="button" data-action="deliveries" class="secondary-btn">🚚搬入・搬出</button><button type="button" data-action="companies" class="secondary-btn">👷業者</button>` : ""}
      <button type="button" data-action="print" class="secondary-btn">🖨 現場掲示をA3印刷</button>
      <button type="button" data-action="pdf" class="secondary-btn">📄 現場掲示のPDF（保存・共有）</button>
    </div>`;
  root.hidden = false;
  // 日報カレンダーを監督管理タブの中へ移す（要素そのものを移すので、描画・クリックの処理はそのまま動く）
  const slot = root.querySelector(".dash-calendar-slot");
  const cal = document.getElementById("reportCalendar");
  if (slot && cal) slot.appendChild(cal);
}

// 再描画（innerHTML の置き換え）でカレンダーの要素が消えないよう、いったん元の位置に戻す
const calendarHome = (() => { const cal = document.getElementById("reportCalendar"); if (!cal) return null; const mark = document.createComment("reportCalendar"); cal.before(mark); return mark; })();
function parkCalendar() {
  const cal = document.getElementById("reportCalendar");
  if (cal && calendarHome && root.contains(cal)) calendarHome.after(cal);
}

/** 表示するタブを切り替える（日報カレンダーから開いた日報を保存して戻ったときは監督管理） */
export function setDashboardTab(tab) {
  currentTab = tab === "manage" ? "manage" : "board";
  try { localStorage.setItem(TAB_KEY, currentTab); } catch { /* 保存できない環境でも切り替えは動く */ }
}

async function refresh() {
  const model = await loadModel(current.site, current.date);
  current.model = model;
  render(model);
}

/** 日誌を開く（その日の日誌があれば編集、無ければその日付で新規）。focus は入力画面で表示する欄 */
function openDiary(focus) {
  if (focus) window.__reportFormFocus = focus;
  const base = `/sites/${current.site.id}`;
  navigate(current.model.reportId ? `${base}/report/${current.model.reportId}` : `${base}/report/new?date=${current.date}`);
}

root?.addEventListener("click", async (e) => {
  const tab = e.target.closest(".dash-tab");
  if (tab) {
    currentTab = tab.dataset.tab === "manage" ? "manage" : "board";
    try { localStorage.setItem(TAB_KEY, currentTab); } catch { /* 保存できない環境でも切り替えは動く */ }
    root.querySelectorAll(".dash-tab").forEach((b) => { const on = b.dataset.tab === currentTab; b.classList.toggle("is-active", on); b.setAttribute("aria-selected", String(on)); });
    root.querySelectorAll(".dash-panel").forEach((p) => { p.hidden = p.dataset.panel !== currentTab; });
    return;
  }
  // 危険予知活動表: 提出済／未提出／対象外（提出済にした時刻はデータ層が自動で記録する）
  const kyState = e.target.closest("[data-ky-state]");
  if (kyState) {
    try { await setKyState(kyState.dataset.kyId, kyState.dataset.kyState); await refresh(); }
    catch (err) { showMessage(err.message, true); }
    return;
  }
  // 誤って登録した業者を提出状況から削除（確認のうえ。提出時刻も一緒に消える。日報の業者は変えない）
  const kyDel = e.target.closest("[data-ky-delete]");
  if (kyDel) {
    const dlg = document.getElementById("kyDeleteDialog");
    document.getElementById("kyDeleteText").textContent = `危険予知活動表の提出状況から「${kyDel.dataset.kyName}」を削除しますか？`;
    document.getElementById("kyDeleteNote").textContent = `${kyDel.dataset.kyTime ? `提出時刻（${kyDel.dataset.kyTime}）も削除されます。` : "提出時刻は記録されていません。"}日報や業者の情報（人数・作業時間・署名・写真・請求人工など）は削除されません。日報にこの業者が残っていても、自動では提出対象に戻りません（「提出対象から外した業者」から戻せます）。`;
    dlg.dataset.kyId = kyDel.dataset.kyDelete;
    dlg.showModal();
    document.getElementById("kyDeleteCancelBtn").focus();
    return;
  }
  const kyAdd = e.target.closest("[data-ky-add]");
  if (kyAdd) {
    try { await addKyVendor({ siteId: current.site.id, date: current.date, vendorName: kyAdd.dataset.kyAdd }); await refresh(); }
    catch (err) { showMessage(err.message, true); }
    return;
  }
  const nav = e.target.closest(".dash-nav");
  if (nav) {
    current.date = nav.dataset.today ? todayIso() : shiftDate(current.date, Number(nav.dataset.shift));
    await refresh();
    return;
  }
  // 今日の確認事項・要確認: その日の日報の該当箇所を開く（日報なしはカレンダーと同じ「この日の状態」）
  const attBtn = e.target.closest(".dash-att-go[data-att]");
  if (attBtn) {
    const c = current.model?.attention?.[Number(attBtn.dataset.att)];
    if (!c?.target) return;
    if (c.target.focus === "day" || !current.model.reportId) { current.onOpenDay?.(current.date); return; }
    const q = new URLSearchParams({ mode: "missing", focus: c.target.focus, from: "check" });
    if (c.target.companyId) q.set("cid", c.target.companyId);
    navigate(`/sites/${current.site.id}/report/${current.model.reportId}?${q}`);
    return;
  }
  const statusBtn = e.target.closest(".dash-status-row[data-filter]");
  if (statusBtn && current.onFilter) {
    current.onFilter(statusBtn.dataset.filter);
    return;
  }
  const action = e.target.closest("[data-action]")?.dataset.action;
  // 日報カレンダーへの入口（どちらのタブからでも）: 既存の［🛠 監督管理］タブに切り替えて、その中のカレンダーへ移動するだけ（2026-10-06）
  if (action === "calendar") {
    root.querySelector('.dash-tab[data-tab="manage"]')?.click();
    document.getElementById("reportCalendar")?.scrollIntoView({ block: "start" });
    return;
  }
  if (action === "diary") openDiary(null);
  if (action === "deliveries") openDiary("deliveries");
  if (action === "companies") openDiary("companies");
  if (action === "print") {
    const html = buildTodaySheetHtml(current.model);
    openReportPrintDialog({
      html,
      mode: "print",
      title: `現場掲示 今日の現場シート（${current.model.header.date}）A3横`,
      note: "A3・横向きで印刷してください（iPadは共有→プリント、Windowsは印刷画面で用紙A3・横を選択）。03-2の日報とは別の帳票で、日報の印刷記録には残りません。"
    });
  }
  // A3印刷と同じ印刷用HTMLから、A3横・1ページのPDFを作って共有・保存する（LINE等へ送る用。board-pdf.js）
  // 朝礼で聞いた業者ごとの実績人数を、表示している日の日報の実績人数へ続けて入力する（chorei-dialog.js）
  if (action === "chorei") {
    openChoreiDialog({ site: current.site, date: current.date, reportId: current.model.reportId, sameDayCount: current.model.sameDayCount, onSaved: () => refresh() });
  }
  if (action === "pdf") {
    openBoardPdfDialog({ html: buildTodaySheetHtml(current.model), siteName: current.model.header.siteName, date: current.model.header.date });
  }
});

document.getElementById("kyDeleteCancelBtn")?.addEventListener("click", () => document.getElementById("kyDeleteDialog").close());
document.getElementById("kyDeleteConfirmBtn")?.addEventListener("click", async () => {
  const dlg = document.getElementById("kyDeleteDialog");
  try {
    const removed = await deleteKyVendor(dlg.dataset.kyId);
    dlg.close();
    showMessage(`危険予知活動表の提出対象から「${removed.vendorName}」を削除しました（提出時刻も削除）。日報の業者は変わりません。`);
    await refresh();
  } catch (err) { showMessage(err.message, true); }
});

root?.addEventListener("submit", async (e) => {
  if (!e.target.classList.contains("dash-ky-form")) return;
  e.preventDefault();
  const input = e.target.querySelector(".dash-ky-name");
  try {
    const { created } = await addKyVendor({ siteId: current.site.id, date: current.date, vendorName: input.value });
    if (!created) showMessage("その業者はこの日の危険予知活動表に登録済みです。");
    await refresh();
  } catch (err) { showMessage(err.message, true); }
});

root?.addEventListener("change", async (e) => {
  if (!e.target.classList.contains("dash-date-input") || !e.target.value) return;
  current.date = e.target.value;
  await refresh();
});

/**
 * @param {object} site
 * @param {{onFilter?: (filter: string) => void}} [options] 日誌状況の数字を押したときに日報一覧を絞り込む
 */
export async function renderSiteDashboard(site, { onFilter, onOpenDay } = {}) {
  if (!root) return;
  // 日報を保存して戻ってきたときは、その日報の日付を表示する（report-form-view.js の returnAfterForm）
  const asked = window.__dashboardDate;
  window.__dashboardDate = null;
  const keepDate = asked?.siteId === site.id ? asked.date : current.site?.id === site.id && current.date ? current.date : todayIso();
  current = { site, date: keepDate, onFilter, onOpenDay, model: null };
  await refresh();
}
