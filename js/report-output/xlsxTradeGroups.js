/* ==========================================================
   03-2 の稼動人数表の縦書きの分類（仮設工事 M7:M10・内装工事 M35:M39）の枠を、出力の複製で1行ずつの枠にそろえる
   （2026-11-29。利用者の指定「稼働人数の縦枠を消して他の枠と揃えたい」。DB・DOM に触れない純粋関数）
   ・分類の縦の結合（M7:M10 など）を外し、その行を1行ずつ M:N の結合にする（ほかの工種の行と同じ形）。
   ・セルの書式（罫線・配置・文字）は、すぐ下の普通の行（refRow。03-2 は 11行目・34行目）の M・N の書式を写す
     （書式番号を付け替えるだけ。styles.xml・値・数式は変えない。数式のセル（台帳の2頁目以降）も数式はそのまま）。
   ・offsets: 頁ごとの行のずれ（台帳は 0, 52, 104…）。1日分は [0]。
   原本のテンプレートは変えない（出力の複製のシートXMLだけを書き換える）。
   ========================================================== */

const cellRe = (ref) => new RegExp(`<c r="${ref}"(?=[\\s/>])([^>]*?)(/>|>)`);
const colIndex = (col) => [...col].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0);

/** セルの書式番号（s）。セルが無ければ null */
export function cellStyleOf(sheetXml, ref) {
  const m = cellRe(ref).exec(sheetXml);
  if (!m) return null;
  const s = /\ss="(\d+)"/.exec(m[1]);
  return s ? s[1] : "0";
}

/** セルの書式番号だけを付け替える（値・数式はそのまま）。セルが無ければ、行の中の列の順の位置に空のセルを足す */
export function setCellStyle(sheetXml, ref, style) {
  const m = cellRe(ref).exec(sheetXml);
  if (m) {
    const attrs = /\ss="\d+"/.test(m[1]) ? m[1].replace(/\ss="\d+"/, ` s="${style}"`) : `${m[1]} s="${style}"`;
    return sheetXml.slice(0, m.index) + `<c r="${ref}"${attrs}${m[2]}` + sheetXml.slice(m.index + m[0].length);
  }
  const [, col, row] = /^([A-Z]+)(\d+)$/.exec(ref);
  const rowRe = new RegExp(`<row r="${row}"([^>]*?)(/>|>([\\s\\S]*?)</row>)`);
  const rm = rowRe.exec(sheetXml);
  if (!rm) return sheetXml; // 行が無い（印刷範囲の外など）なら何もしない
  const newCell = `<c r="${ref}" s="${style}"/>`;
  if (rm[2] === "/>") return sheetXml.slice(0, rm.index) + `<row r="${row}"${rm[1]}>${newCell}</row>` + sheetXml.slice(rm.index + rm[0].length);
  const inner = rm[3];
  const tagRe = /<c r="([A-Z]+)\d+"[^>]*?(?:\/>|>[\s\S]*?<\/c>)/g;
  let at = inner.length; let t;
  while ((t = tagRe.exec(inner))) { if (colIndex(t[1]) > colIndex(col)) { at = t.index; break; } }
  const newInner = inner.slice(0, at) + newCell + inner.slice(at);
  return sheetXml.slice(0, rm.index) + `<row r="${row}"${rm[1]}>${newInner}</row>` + sheetXml.slice(rm.index + rm[0].length);
}

/**
 * 分類の縦の枠を外して1行ずつの枠にする
 * @param {string} sheetXml
 * @param {{groups: {categoryRow:number, rows:number[], refRow:number}[], mainCol?: string, subCol?: string, offsets?: number[]}} p
 * @returns {{sheetXml: string, flattened: string[]}} flattened は外した結合（例: "M7:M10"）
 */
export function flattenTradeGroups(sheetXml, { groups, mainCol = "M", subCol = "N", offsets = [0] }) {
  let xml = sheetXml;
  const flattened = [];
  const added = [];
  for (const o of offsets) {
    for (const g of groups || []) {
      const first = g.rows[0] + o, last = g.rows[g.rows.length - 1] + o;
      const ref = `${mainCol}${first}:${mainCol}${last}`;
      const mergeTag = new RegExp(`<mergeCell ref="${ref}"\\s*/>`);
      if (!mergeTag.test(xml)) continue; // 様式に分類の縦の結合が無い頁（印刷範囲の外など）はそのまま
      const mStyle = cellStyleOf(xml, `${mainCol}${g.refRow + o}`);
      const nStyle = cellStyleOf(xml, `${subCol}${g.refRow + o}`);
      if (mStyle == null || nStyle == null) continue;
      xml = xml.replace(mergeTag, "");
      flattened.push(ref);
      for (const r of g.rows) {
        xml = setCellStyle(xml, `${mainCol}${r + o}`, mStyle);
        xml = setCellStyle(xml, `${subCol}${r + o}`, nStyle);
        added.push(`<mergeCell ref="${mainCol}${r + o}:${subCol}${r + o}"/>`);
      }
    }
  }
  if (!flattened.length) return { sheetXml: xml, flattened };
  xml = xml.replace(/<mergeCells count="(\d+)"\s*>/, () => "<mergeCells>");
  xml = xml.replace("</mergeCells>", `${added.join("")}</mergeCells>`);
  const count = (xml.match(/<mergeCell ref=/g) || []).length;
  xml = xml.replace("<mergeCells>", `<mergeCells count="${count}">`);
  return { sheetXml: xml, flattened };
}
