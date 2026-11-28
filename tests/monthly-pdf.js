// 月別の工事日報PDF（2026-11-28）。架空データ・同梱の 03-2（セットアップリンクで登録）。Chromium＋WebKit（iPad の縦）
//   ・年月ごとの抽出（月末・月初・年末年始の境目、削除済みは入れない、同じ日の2件は両方・作成した順）・日付の順
//   ・1か月分＝1つのPDF（A3横・日報1件＝1ページ）、複数の月は月ごとに別のPDF・ファイル名に現場名と年月・ZIPでまとめて保存
//   ・他の月の日報が混ざらない（ページ数＝その月の日報の数）・日報の無い月は並ばない・日報の無い現場は作らない
//   ・会社指定様式が無い現場はPDFを作らず理由を出す・日報のデータ（出力の記録を含む）を変えない
const path = require("path");
const fs = require("fs");
const os = require("os");
const { chromium, webkit } = require("playwright");
const { loadKey } = require("./helpers/templateKey.js");
const { waitForAsync } = require("./helpers/wait.js");

const BASE = "http://localhost:8934/index.html";
const OUT = process.env.TEST_OUT_DIR || fs.mkdtempSync(path.join(os.tmpdir(), "monthly-pdf-out-"));
fs.mkdirSync(OUT, { recursive: true });
const results = [];
const check = (name, pass, detail = "") => { results.push(pass); console.log(`[${pass ? "PASS" : "FAIL"}] ${name}${detail ? " - " + detail : ""}`); };
const STUB = () => {
  window.__shared = [];
  navigator.canShare = (d) => !!d?.files?.length;
  navigator.share = async (d) => { const out = []; for (const f of d.files) { const b = new Uint8Array(await f.arrayBuffer()); let s = ""; for (let i = 0; i < b.length; i++) s += String.fromCharCode(b[i]); out.push({ name: f.name, type: f.type, b64: btoa(s) }); } window.__shared.push(out); };
};
const DATES = ["2026-09-30", "2026-10-01", "2026-10-15", "2026-10-31", "2026-11-01", "2026-12-31", "2027-01-01"];

const seed = (page, withTemplate = true) => page.evaluate(async ([dates, withTemplate]) => {
  const { createSite } = await import("/js/sites.js"); const { dbPut } = await import("/js/db.js"); const { stampNew } = await import("/js/utils.js");
  const s = await createSite({ name: withTemplate ? "月別PDFの確認現場" : "様式なしの確認現場", startDate: "2026-09-01", endDate: "2027-03-31" });
  const mk = (date, extra = {}, created = "") => ({ ...stampNew({ siteId: s.id, date, dayStatus: "work", weather: "晴れ", siteSupervisorNames: [], companies: [{ companyId: `c${date}`, companyName: "アオバ塗装工業", occupation: "塗装", actualWorkerCount: "2", workContent: `${date}の作業` }], ...extra }), ...(created ? { createdAt: created } : {}) });
  const ids = {};
  for (const d of dates) { const r = mk(d); await dbPut("reports", r); ids[d] = r.id; }
  // 同じ日（10/15）にもう1件（後から作成）・削除済み（10/20）
  const dup = mk("2026-10-15", { remarks: "同じ日の2件目" }, "2099-01-01T00:00:00.000Z"); await dbPut("reports", dup); ids.dup = dup.id;
  await dbPut("reports", { ...mk("2026-10-20"), isDeleted: true, deletedAt: new Date().toISOString() });
  return { site: s.id, ids };
}, [DATES, withTemplate]);
const snap = (page) => page.evaluate(async () => JSON.stringify((await (await import("/js/db.js")).dbGetAll("reports")).map((r) => [r.id, r.updatedAt, r.lastOutputAt || null, (r.outputHistory || []).length, r.printCount || 0]).sort()));
const pdfInfo = (page, b64) => page.evaluate(async (b64) => {
  const pdfjs = await import("/js/vendor/pdfjs/pdf.min.mjs"); pdfjs.GlobalWorkerOptions.workerSrc = "/js/vendor/pdfjs/pdf.worker.min.mjs";
  const bin = atob(b64); const u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
  const doc = await pdfjs.getDocument({ data: u }).promise; const sizes = [];
  for (let p = 1; p <= doc.numPages; p++) { const vp = (await doc.getPage(p)).getViewport({ scale: 1 }); sizes.push([Math.round(vp.width), Math.round(vp.height)]); }
  return { n: doc.numPages, sizes };
}, b64);
const openSite = async (page, siteId) => {
  await page.goto(`${BASE}#/sites`); await page.waitForSelector("#view-site-list:not([hidden])");
  await page.goto(`${BASE}#/sites/${siteId}`); await page.waitForSelector("#monthlyPdfBtn", { state: "attached" });
  await page.evaluate(() => { document.getElementById("reportBulkPanel").open = true; });
};

