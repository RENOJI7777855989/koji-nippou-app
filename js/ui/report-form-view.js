/* ==========================================================
   日報フォーム画面（新規作成／編集）
   業者行の動的追加（旧script.jsのパターンを踏襲・使用機械欄を追加）、
   写真添付を扱う。職長サインは業者行ごとに1本ずつ持たせており、
   各行のcompanyId（生成後は再利用）で署名レコードと紐付ける。
   ========================================================== */

import { getReport, listReportsBySite, createReport, updateReport, getPrintStatus, isEditedAfterPrint, PRINT_STATUS_LABELS, recordReportOutput, setReportConfirmed, deleteReportWithAttachments } from "../reports.js";
import { DAY_STATUSES, labelOf as dayLabelOf, dayStatusOf } from "../dashboard/dailyFlow.js";
import { countVendors, countTrades } from "../dashboard/siteDashboardModel.js";
import { exportReportExcel, buildReportPrintHtml } from "../reportPrint.js";
import { confirmOutputWarnings } from "./output-warnings.js";
import { openReportPrintDialog } from "./report-print-dialog.js";
import { getSite } from "../sites.js";
import { listMaster, addMasterItem, matchTrade } from "../siteMasters.js";
import { siteUsesBuildings } from "../billing/vendorNames.js";
import { addPhoto, listPhotosByReport, deletePhoto } from "../photos.js";
import { saveSignature, listSignaturesByReport, deleteSignature } from "../signatures.js";
import { createId, escapeHtml } from "../utils.js";
import { createSignaturePad } from "../signature-pad.js";
import { PATROL_CHECKLIST_ITEMS, PATROL_STATUS_OPTIONS } from "../patrolChecklist.js";
import { hasPermission, canAccessSite } from "../auth.js";
import { showView, showMessage, withBusy } from "./common.js";
import { navigate } from "../router.js";
import { FLOW_KINDS, FLOW_STATUSES, DELIVERY_DIRECTIONS, DELIVERY_STATUSES, WORK_TIME_OPTIONS, directionOf, normalizeFlowRow, normalizeDeliveryRow, parseWorkHours, formatWorkHours, workMinutes, durationLabel, defaultWorkdayTimeline, isUntouchedDefaultFlowRow, normalizeScheduleRow, sortSchedule } from "../dashboard/dailyFlow.js";
import { reportMissingDetails } from "../dashboard/siteDashboardModel.js";
import { parseBillingInput, BILLING_INPUT_RULE } from "../billing/billingValue.js";
import { attachProgressSlider } from "./progress-slider.js";
import { normalizeDirectorSeal, normalizeSealName, sealPlacement, sealPngDataUrl, SEAL_OFFSET_STEP, SEAL_OFFSET_LIMIT } from "../report-output/directorSeal.js";

const reportSaveBtn = document.getElementById("reportSaveBtn");

const titleEl = document.getElementById("reportFormTitle");
const form = document.getElementById("reportForm");
const dateInput = document.getElementById("date");
const weatherSelect = document.getElementById("weather");
const temperatureInput = document.getElementById("temperature");
const progressInput = document.getElementById("progressPercent");
const dayStatusSelect = document.getElementById("dayStatus");
const dayStatusHint = document.getElementById("dayStatusHint");
const DAY_STATUS_HINT = {
  work: "",
  nowork: "現場作業なしの日は、現場作業員の稼働人数・人工・作業時間・工種別累計に数えません。監督・職員は別に入力できます。",
  holiday: "休工日は完全休工です。現場作業員・監督/職員とも0人として数えます。",
  rain: "雨天作業不可日は、中止となった予定作業を記録します。現場作業員の稼働人数・人工には数えません。監督・職員は別に入力できます。巡回点検の記録が無ければ03-2の巡回点検の欄は斜線になります。",
  office: "事務作業日は、現場作業員の稼働人数・人工・作業時間・工種別累計に数えません。監督・職員は別に入力できます。巡回点検の記録が無ければ、03-2の巡回点検の欄は斜線になります。"
};
const rainFieldsEl = document.getElementById("rainFields");
const staffFieldsEl = document.getElementById("staffFields");
const staffHolidayNote = document.getElementById("staffHolidayNote");
const rainCancelledWorkInput = document.getElementById("rainCancelledWork");
const rainReasonInput = document.getElementById("rainReason");
const staffCountInput = document.getElementById("staffCount");
const staffWorkInput = document.getElementById("staffWork");
// 日の状態に合わせて、雨天作業不可日の記録・監督/職員の欄を出し分ける（休工日は監督・職員を入力しない。値は消さない）
const updateDayStatusHint = () => {
  dayStatusHint.textContent = DAY_STATUS_HINT[dayStatusSelect.value] || "";
  rainFieldsEl.hidden = dayStatusSelect.value !== "rain";
  staffFieldsEl.hidden = dayStatusSelect.value === "holiday";
  staffHolidayNote.hidden = dayStatusSelect.value !== "holiday";
  // 巡回点検の空欄の項目の表示: 通常作業は「未確認」、現場作業なし・休工日・雨天作業不可日・事務作業日は「未実施」（保存値は同じ空欄）
  const blankLabel = dayStatusSelect.value === "work" ? "未確認" : "未実施";
  document.querySelectorAll('#patrolChecklistContainer select option[value=""]').forEach((o) => { o.textContent = blankLabel; });
};
dayStatusSelect.addEventListener("change", () => {
  updateDayStatusHint();
  toggleDefaultTimelineForDayStatus();
  if (!editingReportId) applyPatrolDefaultsForDayStatus(); // 新規の日報だけ（初期値の印のある項目だけを切り替える）
  if (formMode.mode) applyQuickMode(formMode.mode);
  renderMissingGuide();
});
const progressHint = document.getElementById("progressPercentHint");
// 進捗率のスライダー（指で操作。保存する値は従来どおり #progressPercent。空欄＝未入力のまま）
const progressSlider = attachProgressSlider(progressInput);
let previousProgress = null; // 参考表示: この日より前の日誌で最後に入力した進捗率 { date, value }
const workerCountTotalInput = document.getElementById("workerCountTotal");
const companiesContainer = document.getElementById("companiesContainer");
const addCompanyBtn = document.getElementById("addCompanyBtn");
const timelineContainer = document.getElementById("timelineContainer");
const addTimelineBtn = document.getElementById("addTimelineBtn");
const deliveriesContainer = document.getElementById("deliveriesContainer");
const scheduleContainer = document.getElementById("scheduleContainer");
const addScheduleBtn = document.getElementById("addScheduleBtn");
const addDeliveryBtn = document.getElementById("addDeliveryBtn");
const addCarryOutBtn = document.getElementById("addCarryOutBtn");
const tomorrowPlanInput = document.getElementById("tomorrowPlan");
const remarksInput = document.getElementById("remarks");
const focusInstructionsInput = document.getElementById("focusInstructions");
const workCoordinationInput = document.getElementById("workCoordination");
const siteSupervisorsContainer = document.getElementById("siteSupervisorsContainer");
const addSiteSupervisorBtn = document.getElementById("addSiteSupervisorBtn");
const patrolInspectorNameInput = document.getElementById("patrolInspectorName");
const patrolChecklistContainer = document.getElementById("patrolChecklistContainer");
const patrolCommentInput = document.getElementById("patrolComment");
const photoInput = document.getElementById("photoInput");
const photoGrid = document.getElementById("photoGrid");
const cancelBtn = document.getElementById("reportCancelBtn");
const deleteBtn = document.getElementById("deleteReportBtn");
const deleteArea = document.getElementById("deleteReportArea");
const sealSection = document.getElementById("directorSealSection");
const sealNameInput = document.getElementById("directorSealName");
const sealBox = document.getElementById("directorSealBox");
const sealImg = document.getElementById("directorSealImg");
const sealStatus = document.getElementById("directorSealStatus");
const backBtn = document.getElementById("backToSiteDetailBtn");
const goToReportOutputBtn = document.getElementById("goToReportOutputFromReportBtn");
const outputPanel = document.getElementById("reportOutputPanel");
const outputStatusEl = document.getElementById("reportOutputStatus");
const reportExcelBtn = document.getElementById("reportExcelBtn");
const reportPdfBtn = document.getElementById("reportPdfBtn");
const reportPrintBtn = document.getElementById("reportPrintBtn");
const reportConfirmBtn = document.getElementById("reportConfirmBtn");

let currentSiteId = null;
let editingReportId = null; // 既存日報編集時のみ非null
let draftReportId = null; // 新規作成時、保存前の写真の一時的な紐付け先

function renderPatrolChecklistTemplate() {
  let currentCategory = null;
  const parts = [];
  PATROL_CHECKLIST_ITEMS.forEach((item) => {
    if (item.category !== currentCategory) {
      currentCategory = item.category;
      parts.push(`<h4 class="patrol-category">${escapeHtml(currentCategory)}</h4>`);
    }
    const options = PATROL_STATUS_OPTIONS.map(
      (opt) => `<option value="${escapeHtml(opt.value)}">${escapeHtml(opt.label)}</option>`
    ).join("");
    parts.push(`
      <div class="patrol-item-row" data-key="${escapeHtml(item.key)}">
        <span class="patrol-item-label">${escapeHtml(item.label)}</span>
        <select class="patrol-item-status">${options}</select>
      </div>
    `);
  });
  patrolChecklistContainer.innerHTML = parts.join("");
}
renderPatrolChecklistTemplate();

// 巡回点検の初期値の変遷: 2026-08-20〜10-03 は日の状態に関係なく全項目「良」（休工日まで「実施」・03-2は○になった）→
// 10-03 に全項目空欄 → 10-03 に「通常作業は全項目「良」、現場作業なし・休工日・雨天作業不可日・事務作業日は空欄（未確認）」
// （下の setupNewReportPatrolDefaults）。resetPatrolChecklist はいったん全項目を空欄にする。
// 既存日報の編集時（loadPatrolChecklist）は、保存済みの値をそのまま復元する（初期値は入れない）。
function resetPatrolChecklist() {
  patrolChecklistContainer.querySelectorAll("select").forEach((select) => { select.value = ""; delete select.dataset.auto; });
}

function loadPatrolChecklist(patrolChecklist = {}) {
  patrolChecklistContainer.querySelectorAll(".patrol-item-row").forEach((row) => {
    const select = row.querySelector("select");
    select.value = patrolChecklist[row.dataset.key] || "";
    delete select.dataset.auto; // 既存の日報の値は初期値ではない（日の状態を変えても書き換えない）
  });
}

/*
 * 新規の通常作業の日報: 巡回点検の全項目を初期値「良」にする（2026-10-03。それまでは全項目空欄）。
 * 初期値で入れた項目には data-auto="1" の印を付け、監督が選び直した項目は印を外す（初期値と監督の入力を区別する）。
 * 日の状態を現場作業なし・休工日・雨天作業不可日・事務作業日に変えると、印のある（初期値のままの）項目だけを空欄（未確認）にし、
 * 通常作業に戻すと「良」に戻す。監督が選んだ値（不良・該当なし・空欄に戻したもの等）は書き換えない。既存の日報には使わない。
 */
function applyPatrolDefaultsForDayStatus() {
  const work = dayStatusSelect.value === "work";
  patrolChecklistContainer.querySelectorAll("select[data-auto]").forEach((select) => { select.value = work ? "good" : ""; });
}
function setupNewReportPatrolDefaults() {
  patrolChecklistContainer.querySelectorAll("select").forEach((select) => { select.dataset.auto = "1"; });
  applyPatrolDefaultsForDayStatus();
}
patrolChecklistContainer.addEventListener("change", (e) => {
  if (e.target.matches("select")) delete e.target.dataset.auto; // 監督が選んだ値（以後、日の状態を変えても書き換えない）
});

function collectPatrolChecklist() {
  const result = {};
  patrolChecklistContainer.querySelectorAll(".patrol-item-row").forEach((row) => {
    const value = row.querySelector("select").value;
    if (value) result[row.dataset.key] = value;
  });
  return result;
}

function renumberCompanyRows() {
  // 1行＝棟・工種・業者ごとの作業の単位（2026-11-01。以前の見出しは「業者 n」）
  companiesContainer.querySelectorAll(".company-row").forEach((row, index) => {
    row.querySelector("h3").textContent = `作業行 ${index + 1}`;
  });
}

/* ---------- 棟・工種（現場ごとの一覧。js/siteMasters.js。2026-11-01）----------
   行には棟の id と保存した時点の棟の名前（row.dataset.buildingName）を持たせる。一覧で名前を変えても、
   この行を選び直さない限り保存した名前のまま（過去の日報の表示・帳票は変わらない）。棟を選ばない行は「未設定」 */
let rowSite = null; // 日報の現場（棟・工種の一覧の元）

/** 行の棟の選択欄を作り直す（選んでいる棟は、使用停止・名前の変更があっても保存した名前で残す） */
function renderBuildingSelect(row) {
  const sel = row.querySelector(".buildingId");
  const selectedId = row.dataset.buildingId || "";
  const snap = row.dataset.buildingName || "";
  const all = listMaster(rowSite, "buildings", { includeInactive: true });
  const active = all.filter((b) => b.active !== false);
  const opts = [`<option value="">（棟 未設定）</option>`];
  for (const b of active) {
    const label = b.id === selectedId && snap && snap !== b.name ? `${snap}（現在の名前: ${b.name}）` : b.name;
    opts.push(`<option value="${escapeHtml(b.id)}">${escapeHtml(label)}</option>`);
  }
  if (selectedId && !active.some((b) => b.id === selectedId)) {
    const m = all.find((b) => b.id === selectedId);
    opts.push(`<option value="${escapeHtml(selectedId)}">${escapeHtml(snap || m?.name || "（名前なし）")}${m ? "（使用停止）" : ""}</option>`);
  }
  if (rowSite && !rowSite.completedAt) opts.push(`<option value="__add__">＋ 棟を追加…</option>`);
  sel.innerHTML = opts.join("");
  sel.value = selectedId;
  // 棟を使わない現場（2026-11-16。現場情報の編集の「この現場で棟を使用する」）では欄を出さない。保存済みの棟がある行は出す（消さない）
  const field = sel.closest("label");
  if (field) field.hidden = !!rowSite && !siteUsesBuildings(rowSite) && !selectedId;
}

