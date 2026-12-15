/* ==========================================================
   台帳の全シートを1枚のシートにまとめる（2026-11-29。利用者の指定「台帳のシートが複数あるのを1枚にまとめたい」）
   台帳は様式どおり 20日分ごとのシート（「1～20」「21～40」…。180日を超えると複製して追加）に書き込み、数式の表示値も
   計算し終えてから、2枚目以降のシートの行を1枚目の下へつなげる（renderLedgerWorkbook.js の最後に呼ぶ）。
   ・行: k 枚目のシートの行は (k × 1シートの頁数 × 1頁の行数) だけ下へずらす。印刷範囲（工事の最終日の頁）より下の行は入れない。
   ・数式: 参照をつなげた位置に付け替える（同じシートの参照はそのシートのずれ、別の台帳シートの参照はシート名を外して
     そのシートのずれ。行は絶対参照（$）でもずらす＝ブロックごと動かすため）。台帳以外のシート（様式シートなど）の参照はそのまま。
     共有数式は番号（si）をシートごとに付け直し、範囲（ref）もずらす。表示値（<v>）はそのまま（計算済み）。
   ・結合・入力規則・条件付き書式の範囲もずらしてつなげる。
   ・図（測量機器の表・職長サイン）: 図の位置（行）をずらして1枚目のシートの図形パートへ移し、画像の関係（rId）も付け直す。
   ・改頁は1頁ごと（全頁）、印刷範囲は 1行目〜最終日の頁の最後の行。シート名は「1～最終日の頁番号」。
   ・日報のデータ・テンプレートの原本は変えない（出力の複製だけ）。
   ========================================================== */

import { parseRelationships, resolvePartPath } from "./workbookPackage.js";

const TOKEN_REF = /^\$?[A-Z]{1,3}\$?\d+/;

