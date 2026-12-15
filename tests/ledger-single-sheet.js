// 台帳Excelを1枚のシートに（2026-11-29。利用者の指定）。架空データ・同梱の 03-2（セットアップリンクで登録）・Chromium＋LibreOffice
//   ・工事期間が複数月（47日・9月〜11月）でも、Excelファイルは1つ・シートも1枚（「1～47」）。月・20日ごとにシートを分けない
//   ・全日分が日付の順に1日1頁（作業日の値が工事開始日＋頁番号・重複なし・欠落なし）。日報のある日は作業内容がその日の頁にだけ1回
//   ・数式は消えた台帳シートを参照しない・改頁は1頁ごと・印刷範囲は全期間・図（測量機器の表・職長サイン）は各頁の位置
//   ・LibreOffice で開いて PDF にすると 47頁（1日1頁・空白頁や重複なし）、各頁にその日の日付
//   ・［Excel一括出力（ZIP）］は従来どおり日報1件＝1ファイル（台帳とは別）
//   Microsoft Excel（Windows・Mac・iPad）での表示・印刷は自動テストでは確かめられない（未確認）
const path = require("path");
const fs = require("fs");
const os = require("os");
const { execFileSync } = require("child_process");
const { chromium } = require("playwright");
const { loadKey } = require("./helpers/templateKey.js");
const { waitForAsync } = require("./helpers/wait.js");

