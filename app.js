/* Chapter Journalers Club — 自分探しジャーナル
   A quiet, page-by-page journaling reader. Each chapter is shown one card at a
   time (お題 / TIPS / 内省 を1枚ずつ送る). You resume exactly where you left off.
   No account, no streaks, no nudging — progress lives in localStorage only.
     ・つづき = the exact card you last opened (chapter + card index)
     ・しおり = a chapter you chose to mark as done (manual) */

(() => {
  "use strict";

  /* ---------- storage: tolerant of private mode / quota / disabled ---------- */
  const storage = (() => {
    let ok = true;
    const mem = new Map();
    try { const k = "__cjc_probe__"; localStorage.setItem(k, "1"); localStorage.removeItem(k); }
    catch { ok = false; }
    return {
      ok,
      get(key) { try { return ok ? localStorage.getItem(key) : (mem.has(key) ? mem.get(key) : null); } catch { return mem.has(key) ? mem.get(key) : null; } },
      set(key, val) { try { if (ok) localStorage.setItem(key, val); else mem.set(key, val); } catch { mem.set(key, val); } },
    };
  })();

  const KEY = {
    reached: "cjc.reached.v1",
    last: "cjc.last.v2",          // {id, card}
    note: (id) => `cjc.note.v1.${id}`,
  };

  const progress = {
    reached() {
      try { const v = JSON.parse(storage.get(KEY.reached) || "[]"); return new Set(Array.isArray(v) ? v.filter(Number.isInteger) : []); }
      catch { return new Set(); }
    },
    setReached(set) { storage.set(KEY.reached, JSON.stringify([...set])); },
    last() {
      try { const v = JSON.parse(storage.get(KEY.last) || "null"); return v && Number.isInteger(v.id) ? { id: v.id, card: Number.isInteger(v.card) ? v.card : 0 } : null; }
      catch { return null; }
    },
    setLast(id, card) { storage.set(KEY.last, JSON.stringify({ id, card })); },
    note(id) { return storage.get(KEY.note(id)) || ""; },
    setNote(id, v) { storage.set(KEY.note(id), v); },
  };

  const appEl = document.getElementById("app");
  const readoutEl = document.getElementById("progressReadout");

  let STEPS = [], BY_ID = new Map(), SECTIONS = new Map(), PROGRAM = null;
  let flushPendingNote = null;
  let turnFrom = null; // 直前のページ位置（めくり方向の判定用）
  const cardCache = new Map(); // id -> cards[]

  /* ---------- text rendering ---------- */
  function esc(s) {
    return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }
  // 本文はプレーンテキストとして描画する（外部リンクは一切作らない＝アプリ内で完結）
  function renderText(text) {
    return String(text == null ? "" : text).split("\n").map((line) => esc(line)).join("<br />");
  }
  function renderBlock(b) {
    if (!b || typeof b !== "object") return "";
    switch (b.type) {
      case "subhead": return `<h2 class="c-subhead">${renderText(b.text || "")}</h2>`;
      case "tip": {
        const body = Array.isArray(b.body) ? b.body : (b.body ? [b.body] : []);
        return `<div class="c-tip"><p class="c-tip-head">${renderText(b.head || "")}</p>${body.map((p) => `<p class="c-tip-body">${renderText(p)}</p>`).join("")}</div>`;
      }
      case "para": default: return `<p class="c-para${b.listed ? " indent" : ""}">${renderText(b.text || "")}</p>`;
    }
  }

  /* ---------- split a chapter's blocks into one-at-a-time cards ---------- */
  function toCards(blocks) {
    if (!Array.isArray(blocks)) return [];
    const cards = [];
    let cur = [];
    const flush = () => { if (cur.length) { cards.push({ kind: "content", blocks: cur }); cur = []; } };
    for (let i = 0; i < blocks.length; i++) {
      const b = blocks[i];
      if (!b) continue;
      if (b.type === "rule") { flush(); continue; }                 // a divider ends a card
      if (b.type === "tip") { flush(); cards.push({ kind: "content", blocks: [b] }); continue; } // each tip is its own card
      if (b.type === "subhead") { flush(); cur = [b]; continue; }   // a heading starts a new card
      cur.push(b); // paragraph
      const next = blocks[i + 1];
      const paras = cur.filter((x) => x.type === "para").length;
      const nextListed = next && next.type === "para" && !!next.listed;
      // cap a prose run at 4 (but keep a question list together); hard ceiling stops runaway cards
      if ((paras >= 4 && !b.listed && !nextListed) || cur.length >= 8) flush();
    }
    flush();
    cards.push({ kind: "close" }); // closing card: 書きとめる + しおり + next chapter
    return cards;
  }
  function cardsOf(step) {
    if (!cardCache.has(step.id)) cardCache.set(step.id, toCards(step.blocks));
    return cardCache.get(step.id);
  }

  /* ---------- bookmarks limited to current data ---------- */
  function reachedInData() { return new Set([...progress.reached()].filter((id) => BY_ID.has(id))); }
  function updateReadout() {
    const n = reachedInData().size, total = STEPS.length;
    readoutEl.textContent = n > 0 ? `しおり ${n} / ${total}` : `全 ${total} ステップ`;
  }
  function chapterMeta(step) {
    const sec = SECTIONS.get(step.section);
    const bits = [];
    if (sec) bits.push(esc(sec.label));
    if (step.part) bits.push(esc(step.part.replace("/", " / ")));
    return bits;
  }

  /* ---------- notes export ---------- */
  function notesToText() {
    const lines = ["自分探しジャーナル — 書きとめたもの", ""]; let any = false;
    for (const s of STEPS) { const note = progress.note(s.id).trim(); if (!note) continue; any = true; lines.push(`— ${String(s.step).padStart(2, "0")}. ${s.title || s.name}`, note, ""); }
    return any ? lines.join("\n") : "";
  }
  function downloadNotes() {
    const text = notesToText(); if (!text) return;
    const blob = new Blob([text], { type: "text/plain;charset=utf-8" }); const url = URL.createObjectURL(blob);
    const a = document.createElement("a"); a.href = url; a.download = "自分探しジャーナル_メモ.txt";
    document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  function hasAnyNote() { return STEPS.some((s) => progress.note(s.id).trim() !== ""); }

  /* ===================== HOME (目次 + 今日のつづき) ===================== */
  function renderHome() {
    const reached = reachedInData();
    const last = progress.last();
    const hasResume = last != null && BY_ID.has(last.id);
    const resume = hasResume ? BY_ID.get(last.id) : STEPS[0];
    const resumeTotal = cardsOf(resume).length;
    const resumeCard = hasResume ? Math.min(Math.max(0, last.card | 0), resumeTotal - 1) : 0;

    const movements = [];
    for (const sec of PROGRAM.sections) {
      const steps = STEPS.filter((s) => s.section === sec.key);
      if (!steps.length) continue;
      const entries = steps.map((s) => {
        const isReached = reached.has(s.id);
        const isResume = hasResume && s.id === resume.id;
        const hasNote = progress.note(s.id).trim() !== "";
        const cls = ["entry"]; if (isReached) cls.push("reached"); if (isResume) cls.push("current");
        const marks = (isReached ? '<span class="sr-only">（しおりを置いたステップ）</span>' : "") +
          (hasNote ? '<span class="note-dot" aria-hidden="true"></span><span class="sr-only">（メモあり）</span>' : "") +
          (isResume ? '<span class="sr-only">（前回開いたステップ）</span>' : "");
        return `<a class="${cls.join(" ")}" ${isResume ? 'aria-current="step" ' : ""}href="#/step/${s.id}">
            <span class="entry-no">${String(s.step).padStart(2, "0")}</span>
            <span class="entry-title">${esc(s.title || s.name)}${marks}</span>
            <span class="entry-rule" aria-hidden="true"></span>
          </a>`;
      }).join("");
      movements.push(`<section class="movement">
          <div class="movement-head"><span class="movement-en" lang="en">${esc(sec.en)}</span><h2 class="movement-label">${esc(sec.label)}</h2></div>
          <div class="movement-list">${entries}</div>
        </section>`);
    }

    const resumeBlock = `
      <a class="resume" href="#/step/${resume.id}/${resumeCard}">
        <span class="resume-kicker">${hasResume ? "今日のステップ" : "最初のステップ"}</span>
        <span class="resume-title">${esc(resume.title || resume.name)}</span>
        <span class="resume-meta">ステップ ${String(resume.step).padStart(2, "0")} / ${STEPS.length} ・ ${esc((SECTIONS.get(resume.section) || {}).label || "")}${hasResume && resumeCard > 0 ? ` ・ 途中（${resumeCard + 1}/${resumeTotal}）` : ""}</span>
        <span class="resume-go" aria-hidden="true">${hasResume ? "続ける →" : "はじめる →"}</span>
      </a>`;

    const exportLink = hasAnyNote() ? '<button type="button" class="linkish" id="exportNotes">書いたものをまとめて保存する</button>' : "";
    const storageNote = storage.ok ? "" : '<p class="foot-warn">※ この端末では進み具合とメモを保存できない設定になっています。</p>';

    appEl.innerHTML = `
      <header class="home-hero">
        <p class="home-eyebrow" lang="en">Find Your True-Self</p>
        <h1 class="home-title">自分探しの<br />ジャーナル</h1>
        <p class="home-lede">いまの自分・過去・好き・これから。全16ステップを歩き終えるころには、書くことが自然と暮らしの習慣になっている。今日は、あなたのステップから。</p>
      </header>
      ${resumeBlock}
      <nav class="toc" aria-label="ステップの目次">${movements.join("")}</nav>
      <div class="toc-foot">
        <p>${hasResume ? `前回は「${esc(resume.title || resume.name)}」のステップでした。` : "順番どおりでも、気が向いたステップからでも構いません。"}</p>
        ${exportLink}${storageNote}
      </div>`;
    document.title = "自分探しジャーナル — Chapter Journalers Club";
    const ex = document.getElementById("exportNotes"); if (ex) ex.addEventListener("click", downloadNotes);
    focusApp();
  }

  /* ===================== READER (1枚ずつ) ===================== */
  function renderCard(id, cardIdx) {
    const step = BY_ID.get(id);
    if (!step) { location.hash = "#/"; return; }
    const cards = cardsOf(step);
    const idx = Math.max(0, Math.min(cardIdx | 0, cards.length - 1));
    if (idx !== (cardIdx | 0)) history.replaceState(null, "", `#/step/${id}/${idx}`); // normalize out-of-range card
    const card = cards[idx];
    const total = cards.length;
    progress.setLast(id, idx);

    const stepIndex = STEPS.findIndex((s) => s.id === id);
    const prevChapter = stepIndex > 0 ? STEPS[stepIndex - 1] : null;
    const nextChapter = stepIndex < STEPS.length - 1 ? STEPS[stepIndex + 1] : null;

    // ページめくりの向き（前へ/次へ）
    const pos = stepIndex * 1000 + idx;
    const turn = (turnFrom == null || pos >= turnFrom) ? "turn-fwd" : "turn-back";
    turnFrom = pos;

    // progress ticks
    const ticks = cards.map((_, i) => `<span class="tick${i === idx ? " on" : ""}${i < idx ? " done" : ""}"></span>`).join("");

    let body, footer;
    if (card.kind === "close") {
      const isReached = progress.reached().has(id);
      const noteHint = storage.ok ? "自分だけのメモです。この端末にだけ自動保存されます。" : "自分だけのメモです。※ この端末では保存できない設定のため、離れると消えます。";
      body = `
        <div class="card card-close ${turn}">
          <p class="close-kicker">ステップ ${String(step.step).padStart(2, "0")} のしめくくり</p>
          <h2 class="close-title">このステップを、ことばに。</h2>
          <p class="close-note">気づいたことを、ひとつだけでも書き残しておきましょう。重ねるほど、書くことが日課になっていきます。</p>
          <section class="note-card">
            <label for="note" class="sr-only">ここに書きとめる</label>
            <p class="note-hint" id="noteHint">${noteHint}</p>
            <textarea id="note" aria-describedby="noteHint" placeholder="感じたこと、気づいたこと、書き残したいことを自由に。">${esc(progress.note(id))}</textarea>
            <p class="note-saved" id="noteSaved" role="status" aria-live="polite"></p>
          </section>
          <button type="button" class="bookmark-btn ${isReached ? "on" : ""}" id="bookmarkBtn" aria-pressed="${isReached}" aria-label="このステップにしおりを置く／外す">${isReached ? "しおりを置いた" : "このステップにしおりを置く"}</button>
        </div>`;
      footer = `
        <div class="reader-nav">
          <a class="nav-prev" href="#/step/${id}/${idx - 1}" aria-label="前のページ">←</a>
          ${nextChapter ? `<a class="nav-next solid" href="#/step/${nextChapter.id}/0">次のステップへ <span aria-hidden="true">→</span></a>` : `<a class="nav-next solid" href="#/">目次へもどる</a>`}
        </div>`;
    } else {
      body = `<div class="card ${turn}">${card.blocks.map(renderBlock).join("\n")}</div>`;
      const prevHref = idx > 0 ? `#/step/${id}/${idx - 1}` : (prevChapter ? `#/step/${prevChapter.id}/${cardsOf(prevChapter).length - 1}` : null);
      footer = `
        <div class="reader-nav">
          ${prevHref ? `<a class="nav-prev" href="${prevHref}" aria-label="前のページ">←</a>` : '<span class="nav-prev disabled" aria-hidden="true"></span>'}
          <a class="nav-next solid" href="#/step/${id}/${idx + 1}">次へ <span aria-hidden="true">→</span></a>
        </div>`;
    }

    appEl.innerHTML = `
      <article class="reader">
        <div class="reader-top">
          <a class="crumb" href="#/" aria-label="目次にもどる">目次</a>
          <p class="reader-eyebrow">ステップ ${String(step.step).padStart(2, "0")} <span class="slash">/</span> ${STEPS.length} <span class="dot">·</span> <span class="reader-en" lang="en">${esc((SECTIONS.get(step.section) || {}).en || "")}</span> ${esc((SECTIONS.get(step.section) || {}).label || "")}</p>
          <p class="reader-chapter"><span class="reader-no">${String(step.step).padStart(2, "0")}</span> ${esc(step.title || step.name)}</p>
          <div class="ticks" role="presentation">${ticks}</div>
          <span class="sr-only">このステップ内 ${idx + 1} / ${total}</span>
        </div>
        ${body}
        ${footer}
      </article>`;

    document.title = `${step.title || step.name} — 自分探しジャーナル`;
    if (card.kind === "close") wireClose(id);
    focusApp();
  }

  function wireClose(id) {
    const btn = document.getElementById("bookmarkBtn");
    btn.addEventListener("click", () => {
      const reached = progress.reached(); const on = !reached.has(id);
      if (on) reached.add(id); else reached.delete(id);
      progress.setReached(reached);
      btn.classList.toggle("on", on); btn.setAttribute("aria-pressed", String(on));
      btn.textContent = on ? "しおりを置いた" : "このステップにしおりを置く"; updateReadout();
    });
    const ta = document.getElementById("note"), saved = document.getElementById("noteSaved");
    let last = ta.value, timer;
    const save = (announce) => {
      if (ta.value === last) return; last = ta.value; progress.setNote(id, ta.value);
      if (announce && storage.ok) { saved.textContent = "自動保存しました"; clearTimeout(timer); timer = setTimeout(() => (saved.textContent = ""), 1600); }
    };
    ta.addEventListener("input", () => { clearTimeout(timer); timer = setTimeout(() => save(true), 400); });
    ta.addEventListener("blur", () => save(false));
    flushPendingNote = () => { save(false); clearTimeout(timer); };
  }

  /* ---------- routing ---------- */
  function focusApp() { window.scrollTo({ top: 0, behavior: "auto" }); appEl.focus({ preventScroll: true }); }
  function route() {
    if (flushPendingNote) { flushPendingNote(); flushPendingNote = null; }
    const m = location.hash.match(/^#\/step\/(\d+)(?:\/(\d+))?$/);
    if (m) renderCard(parseInt(m[1], 10), m[2] ? parseInt(m[2], 10) : 0);
    else renderHome();
    updateReadout();
  }

  /* ---------- boot ---------- */
  function showError(t, b) { appEl.innerHTML = `<div class="home-hero"><h1 class="home-title">${esc(t)}</h1><p class="home-lede">${esc(b)}</p></div>`; }
  function isValidStep(it) { return it && Number.isInteger(it.id) && Number.isInteger(it.step) && typeof it.section === "string" && Array.isArray(it.blocks); }

  fetch("data/journals.json")
    .then((r) => { if (!r.ok) throw new Error("HTTP " + r.status); return r.json(); })
    .then((data) => {
      if (!data || !data.program || !Array.isArray(data.program.sections) || !Array.isArray(data.items)) throw new Error("malformed data");
      PROGRAM = data.program; SECTIONS = new Map(PROGRAM.sections.map((s) => [s.key, s]));
      STEPS = data.items.filter((it) => it.duplicateOf == null && isValidStep(it)).sort((a, b) => a.step - b.step);
      if (!STEPS.length) { showError("まだステップがありません", "コンテンツが読み込まれていません。少し時間をおいて、もう一度ひらいてみてください。"); return; }
      BY_ID = new Map(STEPS.map((s) => [s.id, s]));
      window.addEventListener("hashchange", route);
      window.addEventListener("pagehide", () => { if (flushPendingNote) flushPendingNote(); });
      route();
    })
    .catch((err) => { showError("読み込めませんでした", "データの読み込みに失敗しました。ページを再読み込みしてください。"); console.error("[cjc]", err); });
})();