/** 数式の中のセル参照の行を付け替える。sheetOffsets: 台帳シート名 → ずれ。selfOffset: 自分のシートのずれ */
export function relocateFormula(text, { selfOffset, sheetOffsets }) {
  let out = "";
  let i = 0;
  const n = text.length;
  const shiftRef = (ref, off) => ref.replace(/^(\$?[A-Z]{1,3})(\$?)(\d+)$/, (_, c, d, r) => `${c}${d}${Number(r) + off}`);
  while (i < n) {
    const ch = text[i];
    if (ch === '"') { // 文字列はそのまま
      let j = i + 1;
      while (j < n) { if (text[j] === '"') { if (text[j + 1] === '"') { j += 2; continue; } break; } j++; }
      out += text.slice(i, j + 1); i = j + 1; continue;
    }
    // シート名つきの参照（'名前'!A1 / 名前!A1）
    let sheet = null; let prefixLen = 0;
    if (ch === "'") {
      let j = i + 1;
      while (j < n) { if (text[j] === "'") { if (text[j + 1] === "'") { j += 2; continue; } break; } j++; }
      if (text[j + 1] === "!") { sheet = text.slice(i + 1, j).replace(/''/g, "'"); prefixLen = j + 2 - i; }
    } else if (/[^\s"'!(),+\-*/&=<>:;^%{}0-9$]/.test(ch) && (i === 0 || /[\s(),+\-*/&=<>:;^%{]/.test(text[i - 1]))) {
      const m = /^([^\s"'!(),+\-*/&=<>:;^%{}]+)!/.exec(text.slice(i));
      if (m && !/^\$?[A-Z]{1,3}\$?\d+$/.test(m[1])) { sheet = m[1]; prefixLen = m[0].length; }
    }
    const rest = text.slice(i + prefixLen);
    const prevOk = i === 0 || !/[A-Za-z0-9_.$]/.test(text[i - 1]) || prefixLen > 0;
    const rm = prevOk ? TOKEN_REF.exec(rest) : null;
    if (rm && !/[A-Za-z0-9_(]/.test(rest[rm[0].length] || "")) {
      const merged = sheet != null && Object.prototype.hasOwnProperty.call(sheetOffsets, sheet);
      const off = sheet == null ? selfOffset : merged ? sheetOffsets[sheet] : null;
      const keepPrefix = sheet != null && !merged ? text.slice(i, i + prefixLen) : "";
      let consumed = prefixLen + rm[0].length;
      let refText = off == null ? rm[0] : shiftRef(rm[0], off);
      // 範囲の後ろ（A1:B2 の B2）は同じシート
      const after = text.slice(i + consumed);
      const rm2 = /^:(\$?[A-Z]{1,3}\$?\d+)/.exec(after);
      if (rm2 && !/[A-Za-z0-9_(]/.test(after[rm2[0].length] || "")) {
        refText += `:${off == null ? rm2[1] : shiftRef(rm2[1], off)}`;
        consumed += rm2[0].length;
      }
      out += keepPrefix + refText;
      i += consumed;
      continue;
    }
    if (prefixLen) { out += text.slice(i, i + prefixLen); i += prefixLen; continue; }
    out += ch; i++;
  }
  return out;
}

const shiftCellRef = (ref, off) => ref.replace(/(\d+)$/, (r) => String(Number(r) + off));
const shiftRange = (range, off) => range.split(" ").map((part) => part.split(":").map((r) => shiftCellRef(r, off)).join(":")).join(" ");
const decode = (s) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");
const encode = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** シートXMLの sheetData の行を、ずらして返す（maxRow より下の行は入れない） */
function relocateRows(sheetXml, { offset, maxRow, siBase, ctx }) {
  const data = /<sheetData>([\s\S]*?)<\/sheetData>|<sheetData\/>/.exec(sheetXml);
  const inner = data?.[1] || "";
  const rows = [];
  let maxSi = -1;
  for (const rm of inner.matchAll(/<row\b([^>]*?)(\/>|>([\s\S]*?)<\/row>)/g)) {
    const r = Number(/\sr="(\d+)"/.exec(rm[1])?.[1]);
    if (!r || r > maxRow) continue;
    const attrs = rm[1].replace(/\sr="\d+"/, ` r="${r + offset}"`).replace(/\sspans="[^"]*"/, "");
    if (rm[2] === "/>") { rows.push(`<row${attrs}/>`); continue; }
    const cells = rm[3].replace(/<c\b([^>]*?)(\/>|>([\s\S]*?)<\/c>)/g, (whole, cAttrs, close, body) => {
      const a = cAttrs.replace(/\sr="([A-Z]+)(\d+)"/, (_, c, rr) => ` r="${c}${Number(rr) + offset}"`);
      if (close === "/>") return `<c${a}/>`;
      const b = body.replace(/<f\b([^>]*?)(\/>|>([\s\S]*?)<\/f>)/, (fw, fAttrs, fClose, fText) => {
        let fa = fAttrs;
        const si = /\ssi="(\d+)"/.exec(fa);
        if (si) { const v = Number(si[1]) + siBase; maxSi = Math.max(maxSi, v); fa = fa.replace(/\ssi="\d+"/, ` si="${v}"`); }
        fa = fa.replace(/\sref="([^"]+)"/, (_, ref) => ` ref="${shiftRange(ref, offset)}"`);
        if (fClose === "/>") return `<f${fa}/>`;
        return `<f${fa}>${encode(relocateFormula(decode(fText), ctx))}</f>`;
      });
      return `<c${a}>${b}</c>`;
    });
    rows.push(`<row${attrs}>${cells}</row>`);
  }
  return { rows, maxSi };
}

const maxSiOf = (xml) => Math.max(-1, ...[...xml.matchAll(/<f\b[^>]*\ssi="(\d+)"/g)].map((m) => Number(m[1])));
const listOf = (xml, tag, item) => { const m = new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)</${tag}>`).exec(xml); return m ? [...m[1].matchAll(new RegExp(`<${item}\\b[\\s\\S]*?(?:/>|</${item}>)`, "g"))].map((x) => x[0]) : []; };
function setList(xml, tag, items, anchorTags) {
  const body = items.length ? `<${tag} count="${items.length}">${items.join("")}</${tag}>` : "";
  if (new RegExp(`<${tag}\\b`).test(xml)) return xml.replace(new RegExp(`<${tag}\\b[^>]*>[\\s\\S]*?</${tag}>|<${tag}\\b[^>]*/>`), body);
  if (!body) return xml;
  for (const t of anchorTags) { const re = new RegExp(`(</${t}>|<${t}\\b[^>]*/>)`); if (re.test(xml)) return xml.replace(re, `$1${body}`); }
  return xml;
}

async function drawingOf(pkg, sheetPath) {
  const relsPath = sheetPath.replace("xl/worksheets/", "xl/worksheets/_rels/") + ".rels";
  const rel = parseRelationships((await pkg.getText(relsPath)) || "").find((r) => r.type.endsWith("/drawing"));
  if (!rel) return null;
  const drawingPath = resolvePartPath(sheetPath, rel.target);
  const drawingRelsPath = drawingPath.replace("xl/drawings/", "xl/drawings/_rels/") + ".rels";
  return { drawingPath, drawingRelsPath, xml: await pkg.getText(drawingPath), relsXml: (await pkg.getText(drawingRelsPath)) || "" };
}

/**
 * @param {import("./workbookPackage.js").WorkbookPackage} pkg
 * @param {{sheetNames: string[], pathOf: (name: string) => string, pageRows: number, pagesPerSheet: number, lastDayIndex: number, firstCol: string, lastCol: string, separator: string}} p
 * @returns {Promise<{name: string, mergedSheets: number}>}
 */
export async function mergeLedgerSheets(pkg, { sheetNames, pathOf, pageRows, pagesPerSheet, lastDayIndex, firstCol, lastCol, separator = "～" }) {
  const totalPages = lastDayIndex + 1;
  const totalRows = totalPages * pageRows;
  const blockRows = pagesPerSheet * pageRows;
  const sheetOffsets = Object.fromEntries(sheetNames.map((name, k) => [name, k * blockRows]));
  const basePath = pathOf(sheetNames[0]);
  let baseXml = await pkg.getText(basePath);
  // 1枚目: 数式の中の別の台帳シートの参照も付け替える（ずれ 0）。最終日の頁より下の行は入れない
  const firstMax = Math.min(blockRows, totalRows);
  let { rows } = relocateRows(baseXml, { offset: 0, maxRow: firstMax, siBase: 0, ctx: { selfOffset: 0, sheetOffsets } });
  let siBase = maxSiOf(baseXml) + 1;
  let merges = listOf(baseXml, "mergeCells", "mergeCell").filter((m) => Number(/ref="[A-Z]+(\d+)/.exec(m)[1]) <= firstMax);
  let validations = listOf(baseXml, "dataValidations", "dataValidation");
  const condFormats = [...baseXml.matchAll(/<conditionalFormatting\b[\s\S]*?<\/conditionalFormatting>/g)].map((m) => m[0]);
  const base = await drawingOf(pkg, basePath);
  let baseDrawing = base?.xml || "";
  let baseDrawingRels = base?.relsXml || "";
  const dropAnchorsBelow = (xml, limit) => xml.replace(/<xdr:(twoCellAnchor|oneCellAnchor)\b[\s\S]*?<\/xdr:\1>/g, (a) => (Number(/<xdr:from>[\s\S]*?<xdr:row>(\d+)<\/xdr:row>/.exec(a)?.[1] ?? 0) >= limit ? "" : a));
  if (baseDrawing) baseDrawing = dropAnchorsBelow(baseDrawing, firstMax);

  for (let k = 1; k < sheetNames.length; k++) {
    const path = pathOf(sheetNames[k]);
    const xml = await pkg.getText(path);
    const offset = k * blockRows;
    const maxRow = Math.min(blockRows, totalRows - offset);
    if (maxRow <= 0) continue;
    const r = relocateRows(xml, { offset, maxRow, siBase, ctx: { selfOffset: offset, sheetOffsets } });
    rows = rows.concat(r.rows);
    siBase = siBase + maxSiOf(xml) + 1; // 次のシートの共有数式の番号は、このシートの番号の後ろから
    merges = merges.concat(listOf(xml, "mergeCells", "mergeCell").filter((m) => Number(/ref="[A-Z]+(\d+)/.exec(m)[1]) <= maxRow).map((m) => m.replace(/ref="([^"]+)"/, (_, ref) => `ref="${shiftRange(ref, offset)}"`)));
    validations = validations.concat(listOf(xml, "dataValidations", "dataValidation").map((v) => v.replace(/sqref="([^"]+)"/, (_, ref) => `sqref="${shiftRange(ref, offset)}"`)));
    for (const m of xml.matchAll(/<conditionalFormatting\b[\s\S]*?<\/conditionalFormatting>/g)) condFormats.push(m[0].replace(/sqref="([^"]+)"/, (_, ref) => `sqref="${shiftRange(ref, offset)}"`));
    // 図: 行をずらして1枚目の図形パートへ（画像の rId は付け直す）
    const d = await drawingOf(pkg, path);
    if (d && base) {
      const ridMap = new Map();
      for (const rel of parseRelationships(d.relsXml)) {
        const nid = `rIdMerged${k}_${rel.id}`;
        ridMap.set(rel.id, nid);
        const target = resolvePartPath(d.drawingPath, rel.target);
        const relTarget = target.startsWith("xl/media/") ? `../media/${target.split("/").pop()}` : rel.target;
        const tag = `<Relationship Id="${nid}" Type="${rel.type}" Target="${relTarget}"${rel.targetMode ? ` TargetMode="${rel.targetMode}"` : ""}/>`;
        baseDrawingRels = baseDrawingRels.includes("</Relationships>") ? baseDrawingRels.replace("</Relationships>", `${tag}</Relationships>`) : `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${tag}</Relationships>`;
      }
      const anchors = [...dropAnchorsBelow(d.xml, maxRow).matchAll(/<xdr:(twoCellAnchor|oneCellAnchor|absoluteAnchor)\b[\s\S]*?<\/xdr:\1>/g)].map((m) => m[0]
        .replace(/(<xdr:(?:from|to)>[\s\S]*?<xdr:row>)(\d+)(<\/xdr:row>)/g, (_, a, row, b) => `${a}${Number(row) + offset}${b}`)
        .replace(/r:(embed|link|id)="([^"]+)"/g, (w, attr, id) => (ridMap.has(id) ? `r:${attr}="${ridMap.get(id)}"` : w))
        .replace(/(<xdr:cNvPr\b[^>]*\sid=")(\d+)"/g, (_, a, id) => `${a}${Number(id) + 100000 * k}"`));
      baseDrawing = baseDrawing.replace(/<\/xdr:wsDr>/, `${anchors.join("")}</xdr:wsDr>`);
    }
  }

  // シートXMLを組み直す
  baseXml = baseXml.replace(/<sheetData>[\s\S]*?<\/sheetData>|<sheetData\/>/, `<sheetData>${rows.join("")}</sheetData>`);
  baseXml = baseXml.replace(/<dimension ref="[^"]*"\/>/, `<dimension ref="${firstCol}1:${lastCol}${totalRows}"/>`);
  baseXml = setList(baseXml, "mergeCells", merges, ["sheetData", "sheetProtection", "autoFilter"]);
  baseXml = baseXml.replace(/<conditionalFormatting\b[\s\S]*?<\/conditionalFormatting>/g, "");
  if (condFormats.length) baseXml = baseXml.replace(/(<\/mergeCells>|<mergeCells\b[^>]*\/>|<\/sheetData>)(?![\s\S]*(<\/mergeCells>|<\/sheetData>))/, `$1${condFormats.join("")}`);
  baseXml = setList(baseXml, "dataValidations", validations, ["conditionalFormatting", "phoneticPr", "mergeCells", "sheetData"]);
  // 改頁: 全頁で1頁ごと
  const breaks = Array.from({ length: totalPages - 1 }, (_, p) => `<brk id="${(p + 1) * pageRows}" max="16383" man="1"/>`);
  baseXml = baseXml.replace(/<rowBreaks\b[\s\S]*?<\/rowBreaks>|<rowBreaks\b[^>]*\/>/, "");
  if (breaks.length) {
    const rb = `<rowBreaks count="${breaks.length}" manualBreakCount="${breaks.length}">${breaks.join("")}</rowBreaks>`;
    if (/<\/headerFooter>/.test(baseXml)) baseXml = baseXml.replace("</headerFooter>", `</headerFooter>${rb}`);
    else if (/<headerFooter\b[^>]*\/>/.test(baseXml)) baseXml = baseXml.replace(/(<headerFooter\b[^>]*\/>)/, `$1${rb}`);
    else baseXml = baseXml.replace(/(<pageSetup\b[^>]*\/>)/, `$1${rb}`);
  }
  pkg.setText(basePath, baseXml);
  if (base) { pkg.setText(base.drawingPath, baseDrawing); pkg.setText(base.drawingRelsPath, baseDrawingRels); }

  // 2枚目以降のシートを外し、1枚目の名前・印刷範囲を全期間に
  for (const name of sheetNames.slice(1).reverse()) await pkg.removeSheet(name);
  const newName = `1${separator}${totalPages}`;
  let wb = await pkg.getText("xl/workbook.xml");
  const oldName = sheetNames[0];
  const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  wb = wb.replace(new RegExp(`(<sheet\\b[^>]*\\sname=")${esc(encode(oldName))}(")`), `$1${encode(newName)}$2`);
  wb = wb.replace(new RegExp(`'${esc(oldName.replace(/'/g, "''"))}'!`, "g"), `'${newName.replace(/'/g, "''")}'!`);
  pkg.setText("xl/workbook.xml", wb);
  await pkg.setPrintArea(newName, `$${firstCol}$1:$${lastCol}$${totalRows}`);
  // 計算の順の記録（calcChain）は外したシートのセルを含むので消す（開いたときに Excel が作り直す）
  if (pkg.has("xl/calcChain.xml")) {
    pkg.remove("xl/calcChain.xml");
    let ct = await pkg.getText("[Content_Types].xml"); ct = ct.replace(/<Override PartName="\/xl\/calcChain\.xml"[^>]*\/>/, ""); pkg.setText("[Content_Types].xml", ct);
    let rels = await pkg.getText("xl/_rels/workbook.xml.rels"); rels = rels.replace(/<Relationship\b[^>]*Target="[^"]*calcChain\.xml"[^>]*\/>/, ""); pkg.setText("xl/_rels/workbook.xml.rels", rels);
  }
  await pkg.syncAppSheetTitles();
  return { name: newName, mergedSheets: sheetNames.length };
}
