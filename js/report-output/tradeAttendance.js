/* ==========================================================
   稼動人数（業種別の人数・累計）の書き込み（DB・DOM非依存の純粋関数）
   03-2「安全衛生作業打合日誌」の右側「稼動人数」表へ、日報の業者ごとの
   業種（occupation）と実績人数（actualWorkerCount）を業種別に集計して書く。

   ・業種の当てはめ: 日報の業種と様式の業種名を、表記ゆれ（全角／半角カナ、空白、末尾の
     「工事」「工」「員」「作業」、「とび」＝「鳶」）を吸収して比べ、一致した行に書く。
     一致しない業種（例: 植栽工事・美装・多能工）は、様式の空き行（業種名の無い行）に
     業種名と人数を書く。別の業種の行へは押し込まない。空き行が足りなければ書かずに警告する。
     空き行の割り当ては現場の日報全体で固定（初めて出てきた日付の順）なので、台帳の頁が
     変わっても同じ業種は同じ行になる（台帳の累計の数式が前頁の同じ行を参照するため）。
   ・人数・累計: その日の人数（O列）と、工事開始からその日までの累計（P列）。
     計（51行目）は社員を含む全体、延労働時間（52行目）は計×8時間（様式の台帳シートの数式
     「O52=O51*8」と同じ。アプリの既存の決まり「1人＝8時間」）。
   ・台帳シートは累計・計・延労働時間が様式の数式なので、その日の人数だけを書く（cumulative: false）。
     空き行の業種名も、2頁目以降は「前の頁の業種名を映す数式」なので、台帳の最初の頁にだけ書く
     （freeLabelWrites。renderLedgerWorkbook.js が先頭シートの1頁目に書く）。
   ・2026-10-25: 人数は現場ダッシュボードと同じ集計（js/dashboard/attendanceBreakdown.js）から書く。
     1日分（Excel・PDF）は、空き行をまず「その日に稼働した業種」に割り当て、残りを累計のある業種に初めて出てきた順で割り当てる
     （assignTradeRowsForDay。以前は現場全体で初めて出てきた順だけで割り当てていたため、空き行6行を前の業種が使い切ると、
     その日に稼働した業種（例: 洗浄）の行が無く、人数が計にしか入らなかった）。台帳は、頁をまたいで同じ業種を同じ行に
     置く必要があるので従来どおり（assignTradeRows）。計・延労働時間には、工種が未入力の行の人数も入れる（ダッシュボードの合計と同じ）。
   ========================================================== */

import { attendanceBreakdown } from "../dashboard/attendanceBreakdown.js";

/** 空き行の業種名の書き込み（台帳の最初の頁用。行は頁の中の位置。列は空き行ごと＝分類の下の行は N 列） */
export function freeLabelWrites(cfg, assignment) {
  return [...assignment.byTrade.values()].filter((s) => s.free).map((s) => ({ cell: `${s.col || cfg.labelColumn}${s.row}`, value: s.label }));
}

/** 空き行（{row, col}）の一覧。planTradeLayout で作った freeSlots があればそれ、無ければ様式の空き行（業種名の列） */
const freeSlotsOf = (cfg) => (cfg.freeSlots ? cfg.freeSlots.map((s) => ({ ...s })) : (cfg.freeRows || []).map((row) => ({ row, col: cfg.labelColumn })));

