/* ==========================================================
   工事日報の月別（2026-11-28。DOM・DB に触れない純粋関数）
   日報の日付（"YYYY-MM-DD"）の年月で分ける。削除済み・日付の無い日報は入れない。
   月の中は日付の順、同じ日付は作成した順（createdAt。無ければ id）。日報は読むだけで変えない。
   ========================================================== */

const MONTH_RE = /^(\d{4})-(\d{2})-\d{2}$/;

/** "2026-10" → "2026年10月" */
export const monthLabel = (month) => { const m = /^(\d{4})-(\d{2})$/.exec(month || ""); return m ? `${m[1]}年${Number(m[2])}月` : String(month || ""); };

/**
 * 日報を年月ごとに分ける（新しい月が先）
 * @returns {{month: string, label: string, reports: object[]}[]}
 */
export function reportsByMonth(reports = []) {
  const map = new Map();
  for (const r of reports) {
    if (!r || r.isDeleted) continue;
    const m = MONTH_RE.exec(r.date || "");
    if (!m) continue;
    const key = `${m[1]}-${m[2]}`;
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(r);
  }
  return [...map.entries()]
    .sort((a, b) => b[0].localeCompare(a[0]))
    .map(([month, list]) => ({
      month,
      label: monthLabel(month),
      reports: list.sort((a, b) => a.date.localeCompare(b.date) || String(a.createdAt || "").localeCompare(String(b.createdAt || "")) || String(a.id).localeCompare(String(b.id)))
    }));
}

/** 月別PDFのファイル名の元（使えない文字はファイル名を作るときに除く） */
export const monthlyPdfBaseName = (siteName, month) => `工事日報_${siteName || "現場"}_${monthLabel(month)}`;