function refreshBuildingSelects() {
  companiesContainer.querySelectorAll(".company-row").forEach(renderBuildingSelect);
}

/** 工種が現場の一覧に無ければ［この工種を一覧に追加］を出す */
function updateTradeAddButton(row) {
  const btn = row.querySelector(".addTradeBtn");
  const v = row.querySelector(".occupation").value.trim();
  btn.hidden = !v || !rowSite || !!rowSite.completedAt || !!matchTrade(rowSite, v) || form.classList.contains("read-only-form");
  syncTradePick(row);
}

/* ---------- 工種の選択欄（2026-11-17。棟の選択欄と同じように選べる）----------
   保存する値は従来どおり入力欄（.occupation）の工種の名前。選択欄で選ぶと入力欄に入る（手で打つこともできる）。
   選択肢: 現場の一覧（使用中・並び順）→ 一覧に無い、この現場の過去の日報の工種 →「＋ 工種を追加…」（現場の一覧に登録）。
   入力欄の値が選択肢に無ければ「入力中: 名前」を出す（保存済みの名前を消さない・書き換えない） */
let pastTrades = []; // この現場の過去の日報の工種（一覧に無いもの）
function renderTradePick(row) {
  const sel = row.querySelector(".tradePick");
  if (!sel) return;
  const v = row.querySelector(".occupation").value.trim();
  const master = listMaster(rowSite, "trades").map((t) => t.name);
  const opt = (name) => `<option value="${escapeHtml(name)}">${escapeHtml(name)}</option>`;
  const groups = [`<option value="">— 一覧から選ぶ —</option>`];
  if (master.length) groups.push(`<optgroup label="現場の工種の一覧">${master.map(opt).join("")}</optgroup>`);
  if (pastTrades.length) groups.push(`<optgroup label="過去の日報の工種">${pastTrades.map(opt).join("")}</optgroup>`);
  if (v && !master.includes(v) && !pastTrades.includes(v)) groups.push(`<option value="${escapeHtml(v)}">入力中: ${escapeHtml(v)}</option>`);
  if (rowSite && !rowSite.completedAt) groups.push(`<option value="__add__">＋ 工種を追加…</option>`);
  sel.innerHTML = groups.join("");
  sel.value = v;
  sel.disabled = form.classList.contains("read-only-form");
}
function syncTradePick(row) {
  const sel = row.querySelector(".tradePick");
  if (!sel) return;
  const v = row.querySelector(".occupation").value.trim();
  if ([...sel.options].some((o) => o.value === v && o.value !== "__add__")) sel.value = v;
  else renderTradePick(row);
}
function refreshTradePicks() {
  companiesContainer.querySelectorAll(".company-row").forEach(renderTradePick);
}

/** 作業人数（合計）は、各業者の実績人数の合計を自動算出する（手入力欄ではない） */
function recalcWorkerCountTotal() {
  let total = 0;
  companiesContainer.querySelectorAll(".actualWorkerCount").forEach((input) => {
    const value = Number(input.value);
    if (input.value.trim() !== "" && !Number.isNaN(value)) total += value;
  });
  workerCountTotalInput.value = total;
}

/**
 * 作業時間（開始・終了を30分刻みで選ぶ）。保存は従来どおり workHours の文字列（"08:00～17:00"）で、
 * 非表示の .workHours に入れておく（保存・削除確認などの処理は従来の .workHours を読む）。
 * 以前に手入力した作業時間は読み取って開始・終了に入れる。30分刻みでない時刻（例 08:15）は選択肢に足す。
 * 読み取れない自由入力（例「朝から夕方」）は消さずにそのまま残し、開始・終了を選んだときだけ置き換える。
 */
