/* ==========================================================
   月別の工事日報PDF（2026-11-28。index.html の #monthlyPdfDialog。現場詳細の「まとめて出力・工事完了」から開く）
   ・年月を選ぶ（日報がある月だけを並べる。複数選べる）。1か月分＝1つのPDF、複数の月は月ごとに別のPDF。
   ・PDFは［工事日報PDFを作成（A3・1ページ）］と同じ作り方（company-pdf.js の buildCompanyOnePagePdf。会社指定様式の
     紙面を1日報1ページの画像にする）。レイアウト・用紙・向きは今の工事日報PDFのまま。日付の順（reportMonthly.js）。
   ・会社指定様式が無い月は作らず、理由を出す（アプリ独自のレイアウトの日報は［まとめて紙に印刷］で印刷する）。
   ・作ったPDFは［共有］（全部を共有メニューへ）か［保存］（1件ならPDF、2件以上ならZIP）。
   ・日報は読むだけで、何も書き込まない（出力の記録＝日報の出力履歴にも書かない）。
   ========================================================== */

import { listReportsBySite } from "../reports.js";
import { buildReportsPrintHtml } from "../reportPrint.js";
import { buildCompanyOnePagePdf } from "./company-pdf.js";
import { reportsByMonth, monthLabel, monthlyPdfBaseName } from "../reportMonthly.js";
import { buildZip } from "../zipUtil.js";
import { escapeHtml } from "../utils.js";
import { printFileName } from "../printSupport.js";

const dialog = document.getElementById("monthlyPdfDialog");
const listEl = document.getElementById("monthlyPdfMonths");
const statusEl = document.getElementById("monthlyPdfStatus");
const warnEl = document.getElementById("monthlyPdfWarnings");
const makeBtn = document.getElementById("monthlyPdfMakeBtn");
const shareBtn = document.getElementById("monthlyPdfShareBtn");
const saveBtn = document.getElementById("monthlyPdfSaveBtn");
const noteEl = document.getElementById("monthlyPdfNote");

let ctx = null; // { site, months }
let files = [];
let zipBlob = null;
let zipName = "";

function canShare(list) {
  try { return typeof navigator !== "undefined" && typeof navigator.share === "function" && typeof navigator.canShare === "function" && navigator.canShare({ files: list }); } catch { return false; }
}

function setReady(list) {
  files = list;
  const ok = list.length > 0;
  const sharable = ok && canShare(list);
  shareBtn.hidden = !sharable;
  saveBtn.hidden = !ok;
  saveBtn.textContent = list.length > 1 ? "ZIPで保存" : "PDFを保存";
  saveBtn.classList.toggle("secondary-btn", sharable);
  noteEl.textContent = !ok ? "" : sharable
    ? "［共有］でiPadの共有メニューが開きます（ファイルに保存・プリント・LINE・メールなど）。"
    : `この端末・ブラウザはファイルの共有に対応していないため、［${saveBtn.textContent}］で保存してください。`;
}

/** @param {{site: object}} p */
export async function openMonthlyPdfDialog({ site }) {
  const reports = await listReportsBySite(site.id);
  const months = reportsByMonth(reports);
  ctx = { site, months };
  zipBlob = null;
  warnEl.hidden = true;
  warnEl.textContent = "";
  setReady([]);
  if (!months.length) {
    listEl.innerHTML = `<p class="empty-message">この現場には日報がありません（PDFは作りません）。</p>`;
    makeBtn.disabled = true;
    statusEl.textContent = "";
  } else {
    listEl.innerHTML = months.map((m, i) => `<label class="monthly-pdf-month"><input type="checkbox" value="${escapeHtml(m.month)}"${i === 0 ? " checked" : ""}> ${escapeHtml(m.label)}<span class="dash-sub">（日報 ${m.reports.length}件: ${escapeHtml(m.reports[0].date.slice(5).replace("-", "/"))}〜${escapeHtml(m.reports[m.reports.length - 1].date.slice(5).replace("-", "/"))}）</span></label>`).join("");
    // 開くたびに選択を初期の状態（一番新しい月だけ）に戻す（WebKit は同じ内容の選択欄を作り直すと前のチェックを引き継ぐことがあった）
    listEl.querySelectorAll("input").forEach((x, i) => { x.checked = i === 0; });
    makeBtn.disabled = false;
    statusEl.textContent = "PDFにする年月を選び、［PDFを作成］を押してください（1か月分＝1つのPDF。複数の月を選ぶと月ごとに別のPDFになります）。";
  }
  if (!dialog.open) dialog.showModal();
}