/* ----------------------------------------------------------
   使っていない既存の工種名を空欄にして、空き行として使う（2026-11-28。利用者の指定）
   ・「使っている」＝この現場の日報（通常作業の日・削除済みを除く。全期間）の工種のどれかが、その行の工種名と一致する
     （表記ゆれは normalizeTrade でそろえる。今の当てはめと同じ決まり）。使っている工種名は残し、行も今までどおり。
   ・使っていない工種名の行（M:N が結合された1行の工種）は、工種名（M と、結合の下に隠れた N）を空欄にし、空き行にする。
   ・分類（縦書きの「仮設工事」M7:M10・「内装工事」M35:M39）の下の工種（N列）: 分類の中の工種が1つも使われていなければ、
     分類の名前と下の工種名をすべて空欄にし、分類の行（N列に書く）を全部空き行にする。1つでも使っていれば分類と使っている
     工種名は残し、使っていない工種名は空欄にするだけで空き行にはしない（別の工種が「仮設工事」などの分類の下に見えないように）。
   ・社員・計・延労働時間・見出しは変えない。人数・累計・計・延労働時間の決まりは変えない。
   ・空き行は行の番号の順（上から）に使う。様式の罫線・結合・行の高さ・印刷範囲は変えない（文字を空欄にするだけ）。
   cfg.clearUnusedPresetLabels が無い様式は何もしない（従来どおり）。
   ---------------------------------------------------------- */
export function planTradeLayout(cfg, siteReports = []) {
  if (!cfg || !cfg.clearUnusedPresetLabels) return { cfg, clears: [], categoryClears: [], clearedLabels: [], clearedCategories: [], keptLabels: (cfg?.rows || []).map((r) => r.label) };
  const used = new Set();
  for (const r of siteReports || []) for (const c of r.companies || []) { const k = normalizeTrade(c.occupation); if (k) used.add(k); }
  const main = cfg.labelColumn;
  const sub = cfg.subLabelColumn || main;
  const groups = cfg.groups || [];
  const groupOf = (row) => groups.find((g) => g.rows.includes(row)) || null;
  const isUsed = (label) => used.has(normalizeTrade(label));
  // 上に詰める（2026-11-29。利用者の指定）: cfg.compactPresetLabels のとき、keepPresetLabels（03-2 は警備員）以外は、使っている既存の工種名も
  // 元の行に残さず空欄にして、ほかの工種と一緒に上の行から詰める（行に書く名前は様式の名前＝labelOverrides。例: 日報の「塗装」→「塗装工事」）。
  // 分類（仮設工事・内装工事）も空欄にして、その下の行も詰める先に使う
  const compact = !!cfg.compactPresetLabels;
  const keepSet = new Set((cfg.keepPresetLabels || []).map(normalizeTrade));
  const stays = (x) => isUsed(x.label) && (!compact || keepSet.has(normalizeTrade(x.label)));
  const groupUsed = new Map(groups.map((g) => [g, cfg.rows.some((x) => g.rows.includes(x.row) && stays(x))]));
  const kept = [];
  const clears = [];
  const clearedLabels = [];
  const labelOverrides = {};
  const free = (cfg.freeRows || []).map((row) => ({ row, col: main }));
  for (const x of cfg.rows) {
    if (stays(x)) { kept.push(x); continue; }
    if (isUsed(x.label)) labelOverrides[normalizeTrade(x.label)] = x.label; // 上に詰める既存の工種（様式の名前で書く）
    else clearedLabels.push(x.label);
    const g = groupOf(x.row);
    if (g) {
      clears.push(`${sub}${x.row}`);
      // 分類の縦の枠を外す様式（cfg.flattenGroups）は、その行を M:N の1行の枠にするので工種名は M 列に書く
      if (!groupUsed.get(g)) free.push({ row: x.row, col: cfg.flattenGroups ? main : sub });
    } else {
      clears.push(`${main}${x.row}`);
      if (sub !== main) clears.push(`${sub}${x.row}`);
      free.push({ row: x.row, col: main });
    }
  }
  const categoryClears = [];
  const clearedCategories = [];
  for (const g of groups) {
    if (groupUsed.get(g)) continue;
    categoryClears.push(`${main}${g.categoryRow}`);
    clearedCategories.push(g.label || "");
    for (const row of g.rows) if (!cfg.rows.some((x) => x.row === row)) free.push({ row, col: cfg.flattenGroups ? main : sub }); // 分類の中のもともと空いている行（N10）
  }
  // 縦の枠を外す分類（使っている工種が残らない分類だけ）。出力のシートXMLで結合と書式を付け替える（xlsxTradeGroups.js）
  const flattenGroups = cfg.flattenGroups ? groups.filter((g) => !groupUsed.get(g)) : [];
  free.sort((a, b) => a.row - b.row);
  return { cfg: { ...cfg, rows: kept, freeSlots: free, labelOverrides }, clears, categoryClears, clearedLabels, clearedCategories, keptLabels: kept.map((x) => x.label), movedLabels: Object.values(labelOverrides), flattenGroups };
}