function setupWorkHours(row, saved) {
  const startSel = row.querySelector(".workStart");
  const endSel = row.querySelector(".workEnd");
  const hidden = row.querySelector(".workHours");
  const info = row.querySelector(".workHoursInfo");
  const parsed = parseWorkHours(saved);
  const fill = (sel, extra) => {
    const times = [...new Set([...WORK_TIME_OPTIONS, ...(extra ? [extra] : [])])].sort();
    sel.innerHTML = `<option value="">--:--</option>` + times.map((t) => `<option value="${t}">${t}</option>`).join("");
  };
  fill(startSel, parsed?.start);
  fill(endSel, parsed?.end);
  startSel.value = parsed?.start || "";
  endSel.value = parsed?.end || "";
  const legacy = !parsed && saved.trim() ? saved.trim() : "";
  hidden.value = saved;
  const update = () => {
    const start = startSel.value;
    const end = endSel.value;
    if (start && end) hidden.value = formatWorkHours(start, end);
    else if (start || end) hidden.value = `${start}～${end}`;
    else hidden.value = legacy; // 何も選んでいなければ、以前の自由入力をそのまま残す
    const minutes = workMinutes(start, end);
    info.textContent = start && end
      ? minutes == null ? "終了が開始より前です（日をまたぐ作業は時間を計算しません）" : `${durationLabel(minutes)}（開始～終了）`
      : legacy ? `以前の入力: ${legacy}（開始・終了を選ぶと置き換わります）` : "";
  };
  startSel.addEventListener("change", () => {
    // 開始だけ選んだときは、終了の初期値を開始の9時間後（8:00なら17:00）にして選びやすくする
    if (startSel.value && !endSel.value) {
      const [h, m] = startSel.value.split(":").map(Number);
      const t = `${String(h + 9).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
      if (h + 9 < 24 && [...endSel.options].some((o) => o.value === t)) endSel.value = t;
    }
    update();
  });
  endSel.addEventListener("change", update);
  update();
}

function addCompanyRow(data = {}) {
  const row = document.createElement("div");
  row.className = "company-row";
  row.dataset.companyId = data.companyId || createId();
  row.dataset.existingSignatureId = "";
  // 入力の順: 棟 → 工種 → 業者 → 人数 → 職長名 → 作業内容（2026-11-01）。同じ業者・同じ職長でも、棟・工種が違えば別の行
  row.innerHTML = `
    <div class="company-row-head">
      <h3></h3>
      <span class="row-move">
        <button type="button" class="moveRowUpBtn secondary-btn" aria-label="この行を上へ" title="上へ">▲</button>
        <button type="button" class="moveRowDownBtn secondary-btn" aria-label="この行を下へ" title="下へ">▼</button>
      </span>
    </div>
    <label>棟
      <select class="buildingId" aria-label="棟"></select>
    </label>
    <div class="trade-field">
      <label>工種
        <select class="tradePick" aria-label="工種を一覧から選ぶ"></select>
        <input type="text" class="occupation" list="occupationSuggestions" placeholder="一覧に無い工種は、ここに入力" autocomplete="off" aria-label="工種">
      </label>
      <button type="button" class="addTradeBtn link-btn" hidden>＋ この工種を現場の一覧に追加</button>
    </div>
    <label>業者名
      <input type="text" class="companyName" list="companyNameSuggestions" placeholder="例）〇〇建設" autocomplete="off">
    </label>
    <label>予定人数
      <input type="number" class="plannedWorkerCount" min="0" placeholder="例）5">
    </label>
    <label>実績人数
      <input type="number" class="actualWorkerCount" min="0" placeholder="例）5">
    </label>
    <label>職長名
      <input type="text" class="foremanName" placeholder="例）山田太郎">
    </label>
    <label class="full-row">作業内容
      <textarea class="workContent" rows="2" placeholder="例）1階配筋工事"></textarea>
    </label>
    <div class="work-hours-field">
      <span class="work-hours-label">作業時間</span>
      <span class="work-hours-picker">
        <select class="workStart" aria-label="作業の開始時刻"></select>
        <span>～</span>
        <select class="workEnd" aria-label="作業の終了時刻"></select>
      </span>
      <small class="workHoursInfo"></small>
      <input type="hidden" class="workHours">
    </div>
    <label>請求人工（任意）
      <input type="number" class="billingManDays" min="0" step="0.01" inputmode="decimal" placeholder="未入力">
    </label>
    <label class="full-row">使用機械
      <input type="text" class="machinery" placeholder="例）バックホウ">
    </label>
    <label class="full-row">安全注意事項
      <textarea class="safetyNotes" rows="2" placeholder="例）高所作業のため親綱使用"></textarea>
    </label>
    <div class="foreman-signature-block full-row">
      <h4>職長サイン（この作業行の職長）</h4>
      <div class="signature-pad-wrap">
        <canvas class="signatureCanvas signature-canvas"></canvas>
      </div>
      <div class="toolbar">
        <button type="button" class="clearSignatureBtn secondary-btn">書き直し</button>
        <span class="signatureSignedAt signature-signed-at"></span>
      </div>
    </div>
    <button type="button" class="removeCompanyBtn">この作業行を削除</button>
  `;
  // 棟: id と保存した時点の名前（名前を変えても、この行を選び直さない限りそのまま）
  row.dataset.buildingId = data.buildingId || "";
  row.dataset.buildingName = data.buildingName || "";
  row.querySelector(".companyName").value = data.companyName || "";
  row.querySelector(".occupation").value = data.occupation || "";
  renderTradePick(row);
  row.querySelector(".plannedWorkerCount").value = data.plannedWorkerCount || "";
  row.querySelector(".actualWorkerCount").value = data.actualWorkerCount || "";
  row.querySelector(".machinery").value = data.machinery || "";
  // 請求人工。以前の版で「人工（請求用）」として保存した manDays も請求人工として読む（同じ入力欄の値）
  row.querySelector(".billingManDays").value = data.billingManDays ?? data.manDays ?? "";
  // 読み込んだときの値（前から保存されている値。変えていなければ、決まりに合わなくても保存を止めない＝自動で直さない）
  row.querySelector(".billingManDays").dataset.orig = String(data.billingManDays ?? data.manDays ?? "");
  setupWorkHours(row, data.workHours || "");
  row.querySelector(".workContent").value = data.workContent || "";
  row.querySelector(".safetyNotes").value = data.safetyNotes || "";
  row.querySelector(".foremanName").value = data.foremanName || "";

  companiesContainer.appendChild(row);
  renumberCompanyRows();
  renderBuildingSelect(row);
  updateTradeAddButton(row);

  row._signaturePad = createSignaturePad(row.querySelector(".signatureCanvas"));

  return row;
}

async function loadSignatureIntoRow(row, signature) {
  row.dataset.existingSignatureId = signature.id;
  row.querySelector(".signatureSignedAt").textContent = `署名日時: ${new Date(signature.signedAt).toLocaleString("ja-JP")}`;
  const bitmap = await createImageBitmap(signature.imageBlob);
  row._signaturePad.showImage(bitmap); // 画面の倍率を二重にかけずに、欄いっぱいに描く（signature-pad.js）
  bitmap.close?.();
}

companiesContainer.addEventListener("input", (e) => {
  if (e.target.classList.contains("actualWorkerCount")) recalcWorkerCountTotal();
  if (e.target.classList.contains("occupation")) updateTradeAddButton(e.target.closest(".company-row"));
});

// 工種の選択欄: 選ぶと入力欄に入れる。「＋ 工種を追加…」は名前を聞いて現場の一覧に登録し、その行で選ぶ
companiesContainer.addEventListener("change", async (e) => {
  const pick = e.target.closest(".tradePick");
  if (!pick) return;
  const row = pick.closest(".company-row");
  const input = row.querySelector(".occupation");
  if (pick.value === "__add__") {
    const name = prompt("追加する工種の名前（例: 塗装・足場・外壁補修）", input.value.trim());
    if (name && name.trim()) {
      try {
        const { site, item } = await addMasterItem(rowSite.id, "trades", name);
        rowSite = site;
        input.value = item.name;
        showMessage(`工種「${item.name}」を現場の一覧に追加しました。`);
      } catch (err) {
        // 同じ工種（表記ゆれを含む）が一覧にあれば、その名前を選ぶ
        const same = matchTrade(rowSite, name);
        if (same) { input.value = same.name; showMessage(`「${same.name}」が一覧にあるので、それを選びました。`); }
        else showMessage(err.message, true);
      }
      await loadCompanySuggestions(rowSite.id);
    } else renderTradePick(row);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    return;
  }
  if (pick.value) {
    input.value = pick.value;
    input.dispatchEvent(new Event("input", { bubbles: true }));
  }
});

// 棟の選択（「＋ 棟を追加…」で現場の一覧に足す。同じ名前（表記ゆれを含む）は登録しない）
companiesContainer.addEventListener("change", async (e) => {
  const sel = e.target.closest(".buildingId");
  if (!sel) return;
  const row = sel.closest(".company-row");
  if (sel.value === "__add__") {
    const name = prompt("追加する棟の名前（例: A棟・共用部・全棟）");
    if (name && name.trim()) {
      try {
        const { site, item } = await addMasterItem(rowSite.id, "buildings", name);
        rowSite = site;
        row.dataset.buildingId = item.id;
        row.dataset.buildingName = item.name;
        showMessage(`棟「${item.name}」を現場の一覧に追加しました。`);
      } catch (err) {
        showMessage(err.message, true);
      }
    }
    refreshBuildingSelects();
    return;
  }
  row.dataset.buildingId = sel.value;
  row.dataset.buildingName = sel.value ? (listMaster(rowSite, "buildings", { includeInactive: true }).find((b) => b.id === sel.value)?.name || row.dataset.buildingName) : "";
});

companiesContainer.addEventListener("click", async (e) => {
  // 行の並べ替え（行の要素ごと動かすので、職長サイン（行の id で保存）・入力中のサインはその行についたまま）
  const moveBtn = e.target.closest(".moveRowUpBtn, .moveRowDownBtn");
  if (moveBtn) {
    if (form.classList.contains("read-only-form")) return;
    const row = moveBtn.closest(".company-row");
    if (moveBtn.classList.contains("moveRowUpBtn")) { const prev = row.previousElementSibling; if (prev) companiesContainer.insertBefore(row, prev); }
    else { const next = row.nextElementSibling; if (next) companiesContainer.insertBefore(next, row); }
    renumberCompanyRows();
    moveBtn.focus();
    return;
  }
  const addTrade = e.target.closest(".addTradeBtn");
  if (addTrade) {
    const row = addTrade.closest(".company-row");
    const v = row.querySelector(".occupation").value.trim();
    try {
      const { site, item } = await addMasterItem(rowSite.id, "trades", v);
      rowSite = site;
      await loadCompanySuggestions(rowSite.id);
      showMessage(`工種「${item.name}」を現場の一覧に追加しました。`);
    } catch (err) {
      showMessage(err.message, true);
    }
    companiesContainer.querySelectorAll(".company-row").forEach(updateTradeAddButton);
    return;
  }
  const clearBtn = e.target.closest(".clearSignatureBtn");
  if (clearBtn) {
    const row = clearBtn.closest(".company-row");
    row._signaturePad.clear();
    row.querySelector(".signatureSignedAt").textContent = "";
    if (row.dataset.existingSignatureId) {
      await deleteSignature(row.dataset.existingSignatureId);
      row.dataset.existingSignatureId = "";
    }
    return;
  }

  const removeBtn = e.target.closest(".removeCompanyBtn");
  if (removeBtn) {
    const row = removeBtn.closest(".company-row");
    const hasInput = ["companyName", "occupation", "plannedWorkerCount", "actualWorkerCount", "workHours", "workContent", "safetyNotes", "foremanName"].some(
      (cls) => row.querySelector(`.${cls}`).value.trim() !== ""
    );
    const hasSignature = !row._signaturePad.isEmpty() || row.dataset.existingSignatureId;
    if ((hasInput || hasSignature) && !confirm("入力内容とこの行の職長サインが削除されます。この作業行を削除しますか？")) return;
    if (row.dataset.existingSignatureId) await deleteSignature(row.dataset.existingSignatureId);
    row._signaturePad.destroy();
    row.remove();
    renumberCompanyRows();
    recalcWorkerCountTotal();
  }
});

addCompanyBtn.addEventListener("click", () => addCompanyRow());

// ================= 本日の現場の流れ・搬入・搬出（現場ダッシュボード用。日誌に入力する） =================

const optionsHtml = (list, selected) => list.filter((o) => !o.legacy || o.value === selected).map((o) => `<option value="${o.value}"${o.value === selected ? " selected" : ""}>${escapeHtml(o.label)}</option>`).join("");

function addTimelineRow(data = {}) {
  const row = document.createElement("div");
  row.className = "timeline-row";
  row.dataset.rowId = data.id || createId();
  if (data.isDefault) row.dataset.default = "1";
  row.innerHTML = `
    <label>時刻<input type="time" class="flowTime" step="300"></label>
    <label>種別<select class="flowKind">${optionsHtml(FLOW_KINDS, data.kind || "work")}</select></label>
    <label class="full-row">内容<input type="text" class="flowTitle" placeholder="例）全体朝礼・KY／○○工事打合せ／3階巡回"></label>
    <label>状態<select class="flowStatus" aria-label="状態（予定／実施済み）">${optionsHtml(FLOW_STATUSES, data.status || "plan")}</select></label>
    <label class="full-row">メモ<input type="text" class="flowNote" placeholder="任意"></label>
    <button type="button" class="removeRowBtn secondary-btn">この行を削除</button>`;
  row.querySelector(".flowTime").value = data.time || "";
  row.querySelector(".flowTitle").value = data.title || "";
  row.querySelector(".flowNote").value = data.note || "";
  timelineContainer.appendChild(row);
  return row;
}

// 区分（搬入／搬出）に応じた項目名と入力例。保存する項目（origin/destination 等）は共通
const DELIVERY_TEXTS = {
  in: { time: "搬入時刻", item: "搬入物", vendor: "搬入業者", origin: "搬入元", destination: "搬入先", remove: "この搬入を削除", ph: { item: "例）鉄筋", origin: "例）〇〇工場", destination: "例）北側ゲート", note: "例）北側道路から進入・誘導員1名配置" } },
  out: { time: "搬出時刻", item: "搬出物", vendor: "搬出業者", origin: "搬出元", destination: "搬出先", remove: "この搬出を削除", ph: { item: "例）残土", origin: "例）現場", destination: "例）〇〇処分場", note: "例）マニフェスト持参・タイヤ洗浄" } }
};

function applyDeliveryDirection(row) {
  const dir = row.querySelector(".dlvDirection").value === "out" ? "out" : "in";
  const t = DELIVERY_TEXTS[dir];
  row.classList.toggle("is-out", dir === "out");
  for (const key of ["time", "item", "vendor", "origin", "destination"]) row.querySelector(`[data-label="${key}"]`).textContent = t[key];
  for (const [key, cls] of [["item", "dlvItem"], ["origin", "dlvOrigin"], ["destination", "dlvDestination"], ["note", "dlvNote"]]) row.querySelector(`.${cls}`).placeholder = t.ph[key];
  row.querySelector(".removeRowBtn").textContent = t.remove;
}

function addDeliveryRow(data = {}) {
  const row = document.createElement("div");
  row.className = "delivery-row";
  row.dataset.rowId = data.id || createId();
  row.innerHTML = `
    <label>区分<select class="dlvDirection">${optionsHtml(DELIVERY_DIRECTIONS, directionOf(data))}</select></label>
    <label>状況<select class="dlvStatus">${optionsHtml(DELIVERY_STATUSES, data.status || "plan")}</select></label>
    <label><span data-label="time"></span><input type="time" class="dlvTime" step="300"></label>
    <label><span data-label="item"></span><input type="text" class="dlvItem"></label>
    <label>数量<input type="text" class="dlvQuantity" placeholder="例）10t"></label>
    <label><span data-label="vendor"></span><input type="text" class="dlvVendor" placeholder="例）〇〇建設"></label>
    <label><span data-label="origin"></span><input type="text" class="dlvOrigin"></label>
    <label><span data-label="destination"></span><input type="text" class="dlvDestination"></label>
    <label>車両<input type="text" class="dlvVehicle" placeholder="例）10t車"></label>
    <label class="full-row">備考<textarea class="dlvNote" rows="2"></textarea></label>
    <button type="button" class="removeRowBtn secondary-btn"></button>`;
  row.querySelector(".dlvTime").value = data.time || "";
  for (const [cls, key] of [["dlvItem", "item"], ["dlvQuantity", "quantity"], ["dlvVendor", "vendor"], ["dlvVehicle", "vehicle"], ["dlvOrigin", "origin"], ["dlvDestination", "destination"], ["dlvNote", "note"]]) row.querySelector(`.${cls}`).value = data[key] || "";
  row.querySelector(".dlvDirection").addEventListener("change", () => applyDeliveryDirection(row));
  applyDeliveryDirection(row);
  deliveriesContainer.appendChild(row);
  return row;
}

function collectTimeline() {
  return [...timelineContainer.querySelectorAll(".timeline-row")]
    .map((row) => normalizeFlowRow({
      id: row.dataset.rowId,
      time: row.querySelector(".flowTime").value,
      kind: row.querySelector(".flowKind").value,
      title: row.querySelector(".flowTitle").value,
      status: row.querySelector(".flowStatus").value,
      note: row.querySelector(".flowNote").value
    }))
    .filter(Boolean)
    .map((r, i) => ({ r, i }))
    .sort((a, b) => (a.r.time ? 0 : 1) - (b.r.time ? 0 : 1) || a.r.time.localeCompare(b.r.time) || a.i - b.i)
    .map(({ r }) => r);
}

/* ---------- 本日の現場の流れの初期値（新しく作る通常作業の日報だけ。dailyFlow.js の DEFAULT_WORKDAY_TIMELINE）----------
   現場作業なし・休工日・雨天作業不可日・事務作業日には入れない。日の状態をそれらに変えたときは、初期値のまま
   （変更していない）の行だけを外して覚えておき、通常作業に戻すと元に戻す（変更した行・自分で足した行は外さない）。 */
const timelineDefaultNote = document.getElementById("timelineDefaultNote");
let stashedDefaultRows = [];

function loadDefaultTimeline() {
  for (const r of defaultWorkdayTimeline()) addTimelineRow({ ...r, isDefault: true });
}

function readTimelineRow(row) {
  return { time: row.querySelector(".flowTime").value, kind: row.querySelector(".flowKind").value, title: row.querySelector(".flowTitle").value, status: row.querySelector(".flowStatus").value, note: row.querySelector(".flowNote").value };
}

function toggleDefaultTimelineForDayStatus() {
  if (form.classList.contains("read-only-form")) return;
  if (dayStatusSelect.value !== "work") {
    const rows = [...timelineContainer.querySelectorAll(".timeline-row")].filter((row) => isUntouchedDefaultFlowRow(readTimelineRow(row)));
    if (!rows.length) return;
    stashedDefaultRows.push(...rows.map((row) => ({ id: row.dataset.rowId, ...readTimelineRow(row), isDefault: true })));
    rows.forEach((row) => row.remove());
    timelineDefaultNote.textContent = `通常作業の基本スケジュール（初期値のまま変更していない${rows.length}行）を外しました。通常作業に戻すと元に戻ります。`;
    timelineDefaultNote.hidden = false;
  } else if (stashedDefaultRows.length) {
    stashedDefaultRows.forEach((r) => addTimelineRow(r));
    stashedDefaultRows = [];
    timelineDefaultNote.hidden = true;
  }
}

// 監督予定・社内連絡（日報の supervisorSchedule。本日の現場の流れとは別。件数の上限なし。前の日報からのコピーはしない）
function addScheduleRow(data = {}) {
  const row = document.createElement("div");
  row.className = "schedule-row";
  row.dataset.rowId = data.id || createId();
  row.innerHTML = `
    <label>開始<input type="time" class="schStart" step="300"></label>
    <label>終了<input type="time" class="schEnd" step="300"></label>
    <label class="full-row">内容<input type="text" class="schTitle" placeholder="例）発注者打合せ"></label>
    <label class="full-row">場所・所在<input type="text" class="schPlace" placeholder="例）○○市役所／本社"></label>
    <label class="full-row">連絡事項<textarea class="schNote" rows="2" placeholder="例）不在中は○○さんへ連絡"></textarea></label>
    <button type="button" class="removeRowBtn secondary-btn">この予定を削除</button>`;
  row.querySelector(".schStart").value = data.start || "";
  row.querySelector(".schEnd").value = data.end || "";
  row.querySelector(".schTitle").value = data.title || "";
  row.querySelector(".schPlace").value = data.place || "";
  row.querySelector(".schNote").value = data.note || "";
  scheduleContainer.appendChild(row);
  return row;
}

function collectSchedule() {
  return sortSchedule([...scheduleContainer.querySelectorAll(".schedule-row")]
    .map((row) => normalizeScheduleRow({
      id: row.dataset.rowId,
      start: row.querySelector(".schStart").value,
      end: row.querySelector(".schEnd").value,
      title: row.querySelector(".schTitle").value,
      place: row.querySelector(".schPlace").value,
      note: row.querySelector(".schNote").value
    }))
    .filter(Boolean));
}

function collectDeliveries() {
  return [...deliveriesContainer.querySelectorAll(".delivery-row")]
    .map((row) => normalizeDeliveryRow({
      id: row.dataset.rowId,
      direction: row.querySelector(".dlvDirection").value,
      time: row.querySelector(".dlvTime").value,
      status: row.querySelector(".dlvStatus").value,
      item: row.querySelector(".dlvItem").value,
      quantity: row.querySelector(".dlvQuantity").value,
      vendor: row.querySelector(".dlvVendor").value,
      vehicle: row.querySelector(".dlvVehicle").value,
      origin: row.querySelector(".dlvOrigin").value,
      destination: row.querySelector(".dlvDestination").value,
      note: row.querySelector(".dlvNote").value
    }))
    .filter(Boolean);
}

function loadFlowAndDeliveries(report = {}) {
  closeDlvPick();
  stashedDefaultRows = [];
  timelineDefaultNote.hidden = true;
  timelineContainer.innerHTML = "";
  deliveriesContainer.innerHTML = "";
  scheduleContainer.innerHTML = "";
  (report.timeline || []).forEach((r) => addTimelineRow(r));
  (report.supervisorSchedule || []).forEach((r) => addScheduleRow(r));
  (report.deliveries || []).forEach((r) => addDeliveryRow(r));
}

addTimelineBtn.addEventListener("click", () => addTimelineRow());
addScheduleBtn.addEventListener("click", () => addScheduleRow().querySelector(".schStart").focus());
addDeliveryBtn.addEventListener("click", () => addDeliveryRow({ direction: "in" }));
addCarryOutBtn.addEventListener("click", () => addDeliveryRow({ direction: "out" }));
for (const container of [timelineContainer, deliveriesContainer, scheduleContainer]) {
  container.addEventListener("click", (e) => {
    const btn = e.target.closest(".removeRowBtn");
    if (!btn) return;
    const row = btn.closest(".timeline-row, .delivery-row, .schedule-row");
    const hasInput = [...row.querySelectorAll("input, textarea")].some((el) => el.value.trim() !== "");
    if (hasInput && !confirm("入力内容が削除されます。この行を削除しますか？")) return;
    row.remove();
  });
}

async function renderPhotoGrid(reportId) {
  const photos = await listPhotosByReport(reportId);
  photoGrid.querySelectorAll("img").forEach((img) => URL.revokeObjectURL(img.src));
  photoGrid.innerHTML = "";
  photos.forEach((photo) => {
    const url = URL.createObjectURL(photo.blob);
    const div = document.createElement("div");
    div.className = "photo-tile";
    div.dataset.photoId = photo.id;
    div.innerHTML = `<img src="${url}" alt="添付写真"><button type="button" class="removePhotoBtn" aria-label="この写真を削除">×</button>`;
    photoGrid.appendChild(div);
  });
}

photoGrid.addEventListener("click", async (e) => {
  const btn = e.target.closest(".removePhotoBtn");
  if (!btn) return;
  const tile = btn.closest(".photo-tile");
  if (!confirm("この写真を削除しますか？")) return;
  await deletePhoto(tile.dataset.photoId);
  await renderPhotoGrid(editingReportId || draftReportId);
});

photoInput.addEventListener("change", async () => {
  const reportId = editingReportId || draftReportId;
  const files = Array.from(photoInput.files);
  for (const file of files) {
    await addPhoto(reportId, currentSiteId, file);
  }
  photoInput.value = "";
  await renderPhotoGrid(reportId);
});

/* ---------- 進捗率（その日の日誌ごとに記録。0〜100の整数・空欄も保存できるが「未入力」と目立たせる）---------- */

/** 入力値を確かめる。空欄は null、正しい値は整数、不正な値は { error } */
function readProgress() {
  if (progressInput.validity.badInput) return { error: "進捗率は数字（0〜100の整数）で入力してください。" };
  const raw = progressInput.value.trim();
  if (raw === "") return { value: null };
  const n = Number(raw);
  if (!Number.isFinite(n) || !Number.isInteger(n) || n < 0 || n > 100) return { error: "進捗率は0〜100の整数（％）で入力してください。" };
  return { value: n };
}

function updateProgressHint() {
  const r = readProgress();
  const prev = previousProgress ? `前回の日誌（${previousProgress.date}）は ${previousProgress.value}%` : "";
  progressInput.classList.toggle("is-missing", !r.error && r.value == null);
  progressInput.classList.toggle("is-invalid", !!r.error);
  progressHint.classList.toggle("is-warn", !!r.error || r.value == null);
  progressHint.textContent = r.error ? r.error : r.value == null ? `進捗率が未入力です${prev ? `（${prev}）` : ""}` : prev;
  progressSlider?.sync();
}
progressInput.addEventListener("input", updateProgressHint);

/** この日より前で、進捗率を入力した一番新しい日誌（参考表示用。値を自動で入れることはしない） */
/**
 * 業者名・工種の入力候補（この現場の過去の日報から、業者名と工種を別々に集める）。
 * 業者と工種は別のもの（1社が複数の工種を、1つの工種を複数の業者が担当する）なので、業者を選んでも工種は自動で入れない。
 */
async function loadCompanySuggestions(siteId) {
  const reports = siteId ? await listReportsBySite(siteId) : [];
  rowSite = siteId ? await getSite(siteId) : null; // 棟・工種の一覧（現場ごと）
  const names = new Set(), trades = new Set();
  for (const r of reports) for (const c of r.companies || []) {
    if ((c.companyName || "").trim()) names.add(c.companyName.trim());
    if ((c.occupation || "").trim()) trades.add(c.occupation.trim());
  }
  const fill = (id, values) => { const el = document.getElementById(id); if (el) el.innerHTML = [...values].map((v) => `<option value="${escapeHtml(v)}"></option>`).join(""); };
  const sorted = (set) => [...set].sort((a, b) => a.localeCompare(b, "ja"));
  fill("companyNameSuggestions", sorted(names));
  // 工種: 現場の一覧（並び順）を先に、その後に過去の日報の工種（一覧と同じ工種は出さない）
  const masterTrades = listMaster(rowSite, "trades").map((t) => t.name);
  fill("occupationSuggestions", [...masterTrades, ...sorted(trades).filter((t) => !matchTrade(rowSite, t))]);
  pastTrades = sorted(trades).filter((t) => !matchTrade(rowSite, t));
  refreshBuildingSelects();
  refreshTradePicks();
  companiesContainer.querySelectorAll(".company-row").forEach(updateTradeAddButton);
}

async function loadPreviousProgress(siteId, date, excludeId) {
  const reports = siteId ? await listReportsBySite(siteId) : [];
  const prev = reports
    .filter((r) => !r.isDeleted && r.id !== excludeId && r.progressPercent != null && r.date && (!date || r.date < date))
    .sort((a, b) => b.date.localeCompare(a.date))[0];
  previousProgress = prev ? { date: prev.date, value: prev.progressPercent } : null;
  updateProgressHint();
}
dateInput.addEventListener("change", () => loadPreviousProgress(currentSiteId, dateInput.value, editingReportId));

const labelOfDayStatus = () => dayStatusSelect.selectedOptions[0]?.textContent || "";

/* ---------- 所長欄の電子印（日報の directorSeal。2026-10-24）----------
   1件の日報に印は1つだけ（押し直しても増えない）。押印・取り消し・位置の変更は画面の中だけで、［保存］で日報に記録する。
   印の名前は、この端末で前に使った名前か、この現場の前の日報の印の名前を初期値にする（推測で押印はしない）。
   職長サイン（業者の行ごとの署名）とは関係しない。 */
const SEAL_NAME_KEY = "kojiNippou.directorSealName";
let sealState = null; // { name, offsetX, offsetY, stampedAt } | null
let sealSaved = null; // 開いたときの値（変更があるかの表示用）

function renderSeal() {
  const W = sealBox.clientWidth || 120, H = sealBox.clientHeight || 104;
  if (sealState) {
    const p = sealPlacement({ left: 0, top: 0, width: W, height: H }, sealState);
    sealImg.src = sealPngDataUrl(sealState.name, 240);
    sealImg.style.cssText = `left:${p.left}px;top:${p.top}px;width:${p.size}px;height:${p.size}px`;
    sealImg.hidden = false;
  } else {
    sealImg.hidden = true;
    sealImg.removeAttribute("src");
  }
  const changed = JSON.stringify(sealState) !== JSON.stringify(sealSaved);
  const at = sealState?.stampedAt ? new Date(sealState.stampedAt) : null;
  const when = at && !Number.isNaN(at.getTime()) ? `（${at.getMonth() + 1}/${at.getDate()} ${String(at.getHours()).padStart(2, "0")}:${String(at.getMinutes()).padStart(2, "0")}）` : "";
  sealStatus.textContent = (sealState ? `押印済み：${sealState.name}${when}` : "未押印") + (changed ? "　※まだ保存していません（［保存］で記録されます）" : "");
  const readOnly = form.classList.contains("read-only-form");
  sealSection.querySelectorAll("button").forEach((b) => { b.disabled = readOnly || (!sealState && (b.id === "directorSealClearBtn" || b.dataset.sealMove)); });
}

async function loadSeal(seal, siteId) {
  sealState = normalizeDirectorSeal(seal);
  sealSaved = sealState ? { ...sealState } : null;
  let name = sealState?.name || "";
  if (!name) {
    try { name = localStorage.getItem(SEAL_NAME_KEY) || ""; } catch { /* 保存できない端末でも動く */ }
  }
  if (!name && siteId) {
    const prev = (await listReportsBySite(siteId)).filter((r) => !r.isDeleted && r.directorSeal?.name).sort((a, b) => String(b.date).localeCompare(String(a.date)))[0];
    name = prev?.directorSeal.name || "";
  }
  sealNameInput.value = name;
  renderSeal();
}

document.getElementById("directorSealStampBtn").addEventListener("click", () => {
  const name = normalizeSealName(sealNameInput.value);
  if (!name) { showMessage("印の名前を入力してください。", true); sealNameInput.focus(); return; }
  sealNameInput.value = name;
  // 押し直しは同じ1つの印の名前を変えるだけ（位置はそのまま。増えない）
  sealState = { name, offsetX: sealState?.offsetX || 0, offsetY: sealState?.offsetY || 0, stampedAt: new Date().toISOString() };
  try { localStorage.setItem(SEAL_NAME_KEY, name); } catch { /* 保存できない端末でも動く */ }
  renderSeal();
});
document.getElementById("directorSealClearBtn").addEventListener("click", () => {
  if (!sealState) return;
  if (!confirm("所長印を取り消しますか？（［保存］で記録されます）")) return;
  sealState = null;
  renderSeal();
});
sealSection.querySelector(".seal-move").addEventListener("click", (e) => {
  const b = e.target.closest("[data-seal-move]");
  if (!b || !sealState) return;
  if (b.dataset.sealMove === "center") { sealState = { ...sealState, offsetX: 0, offsetY: 0 }; renderSeal(); return; }
  const [dx, dy] = b.dataset.sealMove.split(",").map(Number);
  const clamp = (v) => Math.max(-SEAL_OFFSET_LIMIT, Math.min(SEAL_OFFSET_LIMIT, v));
  sealState = { ...sealState, offsetX: clamp(sealState.offsetX + dx * SEAL_OFFSET_STEP), offsetY: clamp(sealState.offsetY + dy * SEAL_OFFSET_STEP) };
  renderSeal();
});

function resetForm() {
  form.reset();
  weatherSelect.querySelectorAll("option[data-extra]").forEach((o) => o.remove());
  companiesContainer.innerHTML = "";
  rowSite = null; // 棟・工種の一覧は、日報の現場を読んだとき（loadCompanySuggestions）に読み直す
  addCompanyRow();
  siteSupervisorsContainer.innerHTML = "";
  loadFlowAndDeliveries({});
  resetPatrolChecklist();
  photoGrid.innerHTML = "";
  recalcWorkerCountTotal();
  loadSeal(null, currentSiteId);
}

/** 閲覧のみロール（および担当外の監督が直接URL遷移した場合）向けに、
 *  入力・保存・削除操作をすべて封じた読み取り専用表示に切り替える。
 *  業者行・巡回点検欄は動的生成される都合上、生成し終えた後に
 *  この関数を呼ぶ前提（addCompanyRow等より後段で実行する）。 */
function applyReadOnlyMode(readOnly) {
  form.classList.toggle("read-only-form", readOnly);
  form.querySelectorAll("input, select, textarea").forEach((el) => {
    el.disabled = readOnly;
  });
  reportSaveBtn.hidden = readOnly;
  if (readOnly) deleteArea.hidden = true;
  cancelBtn.textContent = readOnly ? "一覧に戻る" : "キャンセル";
  progressSlider?.sync();
  renderSeal();
}

/* ---------- 日報カレンダーから開いたとき（簡単に修正・未記入を入力）----------
   既存の日報画面をそのまま使い、よく変える欄・未記入の欄だけを表示する（隠した欄の値は読み込んだまま保存されるので消えない）。
   ・quick（簡単に修正）: 進捗率・天気・日の状態・雨天作業不可日の内容・監督/職員・業者（作業人数・作業時間・作業内容）・
     流れ・搬入搬出・明日の予定・連絡事項・巡回点検。現場作業なし等の日は業者・流れを隠す（搬入・搬出は作業しない日にもありうるので隠さない）。
   ・missing（未記入を入力）: reportMissingDetails の項目がある欄・業者の行だけ。上の一覧から1つずつ移動して入力する。
   保存・キャンセル後は from（calendar=日報カレンダー／check=今日の確認事項）へ戻る。 */
const quickBar = document.getElementById("reportQuickBar");
/* ---------- 過去の搬入・搬出から選択して追加（2026-10-17）----------
   この現場の別の日報（この日報自身・この日付より後の日報・削除済みは除く）の搬入・搬出（report.deliveries）を、日付→日報→行の順に選び、
   入力中の搬入・搬出の末尾に「追加」する（入力中の行は上書き・削除しない）。保存はいつもの保存ボタンで、元の日報は読むだけで変えない。
   コピーする項目は既存の搬入・搬出の項目のまま（区分・時刻・品名・数量・業者・元・先・車両・備考）。id は新しく作り、状況は「予定」に戻す
   （その日の実績ではないため。流れのコピーと同じ）。時刻・数量などは追加後に入力欄で直せる。値の無い項目は空のまま（補わない）。
   同じ内容（id・状況を除く全項目が同じ）の行が入力中にあれば「重複の可能性」と表示し、追加の前に件数を確認する（自動で削除・統合しない）。 */
const dlvPickPanel = document.getElementById("dlvPickPanel");
const DLV_LABEL = { in: "搬入", out: "搬出" };
const DLV_KEY_FIELDS = ["direction", "time", "item", "quantity", "vendor", "origin", "destination", "vehicle", "note"];
const dlvKey = (r) => DLV_KEY_FIELDS.map((f) => String(r?.[f] ?? "")).join("\u0000");
let dlvPick = { dir: "in", months: [], index: 0, byMonth: new Map(), report: null, selected: new Set() };

function closeDlvPick() { if (dlvPickPanel) { dlvPickPanel.hidden = true; dlvPickPanel.innerHTML = ""; } }
const dlvRowsOf = (report, dir) => (report.deliveries || []).map((d) => normalizeDeliveryRow(d)).filter((d) => d && d.direction === dir);

function renderDlvDates() {
  const { dir, months, index, byMonth } = dlvPick;
  const label = DLV_LABEL[dir];
  if (!months.length) {
    dlvPickPanel.innerHTML = `<p class="copy-prev-info">この日付（${escapeHtml(dateInput.value.replace(/-/g, "/"))}）までのほかの日報に、${label}の登録はありません。</p><button type="button" class="secondary-btn" data-dlv-cancel>閉じる</button>`;
    dlvPickPanel.hidden = false;
    return;
  }
  const ym = months[index];
  const [y, m] = ym.split("-").map(Number);
  const reports = byMonth.get(ym);
  const dates = [...new Set(reports.map((r) => r.date))].sort().reverse();
  const items = dates.map((d) => {
    const same = reports.filter((r) => r.date === d).sort((a, b) => String(a.createdAt || "").localeCompare(String(b.createdAt || "")));
    const [, mm, dd] = d.split("-").map(Number);
    const wd = WEEK[new Date(`${d}T00:00:00`).getDay()];
    const btns = same.map((r, i) => {
      const rows = dlvRowsOf(r, dir);
      return `<button type="button" class="secondary-btn" data-dlv-report="${escapeHtml(r.id)}">${same.length > 1 ? `${i + 1}. ` : ""}${label} ${rows.length}件：${escapeHtml(rows.slice(0, 3).map((x) => x.item || "（品名なし）").join("・"))}${rows.length > 3 ? " ほか" : ""}${same.length > 1 ? `／作成 ${escapeHtml(pickWhen(r.createdAt))}` : ""}</button>`;
    }).join("");
    return `<li><p class="copy-pick-date">${mm}/${dd}（${wd}）${same.length > 1 ? `　日報${same.length}件（1件ずつ選んでください）` : ""}</p>${btns}</li>`;
  }).join("");
  dlvPickPanel.innerHTML = `
    <div class="copy-pick-head">
      <button type="button" class="secondary-btn" data-dlv-month="1"${index >= months.length - 1 ? " disabled" : ""}>◀ 前の月</button>
      <b>${y}年${m}月の${label}</b>
      <button type="button" class="secondary-btn" data-dlv-month="-1"${index <= 0 ? " disabled" : ""}>次の月 ▶</button>
    </div>
    <p class="copy-prev-info">この現場の ${escapeHtml(dateInput.value.replace(/-/g, "/"))} までのほかの日報のうち、${label}がある日だけを出しています。日報を押すと、その日の${label}を選べます。</p>
    <ul class="copy-pick-list">${items}</ul>
    <button type="button" class="secondary-btn" data-dlv-cancel>キャンセル</button>`;
  dlvPickPanel.hidden = false;
}

function renderDlvRows() {
  const { dir, report, selected } = dlvPick;
  const label = DLV_LABEL[dir];
  const rows = dlvRowsOf(report, dir);
  const existing = new Set(collectDeliveries().map(dlvKey));
  const [, mm, dd] = report.date.split("-").map(Number);
  const cell = (k, v) => (v ? `<span><small>${k}</small>${escapeHtml(v)}</span>` : "");
  const statusLabel = (v) => DELIVERY_STATUSES.find((s) => s.value === v)?.label || v;
  const list = rows.map((r, i) => `<li class="dlv-pick-item${existing.has(dlvKey(r)) ? " is-dup" : ""}"><label>
      <input type="checkbox" data-dlv-row="${i}"${selected.has(i) ? " checked" : ""}>
      <span class="dlv-pick-main"><b>${escapeHtml(r.time || "時刻なし")}</b> ${escapeHtml(r.item || "（品名なし）")}${r.quantity ? ` ${escapeHtml(r.quantity)}` : ""}</span>
      <span class="dlv-pick-sub">${cell("業者", r.vendor)}${cell(dir === "out" ? "搬出元" : "搬入元", r.origin)}${cell(dir === "out" ? "搬出先" : "搬入先", r.destination)}${cell("車両", r.vehicle)}${cell("備考", r.note)}${cell("元の状況", statusLabel(r.status))}</span>
      ${existing.has(dlvKey(r)) ? `<span class="dlv-pick-dup">⚠ 同じ内容がこの日報にすでにあります（重複の可能性）</span>` : ""}
    </label></li>`).join("");
  dlvPickPanel.innerHTML = `
    <div class="copy-pick-head"><button type="button" class="secondary-btn" data-dlv-back>◀ 日付の選択に戻る</button><b>${mm}/${dd} の${label}（${rows.length}件）</b></div>
    <p class="copy-prev-info">追加する${label}を選んでください。入力中の搬入・搬出は消えません（末尾に追加されます）。状況は「予定」になり、時刻・数量などは追加後に直せます。</p>
    <ul class="dlv-pick-list">${list}</ul>
    <p class="dlv-pick-count">選択 ${selected.size}件／${rows.length}件</p>
    <div class="dlv-pick-actions">
      <button type="button" data-dlv-add${selected.size ? "" : " disabled"}>選択した${label}を追加（${selected.size}件）</button>
      <button type="button" class="secondary-btn" data-dlv-cancel>キャンセル</button>
    </div>`;
  dlvPickPanel.hidden = false;
}

async function openDlvPick(dir) {
  if (!dlvPickPanel.hidden && dlvPick.dir === dir) { closeDlvPick(); return; } // もう一度押すと閉じる
  const formDate = dateInput.value;
  const all = (await listReportsBySite(currentSiteId)).filter((r) => r.siteId === currentSiteId && r.id !== editingReportId && r.date && formDate && r.date <= formDate && dlvRowsOf(r, dir).length);
  const byMonth = new Map();
  for (const r of all) { const ym = r.date.slice(0, 7); if (!byMonth.has(ym)) byMonth.set(ym, []); byMonth.get(ym).push(r); }
  dlvPick = { dir, months: [...byMonth.keys()].sort().reverse(), index: 0, byMonth, report: null, selected: new Set() };
  renderDlvDates();
}

document.querySelectorAll("[data-dlv-pick]").forEach((b) => b.addEventListener("click", () => openDlvPick(b.dataset.dlvPick)));

dlvPickPanel?.addEventListener("change", (e) => {
  const cb = e.target.closest("[data-dlv-row]");
  if (!cb) return;
  const i = Number(cb.dataset.dlvRow);
  if (cb.checked) dlvPick.selected.add(i); else dlvPick.selected.delete(i);
  renderDlvRows();
});

dlvPickPanel?.addEventListener("click", async (e) => {
  if (e.target.closest("[data-dlv-cancel]")) { closeDlvPick(); return; }
  if (e.target.closest("[data-dlv-back]")) { dlvPick.report = null; dlvPick.selected = new Set(); renderDlvDates(); return; }
  const nav = e.target.closest("[data-dlv-month]");
  if (nav) { dlvPick.index = Math.max(0, Math.min(dlvPick.months.length - 1, dlvPick.index + Number(nav.dataset.dlvMonth))); renderDlvDates(); return; }
  const rb = e.target.closest("[data-dlv-report]");
  if (rb) {
    const src = await getReport(rb.dataset.dlvReport);
    if (!src || src.isDeleted || src.siteId !== currentSiteId || src.id === editingReportId) return;
    dlvPick.report = src; dlvPick.selected = new Set();
    renderDlvRows();
    return;
  }
  if (!e.target.closest("[data-dlv-add]")) return;
  const { dir, report, selected } = dlvPick;
  const rows = dlvRowsOf(report, dir).filter((_, i) => selected.has(i));
  if (!rows.length) return;
  const existing = new Set(collectDeliveries().map(dlvKey));
  const dup = rows.filter((r) => existing.has(dlvKey(r))).length;
  const label = DLV_LABEL[dir];
  if (!confirm(`選択した${label} ${rows.length}件を、この日報に追加します（${rows.length}件追加されます）。${dup ? `\nそのうち ${dup}件は同じ内容がこの日報にすでにあります（重複の可能性）。` : ""}\n入力中の搬入・搬出は消えません。よろしいですか？`)) return;
  // 新しい id・状況「予定」で、元とは別の行として追加（元の日報は変えない）
  const added = rows.map((r) => addDeliveryRow({ ...r, id: createId(), status: "plan" }));
  closeDlvPick();
  added.forEach((row) => row.classList.add("is-copied"));
  added[0]?.scrollIntoView({ block: "center" });
  showMessage(`${report.date.replace(/-/g, "/")} の${label}を${added.length}件追加しました。時刻・数量などを確認してから保存してください。`);
});

const quickTitleEl = document.getElementById("reportQuickTitle");
const missingGuideEl = document.getElementById("reportMissingGuide");
const nextMissingBtn = document.getElementById("reportNextMissingBtn");
const showAllBtn = document.getElementById("reportShowAllBtn");
let formMode = { mode: "", from: "", focus: "", cid: "" };
let nextMissingIndex = 0;
const QUICK_HIDDEN_SECTIONS = ["supervisors", "focus", "coordination", "photos", "seal"];
// 現場作業なし・雨天作業不可日などでも搬入・搬出はありうるので、簡単修正でも搬入・搬出の欄は隠さない（業者・流れだけ隠す）
const WORK_ONLY_SECTIONS = ["companies", "timeline"];
const shortDate = (iso) => { const [, m, d] = String(iso || "").split("-").map(Number); return m ? `${m}月${d}日` : ""; };

/** 入力中の内容で、未記入の項目（保存したときにカレンダーが「一部未記入」になる項目）を求める */
function formMissingDetails() {
  const signed = new Set([...companiesContainer.querySelectorAll(".company-row")]
    .filter((row) => row.dataset.existingSignatureId || (row._signaturePad && !row._signaturePad.isEmpty()))
    .map((row) => row.dataset.companyId));
  return reportMissingDetails({
    dayStatus: dayStatusSelect.value,
    progressPercent: readProgress().value,
    companies: collectCompanies(),
    patrolChecklist: collectPatrolChecklist(),
    patrolComment: patrolCommentInput.value
  }, signed);
}

function applyQuickMode(mode) {
  formMode.mode = mode;
  form.classList.toggle("is-quick", !!mode);
  quickBar.hidden = !mode;
  const isWork = dayStatusSelect.value === "work";
  const details = mode === "missing" ? formMissingDetails() : [];
  const keys = new Set(details.map((d) => d.key));
  form.querySelectorAll(".rf-sec[data-qsec]").forEach((sec) => {
    const k = sec.dataset.qsec;
    let hide = false;
    if (mode === "quick") hide = QUICK_HIDDEN_SECTIONS.includes(k) || (!isWork && WORK_ONLY_SECTIONS.includes(k));
    if (mode === "missing") hide = !((k === "companies" && (keys.has("companies") || keys.has("workHours") || keys.has("signature"))) || (k === "patrol" && keys.has("patrol")));
    sec.classList.toggle("q-hide", hide);
  });
  // 未記入を入力: 監督・職員・雨天作業不可日の欄、記入済みの業者の行は隠す（値はそのまま保存される）
  staffFieldsEl.classList.toggle("q-hide", mode === "missing");
  rainFieldsEl.classList.toggle("q-hide", mode === "missing");
  const missingRows = new Set(details.filter((d) => d.companyId).map((d) => d.companyId));
  companiesContainer.querySelectorAll(".company-row").forEach((row) => row.classList.toggle("q-hide", mode === "missing" && keys.size > 0 && !keys.has("companies") && !missingRows.has(row.dataset.companyId)));
  const date = shortDate(dateInput.value);
  quickTitleEl.textContent = mode === "missing" ? `${date}　未記入を入力` : mode === "quick" ? `${date}　簡単に修正（よく変更する項目だけを表示しています）` : "";
  renderMissingGuide();
}

function renderMissingGuide() {
  if (!formMode.mode) return;
  const details = formMissingDetails();
  nextMissingBtn.hidden = !details.length;
  missingGuideEl.innerHTML = details.length
    ? `<p class="report-missing-head">未記入 ${details.length}件（押すとその欄へ移動します）</p><ul>${details.map((d, i) => `<li><button type="button" class="report-missing-item" data-missing="${i}">${escapeHtml(d.label)}</button></li>`).join("")}</ul>`
    : `<p class="report-missing-done">${dayStatusSelect.value === "work" ? "未記入の項目はありません。保存すると「日報あり」になります。" : "この日の状態では、未記入の判定はありません。"}</p>`;
}

/** 未記入の欄へ移動して目立たせる（隠れていれば表示する） */
function goToMissing(item) {
  if (!item) return;
  let el = null;
  let focusEl = null;
  const row = item.companyId ? companiesContainer.querySelector(`.company-row[data-company-id="${CSS.escape(item.companyId)}"]`) : null;
  if (item.key === "progress") { el = progressInput.closest("label"); focusEl = progressInput; }
  else if (item.key === "companies") { el = companiesContainer.querySelector(".company-row") || addCompanyBtn; focusEl = el.querySelector?.(".companyName"); }
  else if (item.key === "workHours" && row) { el = row.querySelector(".work-hours-field"); focusEl = row.querySelector(".workStart"); }
  else if (item.key === "signature" && row) { el = row.querySelector(".foreman-signature-block"); }
  else if (item.key === "patrol") { focusEl = [...patrolChecklistContainer.querySelectorAll("select")].find((x) => !x.value); el = focusEl?.closest(".patrol-item-row") || patrolChecklistContainer; }
  else if (item.key === "rain") { el = rainFieldsEl; focusEl = rainCancelledWorkInput; }
  if (!el) return;
  form.querySelectorAll(".is-target").forEach((x) => x.classList.remove("is-target")); // 前に移動した欄の強調を消す
  for (let p = el; p && p !== form; p = p.parentElement) p.classList?.remove("q-hide");
  el.scrollIntoView({ block: "center" });
  el.classList.add("is-target");
  setTimeout(() => el.classList.remove("is-target"), 2500);
  try { focusEl?.focus({ preventScroll: true }); } catch { /* 古いブラウザ */ }
}

missingGuideEl.addEventListener("click", (e) => {
  const btn = e.target.closest(".report-missing-item");
  if (btn) goToMissing(formMissingDetails()[Number(btn.dataset.missing)]);
});
nextMissingBtn.addEventListener("click", () => {
  const details = formMissingDetails();
  if (!details.length) return;
  goToMissing(details[nextMissingIndex++ % details.length]);
});
showAllBtn.addEventListener("click", () => {
  applyQuickMode("");
  form.querySelectorAll(".q-hide").forEach((el) => el.classList.remove("q-hide"));
});
form.addEventListener("input", () => renderMissingGuide());
form.addEventListener("change", () => renderMissingGuide());
companiesContainer.addEventListener("pointerup", () => setTimeout(renderMissingGuide, 0));

/** 開いたときのモード（カレンダー・今日の確認事項から）。読み取り専用のときは使わない */
function setupFormMode(params) {
  formMode = { mode: "", from: ["calendar", "check"].includes(params.from) ? params.from : "", focus: params.focus || "", cid: params.cid || "" };
  nextMissingIndex = 0;
  const readOnly = form.classList.contains("read-only-form");
  const mode = readOnly ? "" : ["quick", "missing"].includes(params.mode) ? params.mode : "";
  form.querySelectorAll(".q-hide").forEach((el) => el.classList.remove("q-hide"));
  form.querySelectorAll(".is-target").forEach((el) => el.classList.remove("is-target"));
  applyQuickMode(mode);
  reportSaveBtn.textContent = formMode.from === "calendar" ? "保存してカレンダーへ戻る" : "保存";
  if (mode && formMode.focus) {
    const details = formMissingDetails();
    const item = details.find((d) => d.key === formMode.focus && (!formMode.cid || d.companyId === formMode.cid))
      || { key: formMode.focus, companyId: formMode.cid };
    setTimeout(() => goToMissing(item), 0);
  } else if (mode) {
    window.scrollTo(0, 0);
  }
}

/** 保存・キャンセル後に戻る（カレンダー・今日の確認事項から開いたときは、現場詳細の監督管理タブのカレンダーのその日へ） */
let returnToVendors = false; // 業者管理の明細から開いた日報（保存・キャンセルで業者管理へ戻り、集計し直す）

function returnAfterForm(date, saved = false) {
  if (returnToVendors && currentSiteId) { navigate(`/sites/${currentSiteId}/vendors`); return; }
  if (formMode.from && currentSiteId) window.__returnToCalendar = { siteId: currentSiteId, date, scroll: formMode.from === "calendar" };
  // 現場ダッシュボード（現場掲示・A3印刷の元）を、保存した日報（カレンダー等から開いた日報）の日付で表示する。
  // 以前は今日の日付のままで、今日以外の日の日報を保存しても、その日の流れなどがダッシュボード・A3に出なかった
  if (currentSiteId && /^\d{4}-\d{2}-\d{2}$/.test(date || "") && (saved || formMode.from)) window.__dashboardDate = { siteId: currentSiteId, date };
  navigate(currentSiteId ? `/sites/${currentSiteId}` : "/sites");
}

export async function initReportFormViewNew(params) {
  currentSiteId = params.id;
  returnToVendors = false;
  const site = await getSite(currentSiteId);
  if (!site || !canAccessSite(site)) {
    showMessage("この現場の日報を作成する権限がありません。", true);
    navigate("/sites");
    return;
  }
  if (site.completedAt) {
    showMessage("工事完了済みの現場には日報を追加できません。", true);
    navigate(`/sites/${currentSiteId}`);
    return;
  }
  outputPanel.hidden = true;
  showView("view-report-form");
  editingReportId = null;
  draftReportId = createId();
  titleEl.textContent = "日報を作成";
  deleteArea.hidden = true; // 保存前の新規の日報には削除は無い
  goToReportOutputBtn.hidden = true; // 保存前（帳票出力対象になる日報がまだ存在しない）
  resetForm();
  // 一覧の「未入力（日報のない日）」から来た場合はその日付を初期値にする
  // 初期値は端末の日付（toISOString()はUTCのため、日本時間0〜9時に前日になっていた）
  const now = new Date();
  const localToday = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
  dateInput.value = /^\d{4}-\d{2}-\d{2}$/.test(params.date || "") ? params.date : localToday;
  progressInput.value = "";
  dayStatusSelect.value = "work";
  updateDayStatusHint();
  loadDefaultTimeline(); // 新規の通常作業の日報: 本日の現場の流れの基本スケジュール（変更・削除・追加できる）
  setupNewReportPatrolDefaults(); // 新規の通常作業の日報: 巡回点検の全項目を初期値「良」
  await loadPreviousProgress(currentSiteId, dateInput.value, null);
  await loadCompanySuggestions(currentSiteId);
  await renderPhotoGrid(draftReportId);
  applyReadOnlyMode(false); // このルートには編集権限があるユーザーしか到達しない
  setupFormMode({ from: params.from });
  await setupCopyFromPrevious();
  focusRequestedSection();
}

/* ---------- 前の日報から作成（新規の日報だけ。2026-10-06）----------
   この日付より前で一番新しい日報（前日に日報が無ければ、その前の日報。日付を画面に出す）の「継続する情報」だけを、
   新しい日報の入力欄に入れる（保存はいつもの保存ボタン。元の日報は読むだけで変えない）。
   コピーする: 業者名・工種・作業内容・安全注意事項・使用機械（業者の行ごと。行は新しいidで作るので署名は結び付かない）、
     連絡事項、本日の現場の流れ（時刻・種別・内容だけ。状態は「予定」に戻し、メモは入れない。前の日報に流れが無ければ初期値のまま）。
   コピーしない（その日の実績・その日固有）: 日付・日の状態・予定/実績人数・作業時間・請求人工・職長名・署名・写真・天気・気温・
     進捗率・巡回点検・搬入搬出・監督/職員・雨天の記録・明日の予定・重点指示・作業間の連絡調整・KY。
   同じ日に日報が複数あるときは、どれをコピーするかを選んでもらう（自動で選ばない・まとめない）。 */
const copyPrevArea = document.getElementById("copyPrevArea");
const copyPrevBtn = document.getElementById("copyPrevBtn");
const copyPrevInfo = document.getElementById("copyPrevInfo");
const copyPrevChoices = document.getElementById("copyPrevChoices");
const copyPrevNotice = document.getElementById("copyPrevNotice");
const copyPickBtn = document.getElementById("copyPickBtn");
const copyPickPanel = document.getElementById("copyPickPanel");
let copySource = null; // { date, keys: Set<"業者\u0000工種">, contents: Set<作業内容> } 保存のメッセージで前の日報との違いを出す

async function previousReportsFor(date) {
  const all = (await listReportsBySite(currentSiteId)).filter((r) => r.date && date && r.date < date);
  if (!all.length) return { date: "", reports: [] };
  const latest = all.map((r) => r.date).sort().pop();
  return { date: latest, reports: all.filter((r) => r.date === latest).sort((a, b) => String(a.createdAt || "").localeCompare(String(b.createdAt || ""))) };
}

async function setupCopyFromPrevious() {
  copySource = null;
  copyPrevChoices.hidden = true;
  copyPrevChoices.innerHTML = "";
  copyPrevNotice.hidden = true;
  copyPickPanel.hidden = true;
  copyPickPanel.innerHTML = "";
  copyPrevArea.hidden = !!editingReportId;
  if (editingReportId) return;
  const prev = await previousReportsFor(dateInput.value);
  copyPrevBtn.disabled = !prev.reports.length;
  copyPickBtn.disabled = !prev.reports.length;
  copyPrevInfo.textContent = prev.reports.length
    ? `${prev.date.replace(/-/g, "/")} の日報${prev.reports.length > 1 ? `（${prev.reports.length}件。押すと選べます）` : ""}の業者・工種・作業内容・安全注意事項・連絡事項・流れを入れます（人数・作業時間・天気・進捗率・巡回点検・搬入搬出・署名・請求人工は入れません）`
    : "この日付より前の日報がありません。";
}
dateInput.addEventListener("change", () => { if (!editingReportId) setupCopyFromPrevious(); });

function applyCopyFrom(src) {
  // 業者の行（新しい行・新しいid。値は文字列として写すので元の日報とは何も共有しない）
  for (const row of companiesContainer.querySelectorAll(".company-row")) row._signaturePad?.destroy?.();
  companiesContainer.innerHTML = "";
  const cs = (src.companies || []).filter((c) => (c.companyName || "").trim() || (c.occupation || "").trim());
  for (const c of cs) {
    const row = addCompanyRow({ buildingId: String(c.buildingId || ""), buildingName: String(c.buildingName || ""), companyName: String(c.companyName || ""), occupation: String(c.occupation || ""), workContent: String(c.workContent || ""), safetyNotes: String(c.safetyNotes || ""), machinery: String(c.machinery || "") });
    row.classList.add("is-copied");
  }
  if (!cs.length) addCompanyRow();
  recalcWorkerCountTotal();
  remarksInput.value = String(src.remarks || "");
  // 流れ: 前の日報に流れがあれば、時刻・種別・内容だけを「予定」として入れ直す（無ければ今の初期値のまま）
  const flows = (src.timeline || []).filter((f) => f && (f.time || f.title));
  if (flows.length && dayStatusSelect.value === "work") {
    timelineContainer.innerHTML = "";
    stashedDefaultRows = [];
    for (const f of flows) addTimelineRow({ time: String(f.time || ""), kind: String(f.kind || "work"), title: String(f.title || ""), status: "plan" });
  }
  copyPickPanel.hidden = true;
  copySource = { date: src.date, keys: new Set(cs.map((c) => `${String(c.companyName || "").trim()}\u0000${String(c.occupation || "").trim()}`)) };
  copyPrevChoices.hidden = true;
  copyPrevNotice.textContent = `${src.date.replace(/-/g, "/")} の日報からコピーしました（業者${cs.length}行・連絡事項${flows.length ? `・流れ${flows.length}件` : ""}）。人数・作業時間・天気・進捗率・巡回点検・搬入搬出・署名・請求人工は今日の分を入力してください。業者の行は追加・削除・編集できます。`;
  copyPrevNotice.hidden = false;
  renderMissingGuide();
}

copyPrevBtn.addEventListener("click", async () => {
  const prev = await previousReportsFor(dateInput.value);
  if (!prev.reports.length) return;
  const hasInput = [...companiesContainer.querySelectorAll(".company-row")].some((row) => [".companyName", ".occupation", ".workContent"].some((sel) => row.querySelector(sel).value.trim()) || (row._signaturePad && !row._signaturePad.isEmpty())) || remarksInput.value.trim();
  if (hasInput && !confirm("入力中の業者・連絡事項・流れを、前の日報の内容に置き換えます（入力中の署名も消えます）。よろしいですか？")) return;
  if (prev.reports.length === 1) { applyCopyFrom(prev.reports[0]); return; }
  // 同じ日に複数の日報: どれをコピーするか選ぶ
  const when = (iso) => (iso ? new Date(iso).toLocaleString("ja-JP", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" }) : "不明");
  copyPrevChoices.innerHTML = `<p class="copy-prev-info">${prev.date.replace(/-/g, "/")} の日報が${prev.reports.length}件あります。コピーする日報を選んでください。</p>` + prev.reports.map((r, i) => {
    const names = [...new Set((r.companies || []).map((c) => (c.companyName || "").trim()).filter(Boolean))];
    return `<button type="button" class="secondary-btn" data-copy-from="${escapeHtml(r.id)}">${i + 1}. 業者 ${escapeHtml(names.join("・") || "なし")}／作成 ${escapeHtml(when(r.createdAt))}</button>`;
  }).join("");
  copyPrevChoices.hidden = false;
});
copyPrevChoices.addEventListener("click", async (e) => {
  const b = e.target.closest("[data-copy-from]");
  if (!b) return;
  const src = await getReport(b.dataset.copyFrom);
  if (src && !src.isDeleted) applyCopyFrom(src);
});

/* ---------- 別の日報を選択（コピー元を自分で選ぶ。2026-10-06）----------
   作成する日付より前の日報だけを、月ごとに並べる（［◀ 前の月］［次の月 ▶］で、保存されているどの月までもさかのぼれる。日数の制限なし）。
   日報の無い日は並ばないので選べない。同じ日に複数あれば1件ずつ別のボタンにする（自動で選ばない・まとめない）。
   選んだ日報からのコピーは「📋 前の日報から作成」と同じ applyCopyFrom（コピーする・しない項目は同じ）。 */
let pickState = { months: [], index: 0, byMonth: new Map() };
const WEEK = ["日", "月", "火", "水", "木", "金", "土"];
const pickWhen = (iso) => (iso ? new Date(iso).toLocaleString("ja-JP", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" }) : "不明");

function renderPickPanel() {
  const { months, index, byMonth } = pickState;
  const ym = months[index];
  const [y, m] = ym.split("-").map(Number);
  const reports = byMonth.get(ym);
  const dates = [...new Set(reports.map((r) => r.date))].sort().reverse();
  const items = dates.map((d) => {
    const same = reports.filter((r) => r.date === d).sort((a, b) => String(a.createdAt || "").localeCompare(String(b.createdAt || "")));
    const [, mm, dd] = d.split("-").map(Number);
    const wd = WEEK[new Date(`${d}T00:00:00`).getDay()];
    const btns = same.map((r, i) => {
      const names = [...new Set((r.companies || []).map((c) => (c.companyName || "").trim()).filter(Boolean))];
      return `<button type="button" class="secondary-btn" data-pick-from="${escapeHtml(r.id)}">${same.length > 1 ? `${i + 1}. ` : ""}${escapeHtml(dayLabelOf(DAY_STATUSES, dayStatusOf(r)))}／業者 ${escapeHtml(names.join("・") || "なし")}${same.length > 1 ? `／作成 ${escapeHtml(pickWhen(r.createdAt))}` : ""}</button>`;
    }).join("");
    return `<li><p class="copy-pick-date">${mm}/${dd}（${wd}）${same.length > 1 ? `　日報${same.length}件（1件ずつ選んでください）` : ""}</p>${btns}</li>`;
  }).join("");
  copyPickPanel.innerHTML = `
    <div class="copy-pick-head">
      <button type="button" class="secondary-btn" data-pick-month="1"${index >= months.length - 1 ? " disabled" : ""}>◀ 前の月</button>
      <b>${y}年${m}月の日報</b>
      <button type="button" class="secondary-btn" data-pick-month="-1"${index <= 0 ? " disabled" : ""}>次の月 ▶</button>
    </div>
    <p class="copy-prev-info">${dateInput.value.replace(/-/g, "/")} より前の日報だけを出しています（日報の無い日は選べません）。コピーする日報を押してください。</p>
    <ul class="copy-pick-list">${items}</ul>`;
  copyPickPanel.hidden = false;
}

copyPickBtn.addEventListener("click", async () => {
  if (!copyPickPanel.hidden) { copyPickPanel.hidden = true; return; } // もう一度押すと閉じる
  const all = (await listReportsBySite(currentSiteId)).filter((r) => r.date && dateInput.value && r.date < dateInput.value);
  if (!all.length) return;
  const byMonth = new Map();
  for (const r of all) { const ym = r.date.slice(0, 7); if (!byMonth.has(ym)) byMonth.set(ym, []); byMonth.get(ym).push(r); }
  pickState = { months: [...byMonth.keys()].sort().reverse(), index: 0, byMonth }; // 0 = 一番新しい月
  copyPrevChoices.hidden = true;
  renderPickPanel();
});

copyPickPanel.addEventListener("click", async (e) => {
  const nav = e.target.closest("[data-pick-month]");
  if (nav) { pickState.index = Math.max(0, Math.min(pickState.months.length - 1, pickState.index + Number(nav.dataset.pickMonth))); renderPickPanel(); return; }
  const b = e.target.closest("[data-pick-from]");
  if (!b) return;
  const hasInput = [...companiesContainer.querySelectorAll(".company-row")].some((row) => [".companyName", ".occupation", ".workContent"].some((sel) => row.querySelector(sel).value.trim()) || (row._signaturePad && !row._signaturePad.isEmpty())) || remarksInput.value.trim();
  if (hasInput && !confirm("入力中の業者・連絡事項・流れを、選んだ日報の内容に置き換えます（入力中の署名も消えます）。よろしいですか？")) return;
  const src = await getReport(b.dataset.pickFrom);
  if (src && !src.isDeleted && src.date < dateInput.value) applyCopyFrom(src);
});

/** 保存のメッセージ用: 前の日報との違い（業者×工種の 継続・追加・削除） */
function copyDiffNote(companies) {
  if (!copySource) return "";
  const now = new Set(companies.filter((c) => c.companyName || c.occupation).map((c) => `${c.companyName}\u0000${c.occupation}`));
  const kept = [...now].filter((k) => copySource.keys.has(k)).length;
  const added = [...now].filter((k) => !copySource.keys.has(k)).length;
  const removed = [...copySource.keys].filter((k) => !now.has(k)).length;
  return `。前の日報（${copySource.date.replace(/-/g, "/")}）から: 業者の行 継続${kept}・追加${added}・削除${removed}`;
}

export async function initReportFormViewEdit(params) {
  currentSiteId = params.id;
  const site = await getSite(currentSiteId);
  if (!site || !canAccessSite(site)) {
    showMessage("この現場の日報を閲覧する権限がありません。", true);
    navigate("/sites");
    return;
  }
  const report = await getReport(params.reportId);
  if (!report || report.isDeleted) {
    showMessage(report ? "この日報は削除されています。" : "日報が見つかりませんでした。", true);
    navigate(`/sites/${currentSiteId}`);
    return;
  }
  showView("view-report-form");
  editingReportId = report.id;
  draftReportId = null;
  titleEl.textContent = report.finalizedAt ? "日報（確定済み・閲覧のみ）" : "日報を編集";
  // 削除は、編集できる日報（確定済みでない・工事完了の現場でない）だけ。表示は applyReadOnlyMode の後で決める
  deleteArea.hidden = true;
  goToReportOutputBtn.hidden = false;

  form.reset();
  dateInput.value = report.date || "";
  // 天気は保存された値のまま（未選択 "" を「晴れ」に変えない。選択肢に無い値は選択肢を足して残す）
  weatherSelect.querySelectorAll("option[data-extra]").forEach((o) => o.remove());
  const weather = report.weather ?? "晴れ";
  if (weather && ![...weatherSelect.options].some((o) => o.value === weather)) {
    const opt = new Option(weather, weather);
    opt.dataset.extra = "1";
    weatherSelect.add(opt);
  }
  weatherSelect.value = weather;
  temperatureInput.value = report.temperature || "";
  progressInput.value = report.progressPercent ?? "";
  dayStatusSelect.value = ["nowork", "office", "holiday", "rain"].includes(report.dayStatus) ? report.dayStatus : "work";
  rainCancelledWorkInput.value = report.rainCancelledWork || "";
  rainReasonInput.value = report.rainReason || "";
  staffCountInput.value = report.staffCount ?? "";
  staffWorkInput.value = report.staffWork || "";
  updateDayStatusHint();
  tomorrowPlanInput.value = report.tomorrowPlan || "";
  remarksInput.value = report.remarks || "";
  focusInstructionsInput.value = report.focusInstructions || "";
  workCoordinationInput.value = report.workCoordination || "";
  siteSupervisorsContainer.innerHTML = "";
  (report.siteSupervisorNames || []).forEach((name) => addSiteSupervisorRow(name));
  patrolInspectorNameInput.value = report.patrolInspectorName || "";
  patrolCommentInput.value = report.patrolComment || "";
  loadPatrolChecklist(report.patrolChecklist);
  loadFlowAndDeliveries(report);
  await loadSeal(report.directorSeal, report.siteId);
  await loadPreviousProgress(report.siteId, report.date, report.id);
  await loadCompanySuggestions(report.siteId);

  companiesContainer.innerHTML = "";
  const signatures = await listSignaturesByReport(report.id);
  const signatureByCompanyId = new Map(
    signatures.filter((s) => s.role === "foreman" && s.companyId).map((s) => [s.companyId, s])
  );
  if (report.companies && report.companies.length) {
    for (const c of report.companies) {
      const row = addCompanyRow(c);
      const signature = signatureByCompanyId.get(c.companyId);
      if (signature) await loadSignatureIntoRow(row, signature);
    }
  } else {
    addCompanyRow();
  }
  recalcWorkerCountTotal();

  await renderPhotoGrid(report.id);
  applyReadOnlyMode(!hasPermission("editReports") || !!report.finalizedAt);
  deleteArea.hidden = !hasPermission("editReports") || !!report.finalizedAt || !!site.completedAt;
  copyPrevArea.hidden = true; // 前の日報からの作成は新規の日報だけ
  copySource = null;
  renderOutputPanel(report);
  setupFormMode(params);
  focusRequestedSection();
  returnToVendors = params.from === "vendors";
  highlightCompanyRows(params.hl);
}

/** 業者管理の明細から開いたとき、該当の業者の行（companyId）を目立たせ、最初の行へ移動する */
function highlightCompanyRows(hl) {
  companiesContainer.querySelectorAll(".company-row.is-line-highlight").forEach((r) => r.classList.remove("is-line-highlight"));
  const ids = String(hl || "").split(",").filter(Boolean);
  if (!ids.length) return;
  const rows = [...companiesContainer.querySelectorAll(".company-row")].filter((r) => ids.includes(r.dataset.companyId));
  rows.forEach((r) => r.classList.add("is-line-highlight"));
  rows[0]?.scrollIntoView({ block: "center" });
}

/** 現場ダッシュボードの「🚚搬入」「👷業者」から開いたときは、その欄まで移動する（搬入は空なら1行追加） */
function focusRequestedSection() {
  const focus = window.__reportFormFocus;
  window.__reportFormFocus = null;
  if (!focus) return;
  if (focus === "deliveries" && !deliveriesContainer.querySelector(".delivery-row") && !form.classList.contains("read-only-form")) addDeliveryRow();
  const target = document.getElementById(focus === "deliveries" ? "deliveriesHeading" : "companiesHeading");
  target?.scrollIntoView({ block: "start" });
}

// ================= 出力・印刷・再印刷 =================

const fmtDateTime = (iso) => (iso ? new Date(iso).toLocaleString("ja-JP") : "なし");

function renderOutputPanel(report) {
  outputPanel.hidden = false;
  const status = getPrintStatus(report);
  const parts = [
    `印刷状態: <strong>${PRINT_STATUS_LABELS[status]}</strong>${report.printCount > 1 ? `（${report.printCount}回）` : ""}`,
    `最終印刷: ${escapeHtml(fmtDateTime(report.lastPrintedAt))}`,
    `最終出力: ${escapeHtml(fmtDateTime(report.lastOutputAt))}${report.lastOutputFormat ? `（${report.lastOutputFormat === "excel" ? "Excel" : "PDF"}）` : ""}`,
    `確認: ${report.confirmedAt ? `確認済み（${escapeHtml(fmtDateTime(report.confirmedAt))}）` : "未確認"}`
  ];
  if (report.finalizedAt) parts.push("工事完了により確定済み（修正不可・再出力は可能）");
  if (isEditedAfterPrint(report)) parts.push(`<span class="status-badge status-warning">印刷後に内容が修正されています（紙が古い内容の可能性。再印刷を検討してください）</span>`);
  outputStatusEl.innerHTML = parts.join("　／　");
  // ボタン名で役割を分ける（2026-11-28）: PDF は［工事日報PDFを出力］、紙は［紙に印刷］／［紙に再印刷］
  reportPrintBtn.textContent = status === "unprinted" ? "紙に印刷" : "紙に再印刷";
  reportConfirmBtn.textContent = report.confirmedAt ? "確認済みを解除" : "内容を確認済みにする";
  reportConfirmBtn.hidden = !hasPermission("editReports");
}

async function refreshOutputPanel() {
  renderOutputPanel(await getReport(editingReportId));
}

reportExcelBtn.addEventListener("click", async () => {
  reportExcelBtn.disabled = true;
  try {
    // 帳票に書けない内容（入りきらない作業行など）があれば、ダウンロードの前に確認する（2026-11-01）
    const r = await exportReportExcel(editingReportId, { beforeDownload: (w) => confirmOutputWarnings(w, "Excelを出力") });
    if (r.cancelled) { showMessage("Excelの出力をやめました（帳票に書けない内容があるため）。", true); return; }
    // 出力後の注意（累計だけの業種・搬入の「ほか n件」など、ダウンロード前には確認しないものも含めて全部）。長めに表示する
    const warn = r.warnings.length ? ` ／ 注意: ${r.warnings.join(" ")}` : "";
    showMessage(`Excelを出力しました（${r.filename}）${r.usedCompanyTemplate ? "" : " ／ 注意: 会社指定様式が見つからないため汎用フォーマットで出力しました（テンプレート管理で標準テンプレートを登録してください）"}${warn}`, !r.usedCompanyTemplate || !!warn, warn ? 12000 : 3000);
    await refreshOutputPanel();
  } catch (err) {
    showMessage(`Excel出力に失敗しました: ${err.message}`, true);
  } finally {
    reportExcelBtn.disabled = false;
  }
});

async function openPrint(mode) {
  const reportId = editingReportId;
  let built;
  try {
    built = await buildReportPrintHtml(reportId);
  } catch (err) {
    showMessage(`印刷用データの作成に失敗しました: ${err.message}`, true);
    return;
  }
  const report = await getReport(reportId);
  openReportPrintDialog({
    html: built.html,
    mode,
    title: `${mode === "pdf" ? "PDF出力" : mode === "reprint" ? "再印刷" : "印刷"}（${report.date || "日付未設定"}）`,
    note: built.usedCompanyTemplate ? `会社指定様式「${built.company.templateName}」のレイアウトで出力します。` : "会社指定様式が見つからないため、アプリ独自のレイアウトで出力します。",
    warnings: built.warnings, // 帳票に書けない内容（入りきらない作業行など）をダイアログの上に出す
    // 会社指定様式のときは、1日報1ページのPDF（A3）も作れる（iPadの印刷画面で2ページになる場合のため）
    onePagePdfName: built.usedCompanyTemplate ? `工事日報_${(await getSite(report.siteId).catch(() => null))?.name || "現場"}_${report.date || "日付未設定"}` : null,
    onPrinted: async () => {
      const updated = await recordReportOutput(reportId, "print");
      showMessage(`${PRINT_STATUS_LABELS[getPrintStatus(updated)]}として記録しました。`);
      await refreshOutputPanel();
    },
    onPdfOpened: async () => {
      await recordReportOutput(reportId, "pdf");
      await refreshOutputPanel();
    }
  });
}

reportPdfBtn.addEventListener("click", () => withBusy(reportPdfBtn, "工事日報PDFを準備しています…", () => openPrint("pdf")));
reportPrintBtn.addEventListener("click", () => withBusy(reportPrintBtn, "印刷用データを作成しています…", async () => {
  const report = await getReport(editingReportId);
  await openPrint(getPrintStatus(report) === "unprinted" ? "print" : "reprint");
}));

reportConfirmBtn.addEventListener("click", async () => {
  const report = await getReport(editingReportId);
  await setReportConfirmed(editingReportId, !report.confirmedAt);
  showMessage(report.confirmedAt ? "確認済みを解除しました。" : "確認済みにしました。");
  await refreshOutputPanel();
});

function addSiteSupervisorRow(name = "") {
  const row = document.createElement("div");
  row.className = "site-supervisor-row";
  row.innerHTML = `
    <input type="text" class="siteSupervisorNameInput" placeholder="例）山田太郎">
    <button type="button" class="removeSiteSupervisorBtn">削除</button>
  `;
  row.querySelector(".siteSupervisorNameInput").value = name;
  siteSupervisorsContainer.appendChild(row);
  return row;
}

function collectSiteSupervisorNames() {
  const names = [];
  siteSupervisorsContainer.querySelectorAll(".siteSupervisorNameInput").forEach((input) => {
    const value = input.value.trim();
    if (value) names.push(value);
  });
  return names;
}

addSiteSupervisorBtn.addEventListener("click", () => addSiteSupervisorRow());
siteSupervisorsContainer.addEventListener("click", (e) => {
  const removeBtn = e.target.closest(".removeSiteSupervisorBtn");
  if (!removeBtn) return;
  removeBtn.closest(".site-supervisor-row").remove();
});

function collectCompanies() {
  const companies = [];
  companiesContainer.querySelectorAll(".company-row").forEach((row) => {
    let plannedWorkerCount = row.querySelector(".plannedWorkerCount").value.trim();
    if (plannedWorkerCount !== "" && Number(plannedWorkerCount) < 0) plannedWorkerCount = "";
    let actualWorkerCount = row.querySelector(".actualWorkerCount").value.trim();
    if (actualWorkerCount !== "" && Number(actualWorkerCount) < 0) actualWorkerCount = "";
    const occupation = row.querySelector(".occupation").value.trim();
    companies.push({
      companyId: row.dataset.companyId,
      // 棟（2026-11-01。任意）: 現場の一覧の id と、保存した時点の名前。未設定は ""（推測で入れない）
      buildingId: row.dataset.buildingId || "",
      buildingName: row.dataset.buildingId ? row.dataset.buildingName || "" : "",
      companyName: row.querySelector(".companyName").value.trim(),
      occupation,
      // 工種の一覧の id（参考。表記ゆれをそろえて一致したときだけ）。集計・帳票は従来どおり工種の名前（occupation）で行う
      tradeId: matchTrade(rowSite, occupation)?.id || "",
      plannedWorkerCount,
      actualWorkerCount,
      machinery: row.querySelector(".machinery").value.trim(),
      // 請求人工（請求・見積・提出用。利用者の入力だけ）。未入力は ""。稼働人数・人工・作業時間からは計算しない。
      // ダッシュボード・03-2には使わない（人工は稼働人数から1人＝1人工で数える）
      // 決まりに合う値は数の形にそろえる。前から保存されている値を変えていない行は、そのまま残す
      billingManDays: row.querySelector(".billingManDays").value.trim() === (row.querySelector(".billingManDays").dataset.orig ?? "") ? (row.querySelector(".billingManDays").dataset.orig ?? "") : (parseBillingInput(row.querySelector(".billingManDays").value)?.value ?? row.querySelector(".billingManDays").value.trim()),
      workHours: row.querySelector(".workHours").value.trim(),
      workContent: row.querySelector(".workContent").value.trim(),
      safetyNotes: row.querySelector(".safetyNotes").value.trim(),
      foremanName: row.querySelector(".foremanName").value.trim()
    });
  });
  return companies;
}

form.addEventListener("submit", async (e) => {
  e.preventDefault();
  if (!dateInput.value) {
    showMessage("日付を入力してください。", true);
    dateInput.focus();
    return;
  }

  const progress = readProgress();
  if (progress.error) {
    showMessage(progress.error, true);
    progressInput.focus();
    return;
  }

  // 請求人工（任意）は0以上の数字だけ
  // 請求人工は請求人工入力の画面・保存処理と同じ決まり（billingValue.js）。誤りは別の数に変えずに保存を止める
  const badManDays = [...companiesContainer.querySelectorAll(".billingManDays")].find((el) => el.validity.badInput || (el.value.trim() !== (el.dataset.orig ?? "") && !parseBillingInput(el.value)));
  if (badManDays) {
    showMessage(BILLING_INPUT_RULE, true);
    badManDays.focus();
    return;
  }
  // 雨天作業不可日は「中止となった予定作業」が必須（後から役所等に説明できる記録にするため）
  if (dayStatusSelect.value === "rain" && !rainCancelledWorkInput.value.trim()) {
    showMessage("雨天作業不可日は「中止となった予定作業」を入力してください。", true);
    rainCancelledWorkInput.focus();
    return;
  }
  // 監督・職員の稼働人数は0以上の整数（空欄＝未入力）
  const staffRaw = staffCountInput.value.trim();
  if (dayStatusSelect.value !== "holiday" && (staffCountInput.validity.badInput || (staffRaw !== "" && !/^\d+$/.test(staffRaw)))) {
    showMessage("監督・職員の稼働人数は0以上の整数で入力してください（分からない場合は空欄のままにしてください）。", true);
    staffCountInput.focus();
    return;
  }

  let workerCountTotal = workerCountTotalInput.value.trim();
  if (workerCountTotal !== "" && Number(workerCountTotal) < 0) workerCountTotal = "";

  const fields = {
    siteId: currentSiteId,
    date: dateInput.value,
    weather: weatherSelect.value,
    temperature: temperatureInput.value.trim(),
    progressPercent: progress.value,
    dayStatus: dayStatusSelect.value,
    // 雨天作業不可日の記録・監督/職員の稼働（休工日でも保存済みの値は消さない。数えるときに0人として扱う）
    rainCancelledWork: rainCancelledWorkInput.value.trim(),
    rainReason: rainReasonInput.value.trim(),
    staffCount: staffCountInput.value.trim() === "" ? null : Number(staffCountInput.value),
    staffWork: staffWorkInput.value.trim(),
    workerCountTotal,
    companies: collectCompanies(),
    tomorrowPlan: tomorrowPlanInput.value.trim(),
    remarks: remarksInput.value.trim(),
    focusInstructions: focusInstructionsInput.value.trim(),
    workCoordination: workCoordinationInput.value.trim(),
    siteSupervisorNames: collectSiteSupervisorNames(),
    patrolInspectorName: patrolInspectorNameInput.value.trim(),
    patrolChecklist: collectPatrolChecklist(),
    patrolComment: patrolCommentInput.value.trim(),
    timeline: collectTimeline(),
    supervisorSchedule: collectSchedule(),
    deliveries: collectDeliveries(),
    directorSeal: sealState
  };

  let report;
  try {
    if (editingReportId) {
      report = await updateReport(editingReportId, fields);
    } else {
      fields.id = draftReportId;
      report = await createReport(fields);
    }
  } catch (err) {
    showMessage(err.message, true);
    return;
  }

  for (const row of companiesContainer.querySelectorAll(".company-row")) {
    const pad = row._signaturePad;
    if (!pad || pad.isEmpty()) continue;
    const blob = await pad.toBlob(); // 画像はトランザクションの前に作る
    // 古い署名の削除・新しい署名の保存・変更履歴を1つのトランザクションで（途中で失敗しても古い署名は残る）
    try {
      await saveSignature({ reportId: report.id, companyId: row.dataset.companyId, blob, replaceId: row.dataset.existingSignatureId || null });
    } catch (err) {
      showMessage(`日報は保存しましたが、職長サインを保存できませんでした（前のサインはそのまま残っています）: ${err.message}`, true);
      return;
    }
  }

  const left = formMissingDetails();
  const stateNote = formMode.from ? `。カレンダーの表示: ${dayStatusSelect.value !== "work" ? labelOfDayStatus() : left.length ? `一部未記入（残り: ${left.map((d) => d.label).join("・")}）` : "日報あり"}` : "";
  showMessage(`保存しました（${report.date}）${progress.value == null ? "。進捗率が未入力です（日誌を開いて入力できます）" : ""}${editingReportId ? "" : copyDiffNote(fields.companies)}${stateNote}`);
  returnAfterForm(report.date, true);
});

cancelBtn.addEventListener("click", async () => {
  const isReadOnly = form.classList.contains("read-only-form");
  if (!isReadOnly && !confirm("入力内容を破棄しますか？")) return;
  if (draftReportId && !editingReportId) {
    // 保存前に添付した写真は孤立するため削除する
    const photos = await listPhotosByReport(draftReportId);
    for (const p of photos) await deletePhoto(p.id);
  }
  returnAfterForm(dateInput.value);
});

backBtn.addEventListener("click", () => cancelBtn.click());

goToReportOutputBtn.addEventListener("click", () => {
  navigate(`/report-output?siteId=${currentSiteId}&reportId=${editingReportId}`);
});

/* ---------- 日報の削除（この日報1件だけ。reports.js の deleteReportWithAttachments）----------
   すぐには削除せず、確認ダイアログで日付・内容・同じ日の日報の件数・一緒に削除する写真と職長サインを見せる。
   削除したら日報カレンダー（その日の月）へ戻る。 */
const deleteDialog = document.getElementById("reportDeleteDialog");
const deleteSummaryEl = document.getElementById("reportDeleteSummary");
const deleteSameDayEl = document.getElementById("reportDeleteSameDay");
const deleteConfirmBtn = document.getElementById("reportDeleteConfirmBtn");
const fmtWhen = (iso) => (iso ? new Date(iso).toLocaleString("ja-JP", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" }) : "不明");

deleteBtn.addEventListener("click", async () => {
  if (!editingReportId) return;
  const report = await getReport(editingReportId);
  if (!report || report.isDeleted) { showMessage("この日報は削除されています。", true); return; }
  const [photos, signatures, sameDay] = await Promise.all([listPhotosByReport(report.id), listSignaturesByReport(report.id), listReportsBySite(report.siteId)]);
  const cs = (report.companies || []).filter((c) => (c.companyName || "").trim() || (c.occupation || "").trim());
  const workers = cs.reduce((n, c) => n + (Number(c.actualWorkerCount) || 0), 0);
  const rows = [
    ["日付", (report.date || "日付未設定").replace(/-/g, "/")],
    ["日の状態", dayLabelOf(DAY_STATUSES, dayStatusOf(report))],
    ["作業人数", `${workers}人`],
    ["業者", cs.length ? `${countVendors(cs)}社・${countTrades(cs)}工種` : "なし"],
    ["進捗率", report.progressPercent != null && report.progressPercent !== "" ? `${report.progressPercent}%` : "未入力"],
    ["作成", fmtWhen(report.createdAt)],
    ["最終更新", fmtWhen(report.updatedAt)],
    ["一緒に削除", `写真${photos.length}枚・職長サイン${signatures.length}件`]
  ];
  deleteSummaryEl.innerHTML = rows.map(([k, v]) => `<dt>${escapeHtml(k)}</dt><dd>${escapeHtml(v)}</dd>`).join("");
  const same = sameDay.filter((r) => r.date === report.date).length;
  deleteSameDayEl.textContent = same > 1 ? `この日（${report.date.replace(/-/g, "/")}）の日報は${same}件あります。削除するのはこの1件だけで、残りの${same - 1}件は残ります。` : "この日の日報はこの1件だけです。削除するとこの日は「日報なし」になります。";
  deleteConfirmBtn.disabled = false;
  deleteDialog.showModal();
  document.getElementById("reportDeleteCancelBtn").focus(); // 押し間違えにくいよう、最初はキャンセルを選んだ状態
});

document.getElementById("reportDeleteCancelBtn").addEventListener("click", () => deleteDialog.close());

deleteConfirmBtn.addEventListener("click", async () => {
  deleteConfirmBtn.disabled = true;
  try {
    const before = await getReport(editingReportId);
    const result = await deleteReportWithAttachments(editingReportId);
    const left = (await listReportsBySite(before.siteId)).filter((r) => r.date === before.date).length;
    deleteDialog.close();
    showMessage(`日報（${(before.date || "").replace(/-/g, "/")}・作成 ${fmtWhen(before.createdAt)}）を削除しました（写真${result.photos}枚・職長サイン${result.signatures}件も削除）。この日の日報は${left ? `残り${left}件` : "ありません（日報なし）"}です。`);
    // 日報カレンダー（その日の月）へ戻る
    formMode.from = "calendar";
    returnAfterForm(before.date, true);
  } catch (err) {
    showMessage(err.message, true);
    deleteConfirmBtn.disabled = false;
  }
});