makeBtn?.addEventListener("click", async () => {
  if (!ctx) return;
  const picked = [...listEl.querySelectorAll("input:checked")].map((x) => x.value);
  const targets = ctx.months.filter((m) => picked.includes(m.month)).sort((a, b) => a.month.localeCompare(b.month));
  if (!targets.length) { setReady([]); zipBlob = null; statusEl.textContent = "PDFにする年月を選んでください（日報がある月だけが並んでいます）。"; return; }
  const my = ctx;
  makeBtn.disabled = true;
  setReady([]);
  zipBlob = null;
  const made = [];
  const problems = [];
  const warnings = [];
  try {
    for (let i = 0; i < targets.length; i++) {
      const m = targets[i];
      statusEl.textContent = `PDFを作成しています…（${i + 1}／${targets.length}: ${m.label}・日報 ${m.reports.length}件）`;
      const built = await buildReportsPrintHtml(m.reports.map((r) => r.id), `${my.site.name} 工事日報 ${m.label}`);
      if (!built.usedCompanyTemplate) { problems.push(`${m.label}: 会社指定様式が見つからない日報があるため、PDFを作れませんでした（［まとめて紙に印刷］で印刷するか、ブラウザの印刷画面からPDFにしてください）。`); continue; }
      for (const w of built.warnings) warnings.push(`${m.label} ${w}`);
      const { file, pages } = await buildCompanyOnePagePdf(built.html, monthlyPdfBaseName(my.site.name, m.month));
      made.push({ file, pages, label: m.label, count: m.reports.length });
    }
    if (ctx !== my) return;
    if (made.length > 1) {
      const mods = new Map();
      for (const x of made) mods.set(x.file.name, new Uint8Array(await x.file.arrayBuffer()));
      zipName = printFileName(`工事日報_${my.site.name || "現場"}_${made[0].label}〜${made[made.length - 1].label}`, "zip");
      zipBlob = buildZip({ buffer: new Uint8Array(0), entries: new Map() }, mods, "application/zip");
    }
    setReady(made.map((x) => x.file));
    const lines = made.map((x) => `${x.file.name}（${x.label}・日報${x.count}件＝${x.pages}ページ・${Math.max(1, Math.round(x.file.size / 1024))}KB）`);
    statusEl.textContent = made.length ? `作成しました: ${lines.join("、")}${problems.length ? `。作れなかった月: ${problems.length}件` : ""}` : `PDFを作成できませんでした。${problems.join(" ")}`;
    const notes = [...problems, ...warnings];
    warnEl.hidden = !notes.length;
    warnEl.textContent = notes.length ? `注意: ${notes.join(" ／ ")}` : "";
  } catch (err) {
    if (ctx === my) statusEl.textContent = `PDFを作成できませんでした: ${err.message}`;
  } finally {
    makeBtn.disabled = false;
  }
});

shareBtn?.addEventListener("click", async () => {
  if (!files.length) return;
  try {
    // ボタンを押した直後に呼ぶ（間に待ちを挟むと共有が許可されない）
    await navigator.share({ files, title: files.length > 1 ? zipName.replace(/\.zip$/, "") : files[0].name.replace(/\.pdf$/, "") });
    statusEl.textContent = `共有しました: ${files.length}件`;
  } catch (err) {
    if (err?.name === "AbortError") return;
    statusEl.textContent = `共有できませんでした（${err?.name || "エラー"}）。［${saveBtn.textContent}］で保存してください。`;
  }
});

saveBtn?.addEventListener("click", () => {
  if (!files.length) return;
  const blob = files.length > 1 && zipBlob ? zipBlob : files[0];
  const name = files.length > 1 && zipBlob ? zipName : files[0].name;
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
  statusEl.textContent = `保存しました: ${name}`;
});

document.getElementById("monthlyPdfCloseBtn")?.addEventListener("click", () => { ctx = null; dialog.close(); });
export { monthLabel };