/** 業種名の比較用（全角半角・空白・末尾の「工事」「工」「員」「作業」をそろえる） */
export function normalizeTrade(text) {
  let s = String(text || "").normalize("NFKC").replace(/[\s　]+/g, "");
  s = s.replace(/(工事|作業|工|員)$/, "");
  s = s.replace(/^とび$/, "鳶");
  return s;
}

/**
 * 現場の日報全体（日付順）の業種から、行の割り当てを作る。
 * @param {{rows: {row:number,label:string}[], freeRows: number[]}} cfg
 * @param {{date:string, companies:{occupation:string}[]}[]} reports 現場の日報（削除済みを除く）
 * @returns {{byTrade: Map<string,{row:number,label:string,free:boolean}>, overflow: string[]}}
 */
export function assignTradeRows(cfg, reports) {
  const byTrade = new Map();
  const overflow = [];
  const fixed = new Map(cfg.rows.map((r) => [normalizeTrade(r.label), r]));
  const free = freeSlotsOf(cfg);
  const ordered = [...reports].sort((a, b) => (a.date || "").localeCompare(b.date || ""));
  for (const r of ordered) {
    for (const c of r.companies || []) {
      const label = String(c.occupation || "").trim();
      const key = normalizeTrade(label);
      if (!key || byTrade.has(key)) continue;
      const hit = fixed.get(key);
      if (hit) byTrade.set(key, { row: hit.row, label: hit.label, free: false });
      else if (free.length) { const s = free.shift(); byTrade.set(key, { row: s.row, col: s.col, label: cfg.labelOverrides?.[key] || label, free: true }); }
      else if (!overflow.includes(label)) overflow.push(label);
    }
  }
  return { byTrade, overflow };
}

/**
 * 1日分の出力用の行の割り当て。様式に業種名のある行はその行、無い業種は空き行へ。空き行は、その日に稼働した業種を先に、
 * 次に累計のある業種を初めて出てきた順に割り当てる。入りきらない業種は overflow（書けない。計には入る）
 */
export function assignTradeRowsForDay(cfg, { todayCompanies = [], historyReports = [] }) {
  const byTrade = new Map();
  const overflow = [];
  const fixed = new Map(cfg.rows.map((r) => [normalizeTrade(r.label), r]));
  const free = freeSlotsOf(cfg);
  const b = attendanceBreakdown({ todayCompanies, historyReports });
  const ordered = [...b.trades.filter((t) => t.today > 0), ...b.trades.filter((t) => !t.today)];
  for (const t of ordered) {
    const hit = fixed.get(t.tradeKey);
    if (hit) byTrade.set(t.tradeKey, { row: hit.row, label: hit.label, free: false });
    else if (free.length) { const s = free.shift(); byTrade.set(t.tradeKey, { row: s.row, col: s.col, label: cfg.labelOverrides?.[t.tradeKey] || t.label, free: true }); }
    else overflow.push(t.label);
  }
  return { byTrade, overflow };
}

const num = (v) => {
  const n = Number(String(v ?? "").trim());
  return Number.isFinite(n) && n > 0 ? n : 0;
};

/** 日報1件の業種別の人数（業種のキー → 人数） */
export function countByTrade(companies) {
  const m = new Map();
  for (const c of companies || []) {
    const key = normalizeTrade(c.occupation);
    const n = num(c.actualWorkerCount);
    if (!key || !n) continue;
    m.set(key, (m.get(key) || 0) + n);
  }
  return m;
}