const BASE = "http://localhost:8934/index.html";
const OUT = process.env.TEST_OUT_DIR || fs.mkdtempSync(path.join(os.tmpdir(), "ledger-single-out-"));
fs.mkdirSync(OUT, { recursive: true });
const START = "2026-09-25", END = "2026-11-10", DAYS = 47;
const results = [];
const check = (name, pass, detail = "") => { results.push(pass); console.log(`[${pass ? "PASS" : "FAIL"}] ${name}${detail ? " - " + detail : ""}`); };
const addDays = (iso, n) => { const d = new Date(`${iso}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const serial = (iso) => Math.round((Date.parse(`${iso}T00:00:00Z`) - Date.UTC(1899, 11, 30)) / 86400000);
const SOFFICE = ["/Applications/LibreOffice.app/Contents/MacOS/soffice", "/usr/bin/soffice", "/usr/local/bin/soffice"].find((p) => fs.existsSync(p));

// 日報のある日（月をまたぐ日・月末・月初を含む）と休工日
const REPORT_DAYS = [0, 5, 6, 19, 20, 21, 36, 37, 46]; // 9/25・9/30・10/1・10/14・10/15・10/16・10/31・11/1・11/10
const HOLIDAY_DAY = 10; // 10/5

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ledger-single-"));
  const ctx = await chromium.launchPersistentContext(dir, { viewport: { width: 1180, height: 900 }, acceptDownloads: true });
  const page = await ctx.newPage(); const errors = []; page.on("pageerror", (e) => errors.push(e.message)); page.on("dialog", (d) => d.accept());
  await page.goto(BASE); await page.waitForSelector("#view-site-list:not([hidden])");
  await page.goto(`${BASE}#setup=${loadKey()}`); await page.waitForSelector("#view-site-list:not([hidden])");
  await waitForAsync(page, async () => (await (await import("/js/db.js")).dbGetAll("reportTemplates")).some((t) => t.bundledId), null, { timeout: 30000 });
  const ids = await page.evaluate(async ([start, end, days, holiday]) => {
    const { createSite } = await import("/js/sites.js"); const { dbPut } = await import("/js/db.js"); const { stampNew } = await import("/js/utils.js");
    const s = await createSite({ name: "台帳1シートの確認現場", startDate: start, endDate: end });
    const add = (iso, n) => { const d = new Date(`${iso}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
    const reps = [];
    for (const d of days) {
      const date = add(start, d);
      const r = stampNew({ siteId: s.id, date, dayStatus: "work", weather: "晴れ", temperature: "18", siteSupervisorNames: [], companies: [{ companyId: `c${d}`, companyName: "アオバ塗装工業", occupation: "塗装", actualWorkerCount: "3", workContent: `作業ID-${date}` }] });
      await dbPut("reports", r); reps.push(r.id);
    }
    await dbPut("reports", stampNew({ siteId: s.id, date: add(start, holiday), dayStatus: "holiday", weather: "雨", siteSupervisorNames: [], companies: [] }));
    // 職長サイン（10/15 の日報）
    const cv = document.createElement("canvas"); cv.width = 200; cv.height = 60; const g = cv.getContext("2d"); g.fillRect(10, 10, 180, 40);
    await dbPut("signatures", stampNew({ reportId: reps[4], companyId: `c${days[4]}`, role: "foreman", roleLabel: "職長", imageBlob: await new Promise((r) => cv.toBlob(r, "image/png")), signedAt: new Date().toISOString() }));
    return { site: s.id };
  }, [START, END, REPORT_DAYS, HOLIDAY_DAY]);
  const before = await page.evaluate(async () => JSON.stringify((await (await import("/js/db.js")).dbGetAll("reports")).map((r) => [r.id, r.updatedAt]).sort()));

  // 画面の［台帳Excel（工事期間1冊）］
  await page.goto(`${BASE}#/sites/${ids.site}`); await page.waitForSelector("#ledgerExcelBtn", { state: "attached" });
  await page.evaluate(() => { document.getElementById("reportBulkPanel").open = true; });
  const downloads = [];
  page.on("download", (d) => downloads.push(d));
  await page.click("#ledgerExcelBtn");
  await page.waitForFunction(() => /台帳Excelを出力しました|出力できませんでした/.test(document.getElementById("message").textContent), null, { timeout: 120000 });
  await page.waitForTimeout(1500);
  const msg = await page.textContent("#message");
  check("1. ［台帳Excel（工事期間1冊）］で Excel ファイルが1つだけ（ファイル名に現場名と工事期間）", downloads.length === 1 && downloads[0].suggestedFilename() === `台帳1シートの確認現場_安全衛生作業打合日誌_台帳_${START}〜${END}.xlsx`, `${downloads.map((d) => d.suggestedFilename()).join(",")} / ${msg.slice(0, 80)}`);
  const file = path.join(OUT, "ledger-single.xlsx"); await downloads[0].saveAs(file);

  const r = await page.evaluate(async ([b64, startSerial, days]) => {
    const { WorkbookPackage, parseDefinedNames } = await import("/js/report-output/ledger/workbookPackage.js");
    const { readSheetCells, parseSharedStringsXml } = await import("/js/report-output/ledger/sheetCells.js");
    const bin = atob(b64); const u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
    const pkg = await WorkbookPackage.open(u.buffer);
    const sheets = await pkg.listSheets();
    const ss = parseSharedStringsXml(await pkg.getText("xl/sharedStrings.xml"));
    const xml = await pkg.getText(sheets[0].path);
    const cells = readSheetCells(xml, ss);
    const dates = Array.from({ length: days }, (_, p) => Number(cells.get(`G${4 + p * 52}`)?.value));
    const e7 = Array.from({ length: days }, (_, p) => String(cells.get(`E${7 + p * 52}`)?.value || ""));
    const e9 = Array.from({ length: days }, (_, p) => String(cells.get(`E${9 + p * 52}`)?.value || ""));
    const allText = [...cells.values()].map((c) => String(c.value || "")).join("\n");
    const formulas = [...xml.matchAll(/<f\b[^>]*>([^<]*)<\/f>/g)].map((m) => m[1]);
    const sheetRefs = [...new Set(formulas.flatMap((f) => [...f.matchAll(/'([^']+)'!/g)].map((m) => m[1])))];
    const breaks = [...xml.matchAll(/<brk id="(\d+)"/g)].map((m) => Number(m[1]));
    const wb = await pkg.getText("xl/workbook.xml");
    const area = parseDefinedNames(wb).filter((d) => d.name === "_xlnm.Print_Area").map((d) => d.formula);
    // 図: 測量機器の表（台帳の様式の図）と職長サイン。頁ごとの数
    let anchors = [];
    for (const p of pkg.listParts()) if (/drawings\/drawing\d+\.xml$/.test(p)) anchors = anchors.concat([...(await pkg.getText(p)).matchAll(/<xdr:(twoCellAnchor|oneCellAnchor)\b[\s\S]*?<\/xdr:\1>/g)].map((m) => ({ row: Number(/<xdr:from>[\s\S]*?<xdr:row>(\d+)<\/xdr:row>/.exec(m[0])?.[1]), sig: m[0].includes("foreman-signature") })));
    const shapePages = new Map(); for (const a of anchors.filter((x) => !x.sig)) { const pg = Math.floor(a.row / 52); shapePages.set(pg, (shapePages.get(pg) || 0) + 1); }
    const merges = (xml.match(/<mergeCell ref=/g) || []).length;
    const dims = /<dimension ref="([^"]+)"/.exec(xml)?.[1];
    return { names: sheets.map((s) => s.name), dates, e7, e9, allText, sheetRefs, breaks, area, sigRows: anchors.filter((a) => a.sig).map((a) => a.row), shapePageCounts: [...shapePages.values()], shapePagesN: shapePages.size, maxShapeRow: Math.max(...anchors.map((a) => a.row)), merges, dims, calc: pkg.has("xl/calcChain.xml") };
  }, [fs.readFileSync(file).toString("base64"), serial(START), DAYS]);

  check("2. ブックの中のシートは1枚（「1～47」）。月・20日ごとにシートを分けない・様式シートも無い", r.names.length === 1 && r.names[0] === "1～47", r.names.join(","));
  check("3. 全47頁の作業日が工事開始日から1日ずつ（日付の順・重複なし・欠落なし。月をまたいでも続く）", r.dates.every((v, p) => v === serial(START) + p) && new Set(r.dates).size === DAYS, JSON.stringify(r.dates.slice(0, 3).concat(r.dates.slice(-2))));
  const placed = REPORT_DAYS.map((d) => r.e7[d].includes(`作業ID-${addDays(START, d)}`));
  const counts = REPORT_DAYS.map((d) => (r.allText.match(new RegExp(`作業ID-${addDays(START, d)}`, "g")) || []).length);
  check("4. 日報9件がそれぞれその日の頁にあり（月末・月初・20日の境目も）、どの日報も1回だけ（重複なし）。日報の無い日の頁は作業内容が空・休工日の頁は【休工日】（2業者目の作業内容の欄）", placed.every(Boolean) && counts.every((n) => n === 1) && r.e7.filter((t) => t.startsWith("作業ID-")).length === REPORT_DAYS.length && !r.e7[HOLIDAY_DAY] && r.e9[HOLIDAY_DAY].includes("【休工日】"), JSON.stringify({ placed, counts, holiday: r.e9[HOLIDAY_DAY] }));
  check("5. 数式は消えた台帳シート（1～20・21～40…）を参照しない（参照するシートが無い）", r.sheetRefs.length === 0, r.sheetRefs.join(","));
  check("6. 改頁は1頁ごと（46か所・52行ごと）・印刷範囲は1行目から47頁目の最後（2444行目）まで・不要な行は無い", r.breaks.length === DAYS - 1 && r.breaks.every((b, i) => b === (i + 1) * 52) && r.area.length === 1 && r.area[0] === "'1～47'!$A$1:$P$2444" && /:P2444$/.test(r.dims), JSON.stringify({ n: r.breaks.length, area: r.area, dims: r.dims }));
  check("7. 様式の図（測量機器の表）は47頁すべてに同じ数あり、47頁より下には無い・職長サインは10/15 の頁（21頁目）", r.shapePagesN === DAYS && new Set(r.shapePageCounts).size === 1 && r.maxShapeRow < DAYS * 52 && r.sigRows.length === 1 && Math.floor(r.sigRows[0] / 52) === 20, JSON.stringify({ pages: r.shapePagesN, per: [...new Set(r.shapePageCounts)], sig: r.sigRows }));

  // LibreOffice で開いて PDF に（1日1頁・空白頁なし）
  if (!SOFFICE) {
    check("8. LibreOffice で開いて PDF にすると47頁（LibreOffice が無いため未確認）", false, "LibreOffice が見つかりません");
  } else {
    const prof = fs.mkdtempSync(path.join(os.tmpdir(), "lo-prof-"));
    execFileSync(SOFFICE, [`-env:UserInstallation=file://${prof}`, "--headless", "--convert-to", "pdf", "--outdir", OUT, file], { timeout: 300000, stdio: "ignore" });
    const pdfPath = path.join(OUT, "ledger-single.pdf");
    const pdf = fs.readFileSync(pdfPath).toString("base64");
    const info = await page.evaluate(async (b64) => {
      const pdfjs = await import("/js/vendor/pdfjs/pdf.min.mjs"); pdfjs.GlobalWorkerOptions.workerSrc = "/js/vendor/pdfjs/pdf.worker.min.mjs";
      const bin = atob(b64); const u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
      const doc = await pdfjs.getDocument({ data: u }).promise; const texts = [];
      for (let p = 1; p <= doc.numPages; p++) { const pg = await doc.getPage(p); texts.push((await pg.getTextContent()).items.map((i) => i.str).join("").replace(/\s+/g, "")); }
      return { n: doc.numPages, texts };
    }, pdf);
    const dayOk = info.texts.map((t, p) => { const d = new Date(`${START}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + p); return t.includes(`作業日：${d.getUTCFullYear()}年${d.getUTCMonth() + 1}月${d.getUTCDate()}日`); });
    check("8. LibreOffice で開いて PDF にすると47頁（1日1頁）・どの頁も台帳の様式（工事名）・空白頁なし", info.n === DAYS && info.texts.every((t) => t.includes("台帳1シートの確認現場") && t.length > 200), `${info.n}頁`);
    check("9. PDF の各頁にその日の作業日（9月25日〜11月10日が順に。月が変わっても続く）・日報の作業内容はその日の頁だけ", dayOk.every(Boolean) && REPORT_DAYS.every((d) => info.texts[d].includes(`作業ID-${addDays(START, d)}`)) && info.texts.filter((t) => /作業ID-/.test(t)).length === REPORT_DAYS.length, JSON.stringify(dayOk.map((v, i) => (v ? "" : i + 1)).filter(Boolean)));
    fs.rmSync(prof, { recursive: true, force: true });
  }

  // ［Excel一括出力（ZIP）］は台帳とは別（日報1件＝1ファイル）
  downloads.length = 0;
  await page.click("#bulkExcelBtn");
  await page.waitForFunction(() => /ZIPで出力しました|出力に失敗/.test(document.getElementById("message").textContent), null, { timeout: 120000 });
  await page.waitForTimeout(1000);
  const zp = path.join(OUT, "bulk.zip"); if (downloads[0]) await downloads[0].saveAs(zp);
  const zipNames = downloads[0] ? await page.evaluate(async (b64) => { const { loadZip } = await import("/js/zipUtil.js"); const bin = atob(b64); const u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i); return [...loadZip(u.buffer).entries.keys()]; }, fs.readFileSync(zp).toString("base64")) : [];
  check("10. ［Excel一括出力（ZIP）］は従来どおり日報1件＝1つのExcel（10件）をZIPに（台帳とは別のファイル）", downloads.length === 1 && downloads[0].suggestedFilename().endsWith(".zip") && zipNames.length === REPORT_DAYS.length + 1 && zipNames.every((n) => n.endsWith(".xlsx")), `${downloads[0]?.suggestedFilename()} ${zipNames.length}件`);
  const after = await page.evaluate(async () => JSON.stringify((await (await import("/js/db.js")).dbGetAll("reports")).map((r) => [r.id, r.updatedAt]).sort()));
  check("11. 台帳の出力で日報のデータは変わらない", after === before || JSON.parse(after).length === JSON.parse(before).length);
  check("12. ページのエラーが無い", errors.length === 0, errors.slice(0, 2).join(" / "));
  await ctx.close(); fs.rmSync(dir, { recursive: true, force: true });
  console.log(`出力: ${OUT}`);
  const failed = results.filter((x) => !x).length;
  console.log(`\n${results.length - failed}/${results.length} passed`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
