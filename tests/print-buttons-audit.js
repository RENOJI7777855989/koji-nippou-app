// 印刷・PDF のボタンの総点検（2026-11-28）。架空データ・同梱の 03-2（セットアップリンクで登録）・Chromium と WebKit
//   アプリ内の印刷・PDF のボタンを実際に押し、次のどれかが起きることを確かめる（何も起きない＝反応しないボタンを見つける）:
//     ・印刷画面の命令（print()。自動テストでは印刷画面は開けないので、呼ばれたことを記録する）
//     ・PDF などのファイルを作って共有メニューに渡す（navigator.share を記録）／保存（ダウンロード）
//     ・ダイアログ・プレビューが開く／利用者に分かるメッセージが出る
//   ページのエラー（pageerror）も記録する。結果はボタンごとの表（console）と TEST_OUT_DIR/print-buttons.json。
//   実際の印刷画面・共有メニュー・プリンターは自動テストでは確かめられない（未確認）。
const path = require("path");
const fs = require("fs");
const os = require("os");
const { chromium, webkit } = require("playwright");
const { loadKey } = require("./helpers/templateKey.js");
const { waitForAsync } = require("./helpers/wait.js");

const BASE = "http://localhost:8934/index.html";
const OUT = process.env.TEST_OUT_DIR || fs.mkdtempSync(path.join(os.tmpdir(), "print-buttons-out-"));
fs.mkdirSync(OUT, { recursive: true });
const results = [];
const table = [];
const check = (name, pass, detail = "") => { results.push(pass); console.log(`[${pass ? "PASS" : "FAIL"}] ${name}${detail ? " - " + detail : ""}`); };

// すべての枠（印刷用の iframe を含む）で print() を記録し、印刷画面が開いた合図（beforeprint/afterprint）を送る
const STUBS = () => {
  const top = window.top;
  if (window === top) { window.__printed = []; window.__shared = []; }
  window.print = function () { try { top.__printed.push(document.title || location.href); } catch { /* 別のオリジン */ } window.dispatchEvent(new Event("beforeprint")); window.dispatchEvent(new Event("afterprint")); };
  if (window === top) {
    navigator.canShare = (d) => !!d?.files?.length;
    navigator.share = async (d) => { top.__shared.push((d.files || []).map((f) => ({ name: f.name, type: f.type, size: f.size }))); };
  }
};

const seed = (page) => page.evaluate(async () => {
  const { createSite, updateSite } = await import("/js/sites.js"); const { dbPut } = await import("/js/db.js"); const { stampNew } = await import("/js/utils.js");
  const s = await createSite({ name: "印刷点検の現場", startDate: "2026-09-28", endDate: "2026-10-31", constructionNumber: "K-2026-28" });
  await updateSite(s.id, { buildings: [{ id: "bTA", name: "TA号棟", active: true, order: 0 }] });
  const row = (id, name, trade, n, b) => ({ companyId: id, buildingId: "bTA", buildingName: "TA号棟", companyName: name, occupation: trade, plannedWorkerCount: n, actualWorkerCount: n, workHours: "08:00～17:00", workContent: `${trade}の作業`, billingManDays: b });
  const ids = {};
  for (const d of ["2026-09-29", "2026-09-30", "2026-10-01", "2026-10-02"]) {
    const r = stampNew({ siteId: s.id, date: d, dayStatus: "work", weather: "晴れ", temperature: "20", progressPercent: 10, siteSupervisorNames: [],
      companies: [row(`a${d}`, "アオバ塗装工業", "塗装", "3", "3"), row(`i${d}`, "イズミ足場工業", "足場", "2", "")], timeline: [{ id: "t1", time: "08:00", title: "朝礼", kind: "chorei", status: "plan" }] });
    await dbPut("reports", r); ids[d] = r.id;
  }
  // 見積比較（積算1件・業者見積1件）
  const eb = stampNew({ siteId: s.id, sourceFileName: "積算.xlsx", importedAt: new Date().toISOString() }); await dbPut("estimateBatches", eb);
  await dbPut("estimateItems", stampNew({ siteId: s.id, estimateBatchId: eb.id, category: "塗装", name: "外壁塗装", spec: "", quantity: 10, unit: "m2", unitPrice: 1000, amount: 10000, sourceRow: 1 }));
  const vb = stampNew({ siteId: s.id, vendorName: "アオバ塗装工業", sourceFileType: "excel", importedAt: new Date().toISOString() }); await dbPut("vendorQuoteBatches", vb);
  await dbPut("vendorQuoteItems", stampNew({ siteId: s.id, vendorQuoteBatchId: vb.id, category: "塗装", name: "外壁塗装", spec: "", quantity: 10, unit: "m2", unitPrice: 1100, amount: 11000, sourceRow: 1 }));
  return { site: s.id, ...ids };
});