/**
 * 稼動人数表への書き込み。
 * @param {object} cfg mapping.tradeAttendance
 * @param {object} p
 * @param {{byTrade:Map, overflow:string[]}} p.assignment assignTradeRows の結果
 * @param {object[]} p.todayCompanies その日の業者
 * @param {object[]} [p.historyReports] 工事開始からその日までの日報（累計用。その日を含む）
 * @param {number} [p.supervisorsToday] 社員（現場監督）のその日の人数
 * @param {number} [p.supervisorsCumulative] 社員の累計
 * @param {boolean} [p.cumulative=true] 累計・計・延労働時間を書くか（台帳シートは数式なので false）
 * @param {string[]} [p.freeLabelTrades] 空き行の業種名を書く対象（既定: その日・累計のある業種）
 */
export function buildTradeAttendanceWrites(cfg, { assignment, todayCompanies, historyReports = [], supervisorsToday = 0, supervisorsCumulative = 0, cumulative = true, writeLabels = true }) {
  const writes = [];
  const warnings = [];
  // 人数はダッシュボードと同じ集計（業者×工種の行を工種ごとに合計）
  const b = attendanceBreakdown({ todayCompanies, historyReports });
  const today = new Map(b.trades.map((t) => [t.tradeKey, t.today]));
  const total = new Map(b.trades.map((t) => [t.tradeKey, t.cumulative]));
  const col = (c, row) => `${c}${row}`;
  for (const [key, slot] of assignment.byTrade) {
    const t = today.get(key) || 0;
    const sum = total.get(key) || 0;
    const show = t > 0 || (cumulative && sum > 0);
    if (!show) continue;
    if (slot.free && writeLabels) writes.push({ cell: col(slot.col || cfg.labelColumn, slot.row), value: slot.label });
    if (t > 0) writes.push({ cell: col(cfg.countColumn, slot.row), value: t, numeric: true });
    if (cumulative && sum > 0) writes.push({ cell: col(cfg.cumulativeColumn, slot.row), value: sum, numeric: true });
  }
  for (const label of assignment.overflow) {
    const key = normalizeTrade(label);
    const t = today.get(key) || 0, sum = total.get(key) || 0;
    // 行が足りないのは「業種の行に出せない」だけで、人数は計・累計・延労働時間に入っている（1日分・台帳とも）
    if (t) warnings.push(`業種「${label}」（本日${t}人）は稼動人数表に書ける行が足りないため業種の行には出していません（人数は計・累計に含めています）`);
    else if (cumulative && sum) warnings.push(`業種「${label}」（累計${sum}人）は稼動人数表に書ける行が足りないため業種の行には出していません（人数は累計に含めています）`);
  }
  if (b.noTrade.today) warnings.push(`工種が未入力の業者の人数（本日${b.noTrade.today}人）は、稼動人数表の業種の行には出せません（人数は計・累計に含めています）`);
  // 計・延労働時間: 全員（行の無い業種・工種未入力を含む）＋社員。ダッシュボードの合計と同じ
  const todaySum = (supervisorsToday || 0) + b.totals.today;
  const cumulativeSum = (supervisorsCumulative || 0) + b.totals.cumulative;
  if (cumulative) {
    const hours = cfg.hoursPerPerson || 8;
    if (todaySum > 0) writes.push({ cell: col(cfg.countColumn, cfg.totalRow), value: todaySum, numeric: true }, { cell: col(cfg.countColumn, cfg.laborHoursRow), value: todaySum * hours, numeric: true });
    if (cumulativeSum > 0) writes.push({ cell: col(cfg.cumulativeColumn, cfg.totalRow), value: cumulativeSum, numeric: true }, { cell: col(cfg.cumulativeColumn, cfg.laborHoursRow), value: cumulativeSum * hours, numeric: true });
  }
  return { writes, warnings };
}