(async () => {
  // ===== 純粋関数: 月の分け方 =====
  {
    const b = await chromium.launch(); const p = await b.newPage(); await p.goto(BASE);
    const r = await p.evaluate(async () => {
      const m = await import("/js/reportMonthly.js");
      const reps = [
        { id: "a", date: "2026-10-31", createdAt: "1" }, { id: "b", date: "2026-11-01", createdAt: "1" }, { id: "c", date: "2026-12-31" }, { id: "d", date: "2027-01-01" },
        { id: "e", date: "2026-10-01", createdAt: "2" }, { id: "f", date: "2026-10-01", createdAt: "1" }, { id: "g", date: "2026-10-05", isDeleted: true }, { id: "h", date: "" }, { id: "i", date: "2026-10" }
      ];
      return m.reportsByMonth(reps).map((x) => [x.month, x.label, x.reports.map((y) => y.id).join("")]);
    });
    check("1. 月の分け方: 新しい月が先・月末（10/31）と月初（11/1）、年末（12/31）と年始（1/1）は別の月・削除済み・日付の無い日報は入れない", JSON.stringify(r) === JSON.stringify([["2027-01", "2027年1月", "d"], ["2026-12", "2026年12月", "c"], ["2026-11", "2026年11月", "b"], ["2026-10", "2026年10月", "fea"]]), JSON.stringify(r));
    check("2. 月の中は日付の順、同じ日は作成した順（10/1 の2件は作成の早い順、10/31 は最後）", r[3][2] === "fea");
    await b.close();
  }

  for (const [bname, bt, vp] of [["Chromium", chromium, { width: 1180, height: 900 }], ["WebKit", webkit, { width: 820, height: 1180 }]]) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), `monthly-pdf-${bname}-`));
    const ctx = await bt.launchPersistentContext(dir, { viewport: vp, deviceScaleFactor: 2, acceptDownloads: true, hasTouch: bname === "WebKit" });
    await ctx.addInitScript(STUB);
    const page = await ctx.newPage(); const errors = []; page.on("pageerror", (e) => errors.push(e.message)); page.on("dialog", (d) => d.accept());
    await page.goto(BASE); await page.waitForSelector("#view-site-list:not([hidden])");
    await page.goto(`${BASE}#setup=${loadKey()}`); await page.waitForSelector("#view-site-list:not([hidden])");
    await waitForAsync(page, async () => (await (await import("/js/db.js")).dbGetAll("reportTemplates")).some((t) => t.bundledId), null, { timeout: 30000 });
    const s = await seed(page);
    const before = await snap(page);
    await openSite(page, s.site);
    await page.click("#monthlyPdfBtn"); await page.waitForFunction(() => document.getElementById("monthlyPdfDialog").open, null, { timeout: 30000 });
    const months = await page.$$eval("#monthlyPdfMonths label", (ls) => ls.map((l) => ({ v: l.querySelector("input").value, on: l.querySelector("input").checked, t: l.textContent.replace(/\s+/g, " ").trim() })));
    check(`3. ${bname}: 日報のある月だけが新しい順に並ぶ（2027年1月〜2026年9月の5か月）・最初は一番新しい月を選ぶ・件数（10月は削除済みを除く4件）`, months.map((m) => m.v).join() === "2027-01,2026-12,2026-11,2026-10,2026-09" && months[0].on && months.slice(1).every((m) => !m.on) && /2026年10月（日報 4件: 10\/01〜10\/31）/.test(months[3].t), JSON.stringify(months));
    // 10月と12月を選んで作成
    await page.uncheck('#monthlyPdfMonths input[value="2027-01"]'); await page.check('#monthlyPdfMonths input[value="2026-10"]'); await page.check('#monthlyPdfMonths input[value="2026-12"]');
    await page.click("#monthlyPdfMakeBtn");
    await page.waitForFunction(() => /作成しました|作成できませんでした/.test(document.getElementById("monthlyPdfStatus").textContent), null, { timeout: 180000 });
    const st = await page.textContent("#monthlyPdfStatus");
    check(`4. ${bname}: 2か月分を月ごとに別のPDFで作成（10月＝日報4件＝4ページ、12月＝1件＝1ページ）`, /工事日報_月別PDFの確認現場_2026年10月\.pdf（2026年10月・日報4件＝4ページ/.test(st) && /2026年12月\.pdf（2026年12月・日報1件＝1ページ/.test(st), st);
    await page.click("#monthlyPdfShareBtn"); await page.waitForFunction(() => window.__shared.length === 1);
    const files = await page.evaluate(() => window.__shared[0]);
    const infos = await Promise.all(files.map((f) => pdfInfo(page, f.b64)));
    check(`5. ${bname}: 共有に2つのPDF（ファイル名に現場名と年月）・A3横（1191×842）・ページ数はその月の日報の数だけ（ほかの月が混ざらない）`, files.length === 2 && files[0].name === "工事日報_月別PDFの確認現場_2026年10月.pdf" && files[1].name === "工事日報_月別PDFの確認現場_2026年12月.pdf" && infos[0].n === 4 && infos[1].n === 1 && infos.every((i) => i.sizes.every(([w, h]) => w === 1191 && h === 842)), JSON.stringify({ names: files.map((f) => f.name), infos }));
    for (const f of files) fs.writeFileSync(path.join(OUT, `${bname}_${f.name}`), Buffer.from(f.b64, "base64"));
    const [dl] = await Promise.all([page.waitForEvent("download"), page.click("#monthlyPdfSaveBtn")]);
    const zp = path.join(OUT, `${bname}_${dl.suggestedFilename()}`); await dl.saveAs(zp);
    const zipNames = await page.evaluate(async (b64) => { const { loadZip } = await import("/js/zipUtil.js"); const bin = atob(b64); const u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i); return [...loadZip(u.buffer).entries.keys()]; }, fs.readFileSync(zp).toString("base64"));
    check(`6. ${bname}: ［ZIPで保存］で2つのPDFをまとめたZIP（工事日報_現場名_2026年10月〜2026年12月.zip）`, dl.suggestedFilename() === "工事日報_月別PDFの確認現場_2026年10月〜2026年12月.zip" && zipNames.join() === files.map((f) => f.name).join(), `${dl.suggestedFilename()} ${zipNames.join()}`);
    // 1か月だけ（年始の1月）
    await page.click("#monthlyPdfCloseBtn");
    await page.click("#monthlyPdfBtn"); await page.waitForFunction(() => document.getElementById("monthlyPdfDialog").open);
    await page.waitForTimeout(300);
    const checkedNow = await page.$$eval("#monthlyPdfMonths input:checked", (xs) => xs.map((x) => x.value));
    await page.click("#monthlyPdfMakeBtn");
    await page.waitForFunction(() => /作成しました|作成できませんでした/.test(document.getElementById("monthlyPdfStatus").textContent), null, { timeout: 120000 });
    const one = await page.textContent("#monthlyPdfSaveBtn");
    const st7 = await page.textContent("#monthlyPdfStatus");
    const [dl1] = await Promise.all([page.waitForEvent("download"), page.click("#monthlyPdfSaveBtn")]);
    check(`7. ${bname}: 1か月（2027年1月・年始）だけなら［PDFを保存］で1つのPDF`, one === "PDFを保存" && dl1.suggestedFilename() === "工事日報_月別PDFの確認現場_2027年1月.pdf", `${dl1.suggestedFilename()} / 選択: ${checkedNow} / ${st7.slice(0, 80)}`);
    // 選ばずに作成
    await page.uncheck('#monthlyPdfMonths input[value="2027-01"]'); await page.click("#monthlyPdfMakeBtn"); await page.waitForTimeout(300);
    check(`8. ${bname}: 年月を選ばずに押すと「選んでください」（PDFは作らない）`, /選んでください/.test(await page.textContent("#monthlyPdfStatus")) && await page.isHidden("#monthlyPdfSaveBtn"));
    const lay = await page.evaluate(() => { const d = document.getElementById("monthlyPdfDialog").getBoundingClientRect(); const b = [...document.querySelectorAll("#monthlyPdfDialog button:not([hidden]), #monthlyPdfMonths label")].map((x) => x.getBoundingClientRect().height); return { inside: d.left >= 0 && d.right <= window.innerWidth + 0.5, minH: Math.min(...b), overflow: document.documentElement.scrollWidth - window.innerWidth }; });
    check(`9. ${bname}: ダイアログは画面の中・ボタンと月の行は44px以上`, lay.inside && lay.minH >= 44 && lay.overflow <= 0, JSON.stringify(lay));
    await page.click("#monthlyPdfCloseBtn");
    check(`10. ${bname}: 日報のデータ（更新日時・出力の記録・印刷の記録）は変わらない`, (await snap(page)) === before);
    // 日報の無い現場
    const empty = await page.evaluate(async () => (await (await import("/js/sites.js")).createSite({ name: "日報なしの確認現場", startDate: "2026-10-01" })).id);
    await openSite(page, empty); await page.click("#monthlyPdfBtn"); await page.waitForFunction(() => document.getElementById("monthlyPdfDialog").open);
    check(`11. ${bname}: 日報の無い現場は「日報がありません（PDFは作りません）」で、作成ボタンは押せない`, /日報がありません/.test(await page.textContent("#monthlyPdfMonths")) && await page.isDisabled("#monthlyPdfMakeBtn"));
    await page.click("#monthlyPdfCloseBtn");
    check(`12. ${bname}: ページのエラーが無い`, errors.length === 0, errors.slice(0, 2).join(" / "));
    await ctx.close(); fs.rmSync(dir, { recursive: true, force: true });
  }

  // ===== 会社指定様式が無い現場（テンプレートを登録しない端末）=====
  {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "monthly-pdf-notpl-"));
    const ctx = await chromium.launchPersistentContext(dir, { viewport: { width: 1180, height: 900 } });
    const page = await ctx.newPage(); page.on("dialog", (d) => d.accept());
    await page.goto(BASE); await page.waitForSelector("#view-site-list:not([hidden])");
    const s = await seed(page, false);
    await openSite(page, s.site); await page.click("#monthlyPdfBtn"); await page.waitForFunction(() => document.getElementById("monthlyPdfDialog").open);
    await page.click("#monthlyPdfMakeBtn");
    await page.waitForFunction(() => /作成しました|作成できませんでした/.test(document.getElementById("monthlyPdfStatus").textContent), null, { timeout: 60000 });
    const t = (await page.textContent("#monthlyPdfStatus")) + (await page.textContent("#monthlyPdfWarnings"));
    check("13. 会社指定様式が無い現場は、PDFを作らずに理由（会社指定様式が見つからない・［まとめて印刷］を使う）を出す", /作成できませんでした/.test(t) && /会社指定様式が見つからない/.test(t) && /まとめて紙に印刷/.test(t) && await page.isHidden("#monthlyPdfSaveBtn"), t.slice(0, 160));
    await ctx.close(); fs.rmSync(dir, { recursive: true, force: true });
  }

  console.log(`PDF: ${OUT}`);
  const failed = results.filter((x) => !x).length;
  console.log(`\n${results.length - failed}/${results.length} passed`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