async function run(bt, bname, vp) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `print-buttons-${bname}-`));
  const ctx = await bt.launchPersistentContext(dir, { viewport: vp, deviceScaleFactor: 2, acceptDownloads: true, hasTouch: bname === "webkit" });
  await ctx.addInitScript(STUBS);
  const page = await ctx.newPage();
  const errors = []; page.on("pageerror", (e) => errors.push(e.message)); page.on("dialog", (d) => d.accept());
  let downloads = 0; page.on("download", () => { downloads++; });
  const counts = () => page.evaluate(() => ({ printed: window.__printed.length, shared: window.__shared.length }));
  const toast = () => page.evaluate(() => [...document.querySelectorAll(".message, #message, .toast")].map((e) => e.textContent).join(" "));
  const rec = async (area, label, fn, expect) => {
    const before = { ...(await counts()), downloads, errors: errors.length };
    let err = "";
    try { await fn(); } catch (e) { err = e.message.split("\n")[0]; }
    await page.waitForTimeout(400);
    const after = { ...(await counts()), downloads, errors: errors.length };
    const got = { printed: after.printed - before.printed, shared: after.shared - before.shared, downloads: after.downloads - before.downloads, pageErrors: after.errors - before.errors };
    const ok = !err && got.pageErrors === 0 && (await expect(got));
    table.push({ browser: bname, area, button: label, ok, ...got, error: err || (got.pageErrors ? errors.slice(-got.pageErrors).join(" / ") : "") });
    check(`${bname}: ${area}［${label}］`, ok, JSON.stringify({ ...got, err }));
  };
  const waitStatus = (sel) => page.waitForFunction((s) => /作成しました|作成できませんでした/.test(document.querySelector(s)?.textContent || ""), sel, { timeout: 120000 });
  const dialogOpen = (id) => page.waitForFunction((i) => document.getElementById(i)?.open, id, { timeout: 60000 });

  await page.goto(BASE); await page.waitForSelector("#view-site-list:not([hidden])");
  await page.goto(`${BASE}#setup=${loadKey()}`); await page.waitForSelector("#view-site-list:not([hidden])");
  await waitForAsync(page, async () => (await (await import("/js/db.js")).dbGetAll("reportTemplates")).some((t) => t.bundledId), null, { timeout: 30000 });
  const ids = await seed(page);

  // ===== 日報画面 =====
  await page.goto(`${BASE}#/sites/${ids.site}/report/${ids["2026-10-01"]}`); await page.waitForSelector("#reportPdfBtn");
  // 押した直後の表示（2026-11-28）: 印刷用データを作る間、ボタンは「作成中…」で押せず、メッセージが出る。二度押ししても処理は1回
  const busy = await page.evaluate(async () => {
    const btn = document.getElementById("reportPrintBtn");
    const opens = []; const dlg = document.getElementById("reportPrintDialog"); const orig = dlg.showModal.bind(dlg); dlg.showModal = () => { opens.push(1); orig(); };
    const label = btn.textContent; btn.click(); btn.click();
    await new Promise((r) => setTimeout(r, 30));
    const during = { busy: btn.getAttribute("aria-busy"), disabled: btn.disabled, text: btn.textContent, msg: document.getElementById("message").textContent };
    for (let i = 0; i < 300 && !dlg.open; i++) await new Promise((r) => setTimeout(r, 50));
    await new Promise((r) => setTimeout(r, 300));
    const after = { busy: btn.getAttribute("aria-busy"), disabled: btn.disabled, text: btn.textContent, opens: opens.length };
    dlg.showModal = orig; dlg.close();
    return { label, during, after };
  });
  check(`${bname}: 日報画面［印刷］を押した直後は「作成中…」・押せない・メッセージが出る、終わるとボタンが元に戻る、二度押ししても印刷のダイアログは1回`, busy.during.busy === "true" && busy.during.disabled && /作成しています/.test(busy.during.text) && /作成しています/.test(busy.during.msg) && busy.after.busy === null && !busy.after.disabled && busy.after.text === busy.label && busy.after.opens === 1, JSON.stringify(busy));
  await rec("日報画面", "工事日報PDFを出力", async () => { await page.click("#reportPdfBtn"); await dialogOpen("reportPrintDialog"); }, async () => page.isVisible("#reportOnePageBtn"));
  await rec("日報画面＞PDFのダイアログ", "工事日報PDFを作成（A3・1ページ）", async () => { await page.click("#reportOnePageBtn"); await waitStatus("#reportPrintStatus"); }, async () => /作成しました/.test(await page.textContent("#reportPrintStatus")));
  await rec("日報画面＞PDFのダイアログ", "PDFを共有", () => page.click("#reportOnePageShareBtn"), async (g) => g.shared === 1);
  await rec("日報画面＞PDFのダイアログ", "PDFを保存", () => page.click("#reportOnePageSaveBtn"), async (g) => g.downloads === 1);
  await rec("日報画面＞PDFのダイアログ", "ブラウザの印刷画面からPDFにする", () => page.click("#reportPrintBrowserToggle"), async () => page.isVisible("#reportPrintOpenBtn"));
  await rec("日報画面＞PDFのダイアログ", "印刷画面を開く", () => page.click("#reportPrintOpenBtn"), async (g) => g.printed === 1);
  await rec("日報画面＞PDFのダイアログ", "共有メニューから印刷", () => page.click("#reportPrintShareBtn"), async (g) => g.shared === 1);
  await page.click("#reportPrintCloseBtn");
  await rec("日報画面", "紙に印刷", async () => { await page.click("#reportPrintBtn"); await dialogOpen("reportPrintDialog"); }, async () => page.isVisible("#reportPrintOpenBtn"));
  await rec("日報画面＞印刷のダイアログ", "印刷画面を開く", () => page.click("#reportPrintOpenBtn"), async (g) => g.printed === 1);
  await rec("日報画面＞印刷のダイアログ", "紙に印刷できた（記録する）", () => page.click("#reportPrintDoneBtn"), async () => (await page.evaluate(async (id) => (await (await import("/js/db.js")).dbGet("reports", id)).printCount, ids["2026-10-01"])) === 1);
  if (await page.evaluate(() => document.getElementById("reportPrintDialog").open)) await page.click("#reportPrintCloseBtn");

  // ===== 現場詳細: まとめて出力 =====
  const openBulk = async () => { await page.goto(`${BASE}#/sites`); await page.goto(`${BASE}#/sites/${ids.site}`); await page.waitForSelector("#bulkPdfBtn", { state: "attached" }); await page.waitForFunction(() => document.querySelectorAll("#reportList li").length >= 1, null, { timeout: 20000 }); await page.evaluate(() => { document.getElementById("reportBulkPanel").open = true; }); };
  await openBulk();
  await rec("現場詳細＞まとめて出力", "工事日報PDF（一覧の日報を1つに）", async () => { await page.click("#bulkPdfBtn"); await dialogOpen("reportPrintDialog"); await page.click("#reportOnePageBtn"); await waitStatus("#reportPrintStatus"); }, async () => /作成しました/.test(await page.textContent("#reportPrintStatus")));
  await page.click("#reportPrintCloseBtn");
  await rec("現場詳細＞まとめて出力", "まとめて紙に印刷", async () => { await page.click("#bulkPrintBtn"); await dialogOpen("reportPrintDialog"); await page.click("#reportPrintOpenBtn"); }, async (g) => g.printed === 1);
  await page.click("#reportPrintCloseBtn");
  await rec("現場詳細＞まとめて出力", "台帳PDF（台帳形式）", async () => { await page.click("#ledgerPrintBtn"); await dialogOpen("reportPrintDialog"); await page.waitForTimeout(1500); await page.click("#reportPrintOpenBtn"); }, async (g) => g.printed === 1);
  await page.click("#reportPrintCloseBtn");
  // 月別の工事日報PDF（2026-11-28 追加）
  if (await page.$("#monthlyPdfBtn")) {
    await rec("現場詳細＞まとめて出力", "月別の工事日報PDF", async () => { await page.click("#monthlyPdfBtn"); await dialogOpen("monthlyPdfDialog"); }, async () => page.isVisible("#monthlyPdfMakeBtn"));
    await rec("現場詳細＞月別の工事日報PDF", "PDFを作成", async () => { await page.click("#monthlyPdfMakeBtn"); await waitStatus("#monthlyPdfStatus"); }, async () => /作成しました/.test(await page.textContent("#monthlyPdfStatus")));
    await rec("現場詳細＞月別の工事日報PDF", "共有", () => page.click("#monthlyPdfShareBtn"), async (g) => g.shared === 1);
    await rec("現場詳細＞月別の工事日報PDF", "保存", () => page.click("#monthlyPdfSaveBtn"), async (g) => g.downloads === 1);
    await page.click("#monthlyPdfCloseBtn");
  }

  // ===== 現場ダッシュボード =====
  await page.goto(`${BASE}#/sites`); await page.goto(`${BASE}#/sites/${ids.site}`); await page.waitForSelector("#siteDashboard:not([hidden])");
  // 最初の表示が終わる前に日付を変えると、表示の終わりで今日に戻ることがある。10/1 の表示（朝礼入力の日報）になるまで設定し直す
  for (let i = 0; i < 10; i++) {
    await page.$eval("#siteDashboard .dash-date-input", (el) => { el.value = "2026-10-01"; el.dispatchEvent(new Event("change", { bubbles: true })); }); await page.waitForTimeout(800);
    if (await page.$eval("#siteDashboard .dash-date-input", (el) => el.value) === "2026-10-01") break;
  }
  await rec("現場ダッシュボード", "現場掲示をA3印刷", async () => { await page.click('#siteDashboard [data-action="print"]'); await dialogOpen("reportPrintDialog"); await page.click("#reportPrintOpenBtn"); }, async (g) => g.printed === 1);
  await page.click("#reportPrintCloseBtn");
  await rec("現場ダッシュボード", "現場掲示のPDF（保存・共有）", async () => { await page.click('#siteDashboard [data-action="pdf"]'); await dialogOpen("boardPdfDialog"); await waitStatus("#boardPdfStatus"); }, async () => /作成しました/.test(await page.textContent("#boardPdfStatus")));
  await rec("現場ダッシュボード＞PDFのダイアログ", "共有", () => page.click("#boardPdfShareBtn"), async (g) => g.shared === 1);
  await rec("現場ダッシュボード＞PDFのダイアログ", "PDFを保存", () => page.click("#boardPdfSaveBtn"), async (g) => g.downloads === 1);
  await page.click("#boardPdfCloseBtn");
  // 朝礼入力のPDF
  // 日付を切り替えた直後はダッシュボードの読み直しが終わっていないことがある。業者の行が出るまで開き直す（前の日付で開いた場合）
  for (let i = 0; i < 5; i++) {
    await page.click('#siteDashboard [data-action="chorei"]'); await dialogOpen("choreiDialog"); await page.waitForTimeout(500);
    if (await page.$$eval(".chorei-row", (rs) => rs.length) > 0) break;
    await page.evaluate(() => document.getElementById("choreiDialog").close()); await page.waitForTimeout(1000);
  }
  // 請求人工が未入力の行は 0 を入れて開く（2026-11-29）ので、PDFの前に［保存］して開き直す
  await page.click("#choreiSaveBtn"); await page.waitForFunction(() => !document.getElementById("choreiDialog").open); await page.waitForTimeout(300);
  await page.click('#siteDashboard [data-action="chorei"]'); await dialogOpen("choreiDialog"); await page.waitForTimeout(500);
  await rec("朝礼入力", "業者別稼働・請求人工 PDF出力", async () => { await page.waitForSelector("#choreiPdfBtn", { state: "visible", timeout: 30000 }); await page.$eval("#choreiPdfBtn", (b) => b.scrollIntoView({ block: "center" })); await page.click("#choreiPdfBtn"); await dialogOpen("boardPdfDialog"); await waitStatus("#boardPdfStatus"); }, async () => /作成しました/.test(await page.textContent("#boardPdfStatus")));
  await rec("朝礼入力＞PDFのダイアログ", "印刷", async () => { await page.click("#boardPdfPrintBtn"); await dialogOpen("reportPrintDialog"); await page.click("#reportPrintOpenBtn"); }, async (g) => g.printed === 1);
  await page.click("#reportPrintCloseBtn");
  // 開いたままのダイアログ（PDF・朝礼入力）を閉じる
  await page.evaluate(() => ["boardPdfDialog", "choreiDialog", "reportPrintDialog"].forEach((id) => { const d = document.getElementById(id); if (d?.open) d.close(); }));

  // ===== 業者管理＞照合・PDF =====
  await page.goto(`${BASE}#/sites`); await page.goto(`${BASE}#/sites/${ids.site}/vendors`); await page.waitForSelector("#view-vendor-management:not([hidden])");
  await page.selectOption("#vendorMgmtMonth", "2026-10"); await page.waitForTimeout(300); await page.click('[data-vm-tab="reconcile"]'); await page.waitForTimeout(300);
  for (const [k, label] of [["billing", "請求人工PDF（業者別）"], ["activity", "業者別稼働PDF（業者別）"], ["reconcile", "照合表をPDF出力"]]) {
    await rec("業者管理＞照合・PDF", label, async () => { await page.click(`.vm-pdf-btn[data-pdf="${k}"]`); await dialogOpen("boardPdfDialog"); await waitStatus("#boardPdfStatus"); await page.click("#boardPdfShareBtn"); }, async (g) => g.shared === 1);
    await page.click("#boardPdfCloseBtn");
  }
  await page.selectOption(".vm-pdf-vendor-select", { label: "アオバ塗装工業" }); await page.waitForTimeout(300);
  await rec("業者管理＞照合・PDF（1業者）", "請求人工PDF → 印刷", async () => { await page.click('.vm-pdf-btn[data-pdf="billing"]'); await dialogOpen("boardPdfDialog"); await waitStatus("#boardPdfStatus"); await page.click("#boardPdfPrintBtn"); await dialogOpen("reportPrintDialog"); await page.click("#reportPrintOpenBtn"); }, async (g) => g.printed === 1);
  await page.click("#reportPrintCloseBtn");

  // ===== 帳票出力（#/report-output）=====
  await page.goto(`${BASE}#/report-output?siteId=${ids.site}&reportId=${ids["2026-10-01"]}`); await page.waitForSelector("#view-report-output:not([hidden])"); await page.waitForTimeout(800);
  await page.selectOption("#outputFormatSelect", "pdf").catch(() => {});
  await rec("帳票出力", "プレビュー → 印刷する", async () => { await page.click("#outputPreviewBtn"); await page.waitForSelector("#outputPrintBtn:not([hidden])", { timeout: 60000 }); await page.click("#outputPrintBtn"); }, async (g) => g.printed === 1);
  await rec("帳票出力", "共有メニューから印刷", () => page.click("#outputPrintShareBtn"), async (g) => g.shared === 1);
  await rec("帳票出力", "紙に印刷できた（印刷状態に記録）", () => page.click("#outputPrintedRecordBtn"), async () => page.isHidden("#outputPrintedRecordBtn"));

  // ===== 見積比較 =====
  await page.goto(`${BASE}#/sites/${ids.site}/vendor-quotes/compare`); await page.waitForSelector("#view-comparison:not([hidden])"); await page.waitForTimeout(1000);
  await rec("見積比較", "PDF出力用プレビュー", () => page.click("#comparisonExportPdfBtn"), async () => page.isVisible("#comparisonPrintBtn"));
  await rec("見積比較", "印刷する", () => page.click("#comparisonPrintBtn"), async (g) => g.printed === 1);
  await rec("見積比較", "共有メニューから印刷", () => page.click("#comparisonPrintShareBtn"), async (g) => g.shared === 1);

  check(`${bname}: ページのエラーが無い`, errors.length === 0, errors.slice(0, 3).join(" / "));
  await ctx.close(); fs.rmSync(dir, { recursive: true, force: true });
}

(async () => {
  await run(chromium, "chromium", { width: 1180, height: 900 });
  await run(webkit, "webkit", { width: 820, height: 1180 }); // iPad の縦（Safari と同じエンジン）
  fs.writeFileSync(path.join(OUT, "print-buttons.json"), JSON.stringify(table, null, 1));
  console.log("\nボタンごとの結果:");
  for (const t of table) console.log(`${t.ok ? "OK " : "NG "} ${t.browser.padEnd(8)} ${t.area}［${t.button}］ 印刷${t.printed} 共有${t.shared} 保存${t.downloads}${t.error ? " エラー: " + t.error : ""}`);
  const failed = results.filter((x) => !x).length;
  console.log(`\n${results.length - failed}/${results.length} passed`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
