// 印刷・PDF のダイアログの［← 戻る］（2026-11-29）。架空データ・Chromium＋WebKit（iPad の縦・横）
//   ・印刷のダイアログ（日報の工事日報PDF・紙に印刷、まとめて印刷、現場掲示のA3）、PDFのダイアログ（現場掲示のPDF）、月別の工事日報PDF の
//     いちばん上に［← 戻る］があり、ダイアログを下までスクロールしても画面に見えている（44px 以上）
//   ・押すと［閉じる］と同じくダイアログが閉じて、元の画面に戻る
const path = require("path");
const fs = require("fs");
const os = require("os");
const { chromium, webkit } = require("playwright");

const BASE = "http://localhost:8934/index.html";
const results = [];
const check = (name, pass, detail = "") => { results.push(pass); console.log(`[${pass ? "PASS" : "FAIL"}] ${name}${detail ? " - " + detail : ""}`); };

const seed = (page) => page.evaluate(async () => {
  const { createSite } = await import("/js/sites.js"); const { dbPut } = await import("/js/db.js"); const { stampNew } = await import("/js/utils.js");
  const s = await createSite({ name: "戻るボタンの確認現場", startDate: "2026-10-01", endDate: "2026-12-31" });
  const r = stampNew({ siteId: s.id, date: "2026-10-01", dayStatus: "work", weather: "晴れ", siteSupervisorNames: [], companies: [{ companyId: "c1", companyName: "アオバ塗装工業", occupation: "塗装", actualWorkerCount: "2", workContent: "外壁塗装" }] });
  await dbPut("reports", r);
  return { site: s.id, report: r.id };
});

// ダイアログを下までスクロールしてから、［← 戻る］が画面に見えているか・押して閉じるか
const tryBack = async (page, dialogId) => {
  await page.waitForFunction((id) => document.getElementById(id)?.open, dialogId, { timeout: 60000 });
  await page.waitForTimeout(500);
  const st = await page.evaluate((id) => {
    const d = document.getElementById(id);
    d.scrollTop = d.scrollHeight; // 下までスクロール（［閉じる］の位置）
    const b = d.querySelector(".dialog-back-btn");
    const r = b?.getBoundingClientRect(); const dr = d.getBoundingClientRect();
    const x = r ? r.left + r.width / 2 : 0, y = r ? r.top + r.height / 2 : 0;
    const hit = r ? document.elementFromPoint(x, y) : null;
    return { has: !!b, text: b?.textContent.trim(), first: d.firstElementChild === b, h: r ? Math.round(r.height) : 0, inView: !!r && r.top >= Math.max(0, dr.top) - 1 && r.bottom <= Math.min(window.innerHeight, dr.bottom) + 1, onTop: !!hit && (hit === b || b.contains(hit)), scrolled: d.scrollTop > 0 || d.scrollHeight <= d.clientHeight };
  }, dialogId);
  await page.click(`#${dialogId} .dialog-back-btn`);
  await page.waitForTimeout(300);
  const closed = !(await page.evaluate((id) => document.getElementById(id).open, dialogId));
  return { ...st, closed };
};

(async () => {
  for (const [bname, bt, vp] of [["Chromium", chromium, { width: 1180, height: 820 }], ["WebKit 縦", webkit, { width: 820, height: 1180 }], ["WebKit 横", webkit, { width: 1180, height: 820 }]]) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dialog-back-"));
    const ctx = await bt.launchPersistentContext(dir, { viewport: vp, deviceScaleFactor: 2, hasTouch: bname.startsWith("WebKit") });
    const page = await ctx.newPage(); const errors = []; page.on("pageerror", (e) => errors.push(e.message)); page.on("dialog", (d) => d.accept());
    await page.goto(BASE); await page.waitForSelector("#view-site-list:not([hidden])");
    const ids = await seed(page);
    const ok = (r) => r.has && r.text === "← 戻る" && r.first && r.h >= 44 && r.inView && r.onTop && r.closed;

    // 日報画面: 工事日報PDFを出力・紙に印刷
    await page.goto(`${BASE}#/sites/${ids.site}/report/${ids.report}`); await page.waitForSelector("#reportPdfBtn");
    await page.click("#reportPdfBtn"); let r = await tryBack(page, "reportPrintDialog");
    check(`${bname}: 日報［工事日報PDFを出力］のダイアログ: 下までスクロールしても上に［← 戻る］が見え、押すと閉じる`, ok(r), JSON.stringify(r));
    await page.click("#reportPrintBtn"); r = await tryBack(page, "reportPrintDialog");
    check(`${bname}: 日報［紙に印刷］のダイアログ: 同じく［← 戻る］で閉じる（日報画面に戻る）`, ok(r) && await page.isVisible("#reportPdfBtn"), JSON.stringify(r));
    // まとめて印刷
    await page.goto(`${BASE}#/sites`); await page.goto(`${BASE}#/sites/${ids.site}`); await page.waitForSelector("#bulkPrintBtn", { state: "attached" });
    await page.waitForFunction(() => document.querySelectorAll("#reportList li").length >= 1, null, { timeout: 20000 });
    await page.evaluate(() => { document.getElementById("reportBulkPanel").open = true; });
    await page.click("#bulkPrintBtn"); r = await tryBack(page, "reportPrintDialog");
    check(`${bname}: まとめて印刷のダイアログ: ［← 戻る］で閉じる`, ok(r), JSON.stringify(r));
    // 月別の工事日報PDF
    await page.click("#monthlyPdfBtn"); r = await tryBack(page, "monthlyPdfDialog");
    check(`${bname}: 月別の工事日報PDFのダイアログ: ［← 戻る］で閉じる`, ok(r), JSON.stringify(r));
    // 現場ダッシュボード: A3印刷・PDF
    await page.waitForSelector("#siteDashboard:not([hidden])");
    await page.click('#siteDashboard [data-action="print"]'); r = await tryBack(page, "reportPrintDialog");
    check(`${bname}: 現場掲示をA3印刷のダイアログ: ［← 戻る］で閉じる`, ok(r), JSON.stringify(r));
    await page.click('#siteDashboard [data-action="pdf"]');
    await page.waitForFunction(() => /作成しました|作成できませんでした/.test(document.getElementById("boardPdfStatus").textContent), null, { timeout: 60000 });
    r = await tryBack(page, "boardPdfDialog");
    check(`${bname}: 現場掲示のPDFのダイアログ: ［← 戻る］で閉じる`, ok(r), JSON.stringify(r));
    check(`${bname}: ページのエラーが無い`, errors.length === 0, errors.slice(0, 2).join(" / "));
    await ctx.close(); fs.rmSync(dir, { recursive: true, force: true });
  }
  const failed = results.filter((x) => !x).length;
  console.log(`\n${results.length - failed}/${results.length} passed`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
