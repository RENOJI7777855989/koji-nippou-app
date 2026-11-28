/* ==========================================================
   画面共通のUI部品（ビュー切り替え・メッセージ表示）
   ========================================================== */

/* 印刷・PDF のダイアログのいちばん上の［← 戻る］（2026-11-29。利用者の指定）: 下の［閉じる］と同じ動き（同じボタンを押す）。
   プレビューの下までスクロールしなくても戻れるように、上に固定して表示する（style.css の .dialog-back-btn） */
document.addEventListener("click", (e) => {
  const back = e.target.closest?.(".dialog-back-btn[data-back-for]");
  if (!back) return;
  const target = document.getElementById(back.dataset.backFor);
  if (target) target.click();
  else back.closest("dialog")?.close();
});

export function showView(viewId) {
  document.querySelectorAll(".view").forEach((el) => {
    el.hidden = el.id !== viewId;
  });
}

const messageEl = document.getElementById("message");
let messageTimer = null;

/**
 * 時間のかかる出力（印刷用データ・PDF・Excel の作成）の間、押したボタンを「作成中…」にして押せなくし、
 * 終わるまでメッセージを出し続ける（2026-11-28。以前は押してから印刷のダイアログが出るまで何も表示されず、
 * iPad で件数が多いと数秒〜数十秒「押しても反応しない」ように見え、二度押しで同じ処理が重なることもあった）
 * @param {HTMLElement|null} btn 押したボタン（無ければメッセージだけ）
 * @param {string} busyText 作成中に出す文言（ボタンとメッセージ）
 * @param {() => Promise<any>} fn 処理
 */
export async function withBusy(btn, busyText, fn) {
  if (btn?.dataset.busy === "1") return undefined; // 作成中の二度押しは無視する
  const orig = btn ? btn.innerHTML : "";
  const wasDisabled = btn ? btn.disabled : false;
  if (btn) { btn.dataset.busy = "1"; btn.disabled = true; btn.setAttribute("aria-busy", "true"); btn.textContent = busyText; }
  showMessage(busyText, false, 10 * 60 * 1000);
  // 文言が画面に描かれてから重い処理を始める（同じ処理の中で描画の機会を作る）
  await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));
  try {
    return await fn();
  } finally {
    if (btn) { btn.innerHTML = orig; btn.disabled = wasDisabled; btn.removeAttribute("aria-busy"); delete btn.dataset.busy; }
    if (messageEl.textContent === busyText) showMessage("", false, 1);
  }
}

/** duration: 表示する時間（ミリ秒。省略時は3秒）。帳票の出力後の注意など、長い文を読ませたいときだけ長くする（2026-11-01） */
export function showMessage(text, isError = false, duration = 3000) {
  messageEl.textContent = text;
  messageEl.classList.toggle("error", isError);
  clearTimeout(messageTimer);
  messageTimer = setTimeout(() => {
    messageEl.textContent = "";
    messageEl.classList.remove("error");
  }, duration);
}
