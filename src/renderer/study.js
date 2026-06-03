'use strict';
/* ============================================================
   JARVIS — Study Tutor 2.0  (window.Study)
   A personal AI tutor, not a PDF summarizer. Owns the Study modal:
   typed flashcards (7 kinds) + spaced repetition, an adaptive quiz
   engine (5 difficulties x 6 types), post-quiz analysis, a smart
   revision generator, an insights dashboard, and a Boss Battle.
   Data/scheduling/mastery live in window.SRS (srs.js).
   ============================================================ */
(function () {
  const SRS = window.SRS;
  const md = (s) => window.renderMarkdown(String(s || ''));
  const escHtml = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const $ = (id) => document.getElementById(id);

  const DIFFS = ['Beginner', 'Intermediate', 'Advanced', 'Exam', 'Nightmare'];
  const QTYPES = ['MCQ Only', 'Short Answer', 'Long Answer', 'Mixed', 'Rapid Fire', 'Case Study'];

  const state = {
    doc: null, deck: null, modal: null, view: null,
    sessionStart: 0, queue: [], qIndex: 0, current: null,
    quiz: null, boss: null,
  };

  /* ---------------- LLM helpers ---------------- */
  function modelSel() { return document.getElementById('modelSelect'); }
  function pickModel(re, fb) {
    const sel = modelSel(); const opts = sel ? [...sel.options].map((o) => o.value) : [];
    return opts.find((v) => re.test(v)) || fb || opts[0] || 'llama3.2';
  }
  const studyModel = () => pickModel(/^qwen2\.5(?!.*vl)/i, pickModel(/qwen/i, null));
  const fastModel = () => pickModel(/^llama3\.2/i, null);

  function chatOnce(payload, onChunk) {
    return new Promise((resolve) => {
      let acc = '';
      try {
        window.jarvis.chat(payload, {
          onChunk: (x) => { acc += x; if (onChunk) onChunk(acc); },
          onDone: () => resolve(acc), onError: () => resolve(acc),
        });
      } catch { resolve(acc); }
    });
  }
  function parseArr(s) {
    s = String(s).replace(/```json/gi, '').replace(/```/g, '').trim();
    const tryP = (x) => { try { return JSON.parse(x); } catch { return null; } };
    const m = s.match(/\[[\s\S]*\]/);
    let r = m && tryP(m[0]); if (Array.isArray(r)) return r;
    const a = s.indexOf('['), b = s.lastIndexOf('}');
    if (a >= 0 && b > a) r = tryP(s.slice(a, b + 1) + ']');
    return Array.isArray(r) ? r : null;
  }
  function docText(max = 16000) { return (state.doc && state.doc.text || '').slice(0, max); }

  // generate a JSON array from a prompt, with one repair retry
  async function genArray(prompt, { model, temperature = 0.4, num_ctx = 8192, onText } = {}) {
    const raw = await chatOnce({ model: model || studyModel(), messages: [{ role: 'user', content: prompt }], options: { temperature, num_ctx } }, onText);
    let arr = parseArr(raw);
    if (!arr || !arr.length) {
      const fix = await chatOnce({ model: model || studyModel(), messages: [
        { role: 'user', content: 'Convert the following into a single valid JSON array of objects. Output ONLY the array, no prose, no code fence:\n\n' + raw.slice(0, 6000) },
      ], options: { temperature: 0, num_ctx: 8192 } });
      arr = parseArr(fix);
    }
    return arr || [];
  }
  async function genText(prompt, { model, temperature = 0.4, num_ctx = 8192, onText } = {}) {
    return chatOnce({ model: model || studyModel(), messages: [{ role: 'user', content: prompt }], options: { temperature, num_ctx } }, onText);
  }

  /* ---------------- view plumbing ---------------- */
  function host() { return state.modal.querySelector('.modal__card--study'); }
  function shell(title, bodyHtml, opts = {}) {
    const back = opts.home ? '' : `<button class="st-back" data-act="home" title="Back">‹</button>`;
    host().innerHTML = `
      <div class="modal__head st-head">
        ${back}<span class="st-title">${escHtml(title)}</span>
        <button class="modal__close" data-act="close" aria-label="Close">×</button>
      </div>
      <div class="st-body" id="stBody">${bodyHtml}</div>`;
  }
  function setBody(h) { const b = $('stBody'); if (b) b.innerHTML = h; }
  function loading(msg) { return `<div class="st-loading"><div class="st-spin"></div><p>${escHtml(msg || 'Thinking…')}</p></div>`; }

  /* ---------------- HOME hub ---------------- */
  function renderHome() {
    state.view = 'home';
    const d = state.deck;
    const due = SRS.dueCards(d.id).length;
    const cards = SRS.deckCards(d.id).length;
    const ri = SRS.rankInfo();
    const tiles = [
      { act: 'flash', icon: '🃏', t: 'Flashcards', s: cards ? `${cards} cards · ${due} due` : 'Generate a deck' },
      { act: 'quiz', icon: '📝', t: 'Quiz', s: 'Adaptive · 5 difficulties' },
      { act: 'revision', icon: '⚡', t: 'Smart Revision', s: 'Everything, interconnected' },
      { act: 'boss', icon: '⚔️', t: 'Boss Battle', s: 'Stress-test for XP' },
      { act: 'insights', icon: '📊', t: 'Insights', s: 'Track your retention' },
      { act: 'summary', icon: '📄', t: 'Summary & Notes', s: 'Read the essentials' },
    ];
    shell(`✦ ${state.doc.name}`, `
      <div class="st-hero">
        <div class="st-hero__rank">
          <span class="st-rank-name">${escHtml(ri.rankName)}</span>
          <div class="st-xpbar"><i style="width:${ri.pct}%"></i></div>
          <span class="st-xp">${ri.xp} XP${ri.max ? ' · MAX' : ` · ${ri.span - ri.into} to ${escHtml(ri.nextName)}`}</span>
        </div>
        <div class="st-hero__doc">${state.doc.pages || 0} pages</div>
      </div>
      <div class="st-grid">
        ${tiles.map((x) => `<button class="st-tile" data-act="${x.act}"><span class="st-tile__i">${x.icon}</span><b>${x.t}</b><small>${escHtml(x.s)}</small></button>`).join('')}
      </div>`, { home: true });
  }

  /* ---------------- FLASHCARDS ---------------- */
  function renderFlashMenu() {
    state.view = 'flash';
    const d = state.deck;
    const cards = SRS.deckCards(d.id);
    const due = SRS.dueCards(d.id);
    let breakdown = '';
    if (cards.length) {
      const byType = {};
      for (const c of cards) byType[c.type] = (byType[c.type] || 0) + 1;
      breakdown = `<div class="st-chips">${Object.entries(byType).map(([t, n]) => `<span class="st-chip">${escHtml(SRS.TYPE_LABEL[t] || t)} · ${n}</span>`).join('')}</div>`;
    }
    shell('🃏 Flashcards', `
      ${cards.length ? `
        <div class="st-stat-row">
          <div class="st-stat"><b>${cards.length}</b><small>cards</small></div>
          <div class="st-stat"><b>${due.length}</b><small>due now</small></div>
          <div class="st-stat"><b>${cards.filter((c) => SRS.liveStrength(c) >= 80).length}</b><small>mastered</small></div>
        </div>${breakdown}
        <button class="st-cta" data-act="review-due" ${due.length ? '' : 'disabled'}>Review ${due.length} due card${due.length === 1 ? '' : 's'}</button>
        <button class="st-cta st-cta--ghost" data-act="review-all">Review all ${cards.length}</button>
        <button class="st-cta st-cta--ghost" data-act="flash-more">+ Generate more cards</button>
      ` : `
        <p class="st-lead">No flashcards yet for this PDF. Generate a smart deck — 7 card types (recall, fill-in-blank, reverse, true/false, concept-link, scenario, find-the-bug) drawn from the most important ideas.</p>
        <div class="st-count">
          <label>How many?</label>
          <div class="seg" id="stFlashN"><button data-n="12">12</button><button data-n="20" class="is-active">20</button><button data-n="30">30</button></div>
        </div>
        <button class="st-cta" data-act="flash-gen">Generate deck</button>
      `}`);
  }
  let _flashN = 20;
  async function generateFlashcards(extra) {
    setBody(loading('Designing high-quality flashcards…'));
    const weak = extra && extra.weakTopics ? extra.weakTopics : SRS.weakCardTopics(state.deck.id);
    const focus = weak && weak.length ? `\nFocus especially on these weaker topics: ${weak.slice(0, 6).join(', ')}.` : '';
    const n = extra && extra.n ? extra.n : _flashN;
    const prompt =
`You are an expert tutor creating high-quality study flashcards from the document below.
Generate ${n} flashcards as a JSON array ONLY (no prose, no code fence).
Maximize long-term retention and active recall. Prioritize the most important, exam-relevant concepts; AVOID trivial definitions and duplicates. Derive cards from examples, tables and diagrams when present. Give every card a short "topic" string so related cards group together.
Use a VARIED MIX of these types via the "type" field:
- "basic": {"type":"basic","topic":"..","front":"question","back":"answer"}
- "cloze": {"type":"cloze","topic":"..","text":"a sentence with a ____ blank","answer":"missing word"}
- "reverse": {"type":"reverse","topic":"..","front":"a definition/description","back":"the term it defines"}
- "truefalse": {"type":"truefalse","topic":"..","statement":"a claim that may be true or false","answer":true,"explanation":"why"}
- "link": {"type":"link","topic":"..","front":"How do X and Y differ / relate?","back":"the comparison"}
- "scenario": {"type":"scenario","topic":"..","front":"a real-world scenario question","back":"the correct choice + why"}
- "mistake": {"type":"mistake","topic":"..","front":"a short snippet of buggy code inside a fenced markdown code block, then: what is wrong?","back":"the bug and the fix"}
Return ONLY the JSON array.${focus}

DOCUMENT:
${docText()}`;
    const arr = await genArray(prompt, { temperature: 0.5 });
    const added = SRS.addCards(state.deck.id, arr, extra && extra.priority ? { priority: true } : {});
    SRS.flush();
    if (!added) { setBody(`<div class="st-err">Couldn't generate cards from this PDF. <button class="st-cta" data-act="flash">Try again</button></div>`); return; }
    toast(`${added} flashcards added`);
    startReview(SRS.dueCards(state.deck.id).length ? SRS.dueCards(state.deck.id) : SRS.deckCards(state.deck.id));
  }

  function startReview(cards) {
    if (!cards || !cards.length) { renderFlashMenu(); return; }
    state.view = 'review';
    state.queue = cards.slice();
    state.qIndex = 0; state.reviewStats = { again: 0, hard: 0, good: 0, easy: 0 };
    showCard();
  }
  function showCard() {
    if (state.qIndex >= state.queue.length) return reviewDone();
    const c = state.current = state.queue[state.qIndex];
    const stv = SRS.liveStrength(c); const band = SRS.strengthBand(stv);
    const total = state.queue.length;
    const frontHtml = c.type === 'cloze'
      ? `<div class="fc-cloze">${escHtml(c.front).replace(/_{2,}/g, '<span class="fc-blank">______</span>')}</div>`
      : `<div class="fc-q">${md(c.front)}</div>`;
    const interaction = c.type === 'truefalse'
      ? `<div class="fc-tf"><button class="fc-tfbtn" data-tf="true">True</button><button class="fc-tfbtn" data-tf="false">False</button></div>`
      : `<button class="st-cta fc-reveal" data-act="reveal">Show answer</button>`;
    shell('🃏 Review', `
      <div class="fc-top">
        <span class="st-badge st-badge--${c.type}">${escHtml(SRS.TYPE_LABEL[c.type] || c.type)}</span>
        <span class="fc-topic">${escHtml(c.topic)}</span>
        <span class="fc-prog">${state.qIndex + 1} / ${total}</span>
      </div>
      <div class="fc-card" id="fcCard">
        ${frontHtml}
        <div class="fc-answer" id="fcAnswer" hidden></div>
      </div>
      <div class="fc-strength"><span>Memory</span><div class="ms-bar ms-${band.cls}"><i style="width:${stv}%"></i></div><b>${band.label}</b></div>
      <div class="fc-actions" id="fcActions">${interaction}</div>`);
  }
  function revealCard(tfChoice) {
    const c = state.current;
    const ans = $('fcAnswer');
    let body = '';
    if (c.type === 'truefalse') {
      const correct = (tfChoice === c.tf);
      body = `<div class="fc-verdict ${correct ? 'ok' : 'no'}">${correct ? '✓ Correct' : '✗ Not quite'} — it's <b>${c.tf ? 'True' : 'False'}</b></div>`;
      if (c.explain) body += `<div class="fc-explain">${md(c.explain)}</div>`;
      state._tfCorrect = correct;
    } else {
      body = `<div class="fc-a">${md(c.back || '—')}</div>`;
      if (c.explain) body += `<div class="fc-explain">${md(c.explain)}</div>`;
    }
    ans.innerHTML = body; ans.hidden = false;
    $('fcActions').innerHTML = `
      <div class="fc-grade">
        <button class="grade grade--again" data-grade="again">Again</button>
        <button class="grade grade--hard"  data-grade="hard">Hard</button>
        <button class="grade grade--good"  data-grade="good">Good</button>
        <button class="grade grade--easy"  data-grade="easy">Easy</button>
      </div>`;
  }
  function gradeCard(grade) {
    const c = state.current;
    SRS.review(state.deck.id, c.id, grade);
    state.reviewStats[grade] = (state.reviewStats[grade] || 0) + 1;
    if (grade === 'again') state.queue.push(c);     // re-see this session
    state.qIndex++;
    showCard();
  }
  function reviewDone() {
    SRS.flush();
    const s = state.reviewStats || {};
    const reviewed = (s.again || 0) + (s.hard || 0) + (s.good || 0) + (s.easy || 0);
    shell('🃏 Session complete', `
      <div class="st-done">
        <div class="st-done__big">✓</div>
        <p>Reviewed <b>${reviewed}</b> cards.</p>
        <div class="st-stat-row">
          <div class="st-stat"><b>${s.good || 0}</b><small>good</small></div>
          <div class="st-stat"><b>${s.easy || 0}</b><small>easy</small></div>
          <div class="st-stat"><b>${(s.hard || 0)}</b><small>hard</small></div>
          <div class="st-stat"><b>${s.again || 0}</b><small>again</small></div>
        </div>
        <button class="st-cta" data-act="flash">Back to flashcards</button>
        <button class="st-cta st-cta--ghost" data-act="quiz">Take a quiz</button>
      </div>`);
  }

  /* ---------------- QUIZ ---------------- */
  function renderQuizSetup(preset) {
    state.view = 'quiz-setup';
    const last = SRS.lastQuizDifficulty(state.deck.id);
    const sel = state.quizCfg || (state.quizCfg = { diff: last || 'Intermediate', qtype: 'Mixed', n: 8 });
    if (preset) Object.assign(sel, preset);
    shell('📝 New Quiz', `
      <div class="st-field"><label>Select difficulty</label>
        <div class="seg seg--wrap" id="qzDiff">${DIFFS.map((d) => `<button data-v="${d}" class="${d === sel.diff ? 'is-active' : ''}">${d}${d === 'Exam' ? ' 🎓' : d === 'Nightmare' ? ' 💀' : ''}</button>`).join('')}</div>
        <p class="st-hint" id="qzDiffHint">${diffHint(sel.diff)}</p>
      </div>
      <div class="st-field"><label>Question type</label>
        <div class="seg seg--wrap" id="qzType">${QTYPES.map((t) => `<button data-v="${t}" class="${t === sel.qtype ? 'is-active' : ''}">${t}</button>`).join('')}</div>
      </div>
      <div class="st-field"><label>How many</label>
        <div class="seg" id="qzN">${[5, 8, 12, 16].map((n) => `<button data-v="${n}" class="${n === sel.n ? 'is-active' : ''}">${n}</button>`).join('')}</div>
      </div>
      <button class="st-cta" data-act="quiz-start">Start quiz</button>`);
  }
  function diffHint(d) {
    return {
      Beginner: 'Definitions, basic understanding, easy recall.',
      Intermediate: 'Applications, concept comparison, multi-step understanding.',
      Advanced: 'Deep reasoning, edge cases, real-world examples.',
      Exam: 'School / board / university style — MCQ, short and long answers.',
      Nightmare: 'Combines chapters, hidden traps, misleading options, heavy reasoning.',
    }[d] || '';
  }
  function diffGuidance(d) {
    return {
      Beginner: 'EASY. Test definitions and basic recall only.',
      Intermediate: 'MODERATE. Test applications, comparisons and multi-step reasoning.',
      Advanced: 'HARD. Test deep reasoning, edge cases and real-world application.',
      Exam: 'EXAM-STYLE, like a school/board/university test. Rigorous and fair.',
      Nightmare: 'VERY HARD but still fair (never impossible). Combine multiple topics, add believable traps and misleading distractors, require multi-step reasoning.',
    }[d];
  }
  function typeGuidance(t) {
    if (t === 'MCQ Only' || t === 'Rapid Fire') return 'All questions MUST be type "mcq" with exactly 4 options.';
    if (t === 'Short Answer') return 'All questions type "short" (a 1-2 sentence model answer).';
    if (t === 'Long Answer') return 'All questions type "long" (a detailed model answer / essay).';
    if (t === 'Case Study') return 'All questions type "case": a short scenario then a question; provide a model "answer".';
    return 'Use a MIX: mostly "mcq" (4 options) plus some "short". ';
  }

  async function startQuiz(cfg, opts = {}) {
    state.view = 'quiz-run';
    shell('📝 Quiz', loading('Writing your questions…'));
    const weak = opts.weakTopics || (SRS.strugglingStreak(state.deck.id) ? SRS.weakTopics(state.deck.id) : SRS.weakCardTopics(state.deck.id));
    const focus = weak && weak.length ? `\nWeight questions toward these weak topics: ${weak.slice(0, 6).join(', ')}.` : '';
    const qs = await genQuestions(cfg.n, cfg.diff, cfg.qtype, focus);
    if (!qs.length) { setBody(`<div class="st-err">Couldn't build that quiz. <button class="st-cta" data-act="quiz">Try again</button></div>`); return; }
    state.quiz = {
      cfg, qs, i: 0, answers: [], correct: 0,
      perTopic: {}, missed: [], rapid: cfg.qtype === 'Rapid Fire',
      startedAt: Date.now(),
    };
    showQuestion();
  }
  async function genQuestions(n, diff, qtype, focus) {
    const prompt =
`You are setting a ${diff} quiz from the document below. ${diffGuidance(diff)}
Write ${n} questions as a JSON array ONLY (no prose, no code fence). ${typeGuidance(qtype)}
Every question object: {"type":"mcq|short|long|case","topic":"short topic","q":"the question","options":["A","B","C","D"],"answer":<0-based index for mcq OR a model-answer string>,"explanation":"why / how to solve"}.
For non-mcq omit "options" and make "answer" the model answer text. Give each a "topic". Make distractors plausible. Never produce impossible questions.${focus}

DOCUMENT:
${docText()}`;
    const arr = await genArray(prompt, { temperature: diff === 'Nightmare' ? 0.6 : 0.4 });
    // normalize
    return arr.map((q) => {
      const type = ['mcq', 'short', 'long', 'case'].includes(q.type) ? q.type : (Array.isArray(q.options) ? 'mcq' : 'short');
      return {
        type, topic: String(q.topic || 'General').slice(0, 60) || 'General',
        q: String(q.q || q.question || '').trim(),
        options: Array.isArray(q.options) ? q.options.map(String) : null,
        answer: q.answer, explanation: String(q.explanation || '').trim(),
      };
    }).filter((q) => q.q && (q.type !== 'mcq' || (q.options && q.options.length >= 2)));
  }

  function showQuestion() {
    const qz = state.quiz;
    if (qz.i >= qz.qs.length) return finishQuiz();
    const q = qz.qs[qz.i];
    const head = `<div class="qz-top"><span class="st-badge">${q.type.toUpperCase()}</span><span class="fc-topic">${escHtml(q.topic)}</span><span class="fc-prog">${qz.i + 1} / ${qz.qs.length}</span></div>`;
    const timer = qz.rapid ? `<div class="qz-timer" id="qzTimer"><i></i></div>` : '';
    let body;
    if (q.type === 'mcq') {
      body = `<div class="qz-q">${md(q.q)}</div><div class="qz-opts" id="qzOpts">${q.options.map((o, j) => `<button class="qz-opt" data-j="${j}">${escHtml(o)}</button>`).join('')}</div>`;
    } else {
      body = `<div class="qz-q">${md(q.q)}</div>
        <textarea class="qz-input" id="qzInput" placeholder="Type your answer (optional) — then reveal the model answer…"></textarea>
        <button class="st-cta" data-act="qz-reveal">Reveal model answer</button>
        <div class="qz-model" id="qzModel" hidden></div>`;
    }
    shell('📝 Quiz', head + timer + `<div class="qz-wrap">${body}</div>`);
    if (qz.rapid && q.type === 'mcq') startRapidTimer();
  }
  let _rapidT = null;
  function clearRapid() { if (_rapidT) { clearInterval(_rapidT); _rapidT = null; } }
  function startRapidTimer() {
    clearRapid();
    const SEC = 12; let left = SEC * 1000; const bar = $('qzTimer');
    const t0 = Date.now();
    _rapidT = setInterval(() => {
      left = SEC * 1000 - (Date.now() - t0);
      if (bar) bar.firstElementChild.style.width = Math.max(0, (left / (SEC * 1000)) * 100) + '%';
      if (left <= 0) { clearRapid(); answerMCQ(-1, true); }
    }, 80);
  }
  function answerMCQ(j, timedOut) {
    clearRapid();
    const qz = state.quiz; const q = qz.qs[qz.i];
    const correctIdx = typeof q.answer === 'number' ? q.answer : -1;
    const ok = j === correctIdx;
    recordAnswer(q, ok);
    const opts = $('qzOpts');
    if (opts) {
      opts.querySelectorAll('.qz-opt').forEach((b) => {
        b.disabled = true; const bj = +b.dataset.j;
        if (bj === correctIdx) b.classList.add('right');
        if (bj === j && !ok) b.classList.add('wrong');
      });
      const note = document.createElement('div');
      note.className = 'qz-after';
      note.innerHTML = `<div class="fc-verdict ${ok ? 'ok' : 'no'}">${timedOut ? '⏱ Time!' : ok ? '✓ Correct' : '✗ Incorrect'}</div>${q.explanation ? `<div class="fc-explain">${md(q.explanation)}</div>` : ''}<button class="st-cta" data-act="qz-next">${qz.i + 1 >= qz.qs.length ? 'See results' : 'Next'}</button>`;
      $('stBody').appendChild(note);
    }
  }
  function revealModel() {
    const qz = state.quiz; const q = qz.qs[qz.i];
    const box = $('qzModel');
    box.hidden = false;
    box.innerHTML = `<div class="qz-model__a"><h4>Model answer</h4>${md(String(q.answer || '—'))}</div>${q.explanation ? `<div class="fc-explain">${md(q.explanation)}</div>` : ''}
      <p class="st-hint">How did you do?</p>
      <div class="fc-grade"><button class="grade grade--again" data-self="0">Got it wrong</button><button class="grade grade--good" data-self="1">Got it right</button></div>`;
  }
  function selfGrade(ok) {
    const qz = state.quiz; const q = qz.qs[qz.i];
    recordAnswer(q, !!ok);
    qz.i++;
    showQuestion();
  }
  function recordAnswer(q, ok) {
    const qz = state.quiz;
    qz.answers.push({ q, ok });
    if (ok) qz.correct++; else qz.missed.push(q);
    const t = qz.perTopic[q.topic] || (qz.perTopic[q.topic] = { correct: 0, total: 0 });
    t.total++; if (ok) t.correct++;
  }
  function nextQuestion() { state.quiz.i++; showQuestion(); }

  function finishQuiz() {
    clearRapid();
    const qz = state.quiz;
    const result = SRS.recordQuiz(state.deck.id, {
      difficulty: qz.cfg.diff, qtype: qz.cfg.qtype, total: qz.qs.length,
      correct: qz.correct, perTopic: qz.perTopic, missed: qz.missed.map((m) => m.q),
    });
    SRS.flush();
    renderQuizResult(result, qz);
  }
  function renderQuizResult(result, qz) {
    state.view = 'quiz-result';
    const acc = result.accuracy;
    const topics = Object.entries(qz.perTopic).map(([t, v]) => ({ t, acc: Math.round((v.correct / v.total) * 100), total: v.total }));
    const weak = topics.filter((x) => x.acc < 60).sort((a, b) => a.acc - b.acc);
    const strong = topics.filter((x) => x.acc >= 80).sort((a, b) => b.acc - a.acc);
    const struggling = SRS.strugglingStreak(state.deck.id);
    let adaptive = '';
    if (acc >= 85) {
      const harder = DIFFS[Math.min(DIFFS.length - 1, DIFFS.indexOf(qz.cfg.diff) + 1)];
      adaptive = `<div class="st-adapt up">🔥 Strong work — ready for <b>${harder}</b>?<button class="st-cta" data-act="quiz-harder" data-diff="${harder}">Level up</button></div>`;
    } else if (struggling >= 2 || acc < 50) {
      adaptive = `<div class="st-adapt down">You're finding this tough — a focused <b>remediation</b> round on your weak topics will help.<button class="st-cta" data-act="quiz-remedial">Remediation quiz</button></div>`;
    } else if (weak.length) {
      adaptive = `<div class="st-adapt">Want more practice on your weak topics?<button class="st-cta" data-act="quiz-weak">Practice weak topics</button></div>`;
    }
    const bar = (x) => `<div class="tb-row"><span>${escHtml(x.t)}</span><div class="tb-bar ${x.acc < 60 ? 'lo' : x.acc < 80 ? 'mid' : 'hi'}"><i style="width:${x.acc}%"></i></div><b>${x.acc}%</b></div>`;
    shell('📝 Results', `
      <div class="qz-score ${acc >= 80 ? 'hi' : acc >= 50 ? 'mid' : 'lo'}">
        <div class="qz-score__ring" style="--p:${acc}"><span>${acc}%</span></div>
        <div class="qz-score__meta"><b>${result.correct} / ${result.total}</b><small>${qz.cfg.diff} · ${qz.cfg.qtype}</small></div>
      </div>
      ${adaptive}
      <h4 class="st-h">Topic breakdown</h4>
      <div class="tb">${topics.length ? topics.map(bar).join('') : '<p class="st-hint">No topic data.</p>'}</div>
      <div class="st-two">
        <div><h4 class="st-h">Weak areas</h4>${weak.length ? '<ul class="st-ul">' + weak.map((x) => `<li>${escHtml(x.t)} — ${x.acc}%</li>`).join('') + '</ul>' : '<p class="st-hint">None — nice!</p>'}</div>
        <div><h4 class="st-h">Strong areas</h4>${strong.length ? '<ul class="st-ul">' + strong.map((x) => `<li>${escHtml(x.t)} — ${x.acc}%</li>`).join('') + '</ul>' : '<p class="st-hint">Keep going.</p>'}</div>
      </div>
      ${qz.missed.length ? `<button class="st-cta st-cta--accent" data-act="cards-from-miss">+ Make flashcards from my ${qz.missed.length} mistake${qz.missed.length === 1 ? '' : 's'}</button>` : ''}
      <button class="st-cta st-cta--ghost" data-act="quiz">New quiz</button>
      <button class="st-cta st-cta--ghost" data-act="home">Done</button>`);
  }
  async function cardsFromMistakes() {
    const qz = state.quiz; if (!qz || !qz.missed.length) return;
    setBody(loading('Turning your mistakes into flashcards…'));
    const items = qz.missed.map((q) => `(${q.topic}) ${q.q}${q.options ? ' Options: ' + q.options.join(' | ') : ''} Answer: ${typeof q.answer === 'number' && q.options ? q.options[q.answer] : q.answer}`).join('\n');
    const prompt =
`Create focused flashcards that fix these specific mistakes a student made. Return ONLY a JSON array.
Use the best card "type" for each (basic, cloze, truefalse, scenario, mistake, link) with a "topic". Keep them tight and high-value.
Schema examples: {"type":"basic","topic":"..","front":"..","back":".."}, {"type":"truefalse","topic":"..","statement":"..","answer":true,"explanation":".."}.

MISTAKES:
${items}`;
    const arr = await genArray(prompt, { model: fastModel(), temperature: 0.4, num_ctx: 4096 });
    const added = SRS.addCards(state.deck.id, arr, { priority: true });
    SRS.flush();
    toast(added ? `${added} targeted cards added` : 'No new cards');
    startReview(SRS.deckCards(state.deck.id).filter((c) => c.priority && c.reviewCount === 0).slice(0, 12));
  }

  /* ---------------- SMART REVISION ---------------- */
  const REVISION = [
    { key: 'onepage', icon: '📄', t: 'One-Page Summary', p: (t) => `Write a single-page revision summary of the document: the essential points a student must know, as tight Markdown with headings and bullets. Be faithful to the document.\n\nDOCUMENT:\n${t}` },
    { key: 'notes', icon: '🗒️', t: 'Revision Notes', p: (t) => `Write structured revision notes: Markdown headings, bullets, **key terms** bold, short examples. Concise and complete.\n\nDOCUMENT:\n${t}` },
    { key: 'definitions', icon: '📘', t: 'Key Definitions', p: (t) => `List the key terms and their precise definitions from the document as a Markdown list (term — definition). Only the important ones.\n\nDOCUMENT:\n${t}` },
    { key: 'formulas', icon: '∑', t: 'Important Formulas', p: (t) => `Extract the important formulas/rules/syntax patterns from the document with a one-line note on each (what it is and when to use it) as Markdown. If the document has none, say "No formulas in this document."\n\nDOCUMENT:\n${t}` },
    { key: 'exam', icon: '🎓', t: 'Likely Exam Questions', p: (t) => `List 8 exam-style questions a teacher is likely to ask from this document (mix of short and long answer), as a numbered Markdown list. Questions only.\n\nDOCUMENT:\n${t}` },
  ];
  function renderRevision() {
    state.view = 'revision';
    const d = state.deck;
    const items = REVISION.map((r) => {
      const have = SRS.getGen(d.id, r.key);
      return `<button class="st-rev ${have ? 'done' : ''}" data-rev="${r.key}"><span>${r.icon}</span><b>${r.t}</b><small>${have ? 'ready ✓' : 'generate'}</small></button>`;
    }).join('');
    shell('⚡ Smart Revision', `
      <p class="st-lead">Everything you need from this PDF, interconnected. Generate any piece — or build the full pack. Your quiz mistakes feed your flashcards, and weak cards steer your quizzes.</p>
      <button class="st-cta st-cta--accent" data-act="rev-all">⚡ Build the full revision pack</button>
      <div class="st-revgrid">${items}</div>
      <div class="st-revout" id="stRevOut"></div>`);
  }
  async function genRevision(key, into) {
    const item = REVISION.find((r) => r.key === key); if (!item) return;
    const target = into || $('stRevOut');
    target.innerHTML = loading('Generating ' + item.t + '…');
    let acc = '';
    await genText(item.p(docText()), { temperature: 0.4, onText: (t) => { acc = t; target.innerHTML = `<div class="st-md">${md(t)}</div>`; } });
    SRS.setGen(state.deck.id, key, acc); SRS.flush();
    target.innerHTML = `<div class="st-md">${md(acc || '—')}</div>`;
    addCopy(target);
    return acc;
  }
  async function buildFullPack() {
    const out = $('stRevOut');
    out.innerHTML = '';
    for (const r of REVISION) {
      const sec = document.createElement('section'); sec.className = 'st-revsec';
      sec.innerHTML = `<h3 class="st-h">${r.icon} ${r.t}</h3><div class="st-md">${loading('…')}</div>`;
      out.appendChild(sec);
      const slot = sec.querySelector('.st-md');
      let acc = SRS.getGen(state.deck.id, r.key);
      if (!acc) {
        acc = '';
        await genText(r.p(docText()), { temperature: 0.4, onText: (t) => { acc = t; slot.innerHTML = md(t); } });
        SRS.setGen(state.deck.id, r.key, acc);
      }
      slot.innerHTML = md(acc || '—'); addCopy(sec);
    }
    SRS.flush();
    // also ensure a flashcard deck + offer a quiz so outputs interconnect
    if (!SRS.deckCards(state.deck.id).length) {
      const tip = document.createElement('div'); tip.className = 'st-adapt';
      tip.innerHTML = `Now lock it in: <button class="st-cta" data-act="flash-gen">Generate flashcards</button>`;
      out.appendChild(tip);
    }
    renderRevisionMarkDone();
  }
  function renderRevisionMarkDone() {
    state.modal.querySelectorAll('.st-rev').forEach((b) => { if (SRS.getGen(state.deck.id, b.dataset.rev)) b.classList.add('done'); });
  }

  /* ---------------- SUMMARY & NOTES (quick read) ---------------- */
  async function renderSummary() {
    state.view = 'summary';
    shell('📄 Summary & Notes', `<div class="seg seg--wrap" id="sumTabs"><button data-k="onepage" class="is-active">Summary</button><button data-k="notes">Notes</button><button data-k="definitions">Definitions</button></div><div class="st-md" id="sumOut"></div>`);
    showSummary('onepage');
  }
  async function showSummary(key) {
    state.modal.querySelectorAll('#sumTabs button').forEach((b) => b.classList.toggle('is-active', b.dataset.k === key));
    const out = $('sumOut');
    let acc = SRS.getGen(state.deck.id, key);
    if (acc) { out.innerHTML = `<div class="st-md">${md(acc)}</div>`; addCopy(out); return; }
    await genRevision(key, out);
  }

  /* ---------------- INSIGHTS ---------------- */
  function renderInsights() {
    state.view = 'insights';
    const i = SRS.insights();
    const stat = (b, s) => `<div class="ins-stat"><b>${b}</b><small>${s}</small></div>`;
    const toprow = (x) => `<div class="tb-row"><span>${escHtml(x.topic)}</span><div class="tb-bar ${x.acc < 60 ? 'lo' : x.acc < 80 ? 'mid' : 'hi'}"><i style="width:${x.acc}%"></i></div><b>${x.acc}%</b></div>`;
    shell('📊 Study Insights', `
      <div class="ins-rank">
        <div><span class="st-rank-name">${escHtml(i.rankName)}</span><div class="st-xpbar"><i style="width:${i.pct}%"></i></div><small>${i.xp} XP${i.max ? ' · MAX rank' : ` · ${i.span - i.into} to ${escHtml(i.nextName)}`}</small></div>
        <div class="ins-ret"><div class="qz-score__ring" style="--p:${i.retention}"><span>${i.retention}%</span></div><small>retention</small></div>
      </div>
      <div class="ins-grid">
        ${stat(i.pdfsStudied, 'PDFs studied')}
        ${stat(i.questionsAnswered, 'questions answered')}
        ${stat(i.flashcardsReviewed, 'cards reviewed')}
        ${stat(SRS.fmtTime(i.studyTimeMs), 'study time')}
        ${stat(i.totalCards, 'flashcards')}
        ${stat(i.mastered, 'mastered')}
      </div>
      <div class="st-two">
        <div><h4 class="st-h">Strongest topics</h4><div class="tb">${i.strongest.length ? i.strongest.map(toprow).join('') : '<p class="st-hint">Take a few quizzes.</p>'}</div></div>
        <div><h4 class="st-h">Weakest topics</h4><div class="tb">${i.weakest.length ? i.weakest.map(toprow).join('') : '<p class="st-hint">No weak spots yet.</p>'}</div></div>
      </div>`);
  }

  /* ---------------- BOSS BATTLE ---------------- */
  function renderBossSetup() {
    state.view = 'boss-setup';
    const subject = state.doc.name.replace(/\.pdf$/i, '');
    shell('⚔️ Knowledge Boss Battle', `
      <div class="boss-card">
        <div class="boss-warn">⚠️ KNOWLEDGE BOSS BATTLE</div>
        <table class="boss-tbl">
          <tr><td>Subject</td><td>${escHtml(subject)}</td></tr>
          <tr><td>Questions</td><td id="bossN">25</td></tr>
          <tr><td>Time</td><td id="bossTime">20 min</td></tr>
          <tr><td>Difficulty</td><td>Adaptive</td></tr>
          <tr><td>Reward</td><td>+1000 XP &nbsp;·&nbsp; Rank ↑</td></tr>
        </table>
        <div class="st-field"><label>Battle size</label>
          <div class="seg" id="bossSize">
            <button data-n="15" data-t="12">Skirmish · 15</button>
            <button data-n="25" data-t="20" class="is-active">Standard · 25</button>
            <button data-n="50" data-t="45">Full · 50</button>
          </div>
        </div>
        <p class="st-hint">Questions combine topics and hide traps. Difficulty adapts to how you're doing. Pass at 60% to claim the reward.</p>
        <button class="st-cta st-cta--accent" data-act="boss-start">⚔️ Begin battle</button>
      </div>`);
  }
  async function startBoss(n, minutes) {
    state.view = 'boss-run';
    shell('⚔️ Boss Battle', loading('Summoning the boss…'));
    const subject = state.doc.name.replace(/\.pdf$/i, '');
    state.boss = {
      n, total: n, subject, i: 0, correct: 0, answers: [], perTopic: {}, missed: [],
      endAt: Date.now() + minutes * 60000, qs: [], wave: 0, recentOk: [], done: false,
    };
    await loadBossWave();           // first wave
    if (!state.boss.qs.length) { setBody(`<div class="st-err">The boss didn't show. <button class="st-cta" data-act="boss">Retry</button></div>`); return; }
    startBossTimer();
    showBossQ();
  }
  function bossDifficulty() {
    const b = state.boss;
    const recent = b.recentOk.slice(-4);
    const rate = recent.length ? recent.filter(Boolean).length / recent.length : 0.5;
    if (b.i < 3) return 'Intermediate';
    if (rate >= 0.75) return 'Nightmare';
    if (rate >= 0.5) return 'Advanced';
    if (rate >= 0.25) return 'Intermediate';
    return 'Beginner';
  }
  async function loadBossWave() {
    const b = state.boss;
    const want = Math.min(10, b.total - b.qs.length);
    if (want <= 0) return;
    const diff = bossDifficulty();
    const focus = SRS.weakTopics(state.deck.id).concat(SRS.weakCardTopics(state.deck.id));
    const prompt =
`Boss-battle quiz on "${b.subject}". ${diffGuidance(diff)}
Write ${want} hard but FAIR multiple-choice questions as a JSON array ONLY. Combine multiple topics, add believable traps and misleading distractors, require reasoning. Never impossible.
Each: {"type":"mcq","topic":"..","q":"..","options":["A","B","C","D"],"answer":<0-based>,"explanation":".."}.${focus.length ? '\nFavor these weak topics: ' + focus.slice(0, 6).join(', ') + '.' : ''}

DOCUMENT:
${docText()}`;
    const arr = await genQuestionsRaw(prompt, diff);
    b.qs.push(...arr);
  }
  async function genQuestionsRaw(prompt, diff) {
    const arr = await genArray(prompt, { temperature: diff === 'Nightmare' ? 0.6 : 0.45 });
    return arr.map((q) => ({
      type: 'mcq', topic: String(q.topic || 'General').slice(0, 60) || 'General',
      q: String(q.q || q.question || '').trim(),
      options: Array.isArray(q.options) ? q.options.map(String) : null,
      answer: typeof q.answer === 'number' ? q.answer : 0, explanation: String(q.explanation || '').trim(),
    })).filter((q) => q.q && q.options && q.options.length >= 2);
  }
  let _bossT = null;
  function clearBossTimer() { if (_bossT) { clearInterval(_bossT); _bossT = null; } }
  function startBossTimer() {
    clearBossTimer();
    _bossT = setInterval(() => {
      const b = state.boss; if (!b || b.done) return clearBossTimer();
      const left = b.endAt - Date.now();
      const el = $('bossClock');
      if (el) {
        const s = Math.max(0, Math.floor(left / 1000));
        el.textContent = String(Math.floor(s / 60)).padStart(2, '0') + ':' + String(s % 60).padStart(2, '0');
        el.classList.toggle('low', left < 60000);
      }
      if (left <= 0) { clearBossTimer(); finishBoss(true); }
    }, 250);
  }
  async function showBossQ() {
    const b = state.boss;
    if (b.i >= b.total) return finishBoss(false);
    if (b.i >= b.qs.length) {                 // need the next adaptive wave
      setBody(loading('The boss adapts…'));
      await loadBossWave();
      if (b.i >= b.qs.length) return finishBoss(false);
    }
    const q = b.qs[b.i];
    shell('⚔️ Boss Battle', `
      <div class="boss-hud">
        <div class="boss-hp"><span>BOSS HP</span><div class="hp-bar"><i style="width:${Math.max(0, 100 - Math.round((b.i / b.total) * 100))}%"></i></div></div>
        <div class="boss-clock" id="bossClock">--:--</div>
      </div>
      <div class="qz-top"><span class="st-badge">${escHtml(q.topic)}</span><span class="fc-prog">Q ${b.i + 1} / ${b.total}</span><span class="boss-streak">${'🔥'.repeat(Math.min(5, streak(b)))}</span></div>
      <div class="qz-q">${md(q.q)}</div>
      <div class="qz-opts" id="qzOpts">${q.options.map((o, j) => `<button class="qz-opt" data-bj="${j}">${escHtml(o)}</button>`).join('')}</div>`);
  }
  function streak(b) { let n = 0; for (let i = b.answers.length - 1; i >= 0; i--) { if (b.answers[i]) n++; else break; } return n; }
  function answerBoss(j) {
    const b = state.boss; const q = b.qs[b.i];
    const ok = j === q.answer;
    b.answers.push(ok); b.recentOk.push(ok);
    if (ok) b.correct++; else b.missed.push(q);
    const t = b.perTopic[q.topic] || (b.perTopic[q.topic] = { correct: 0, total: 0 });
    t.total++; if (ok) t.correct++;
    const opts = $('qzOpts');
    if (opts) {
      opts.querySelectorAll('.qz-opt').forEach((btn) => {
        btn.disabled = true; const bj = +btn.dataset.bj;
        if (bj === q.answer) btn.classList.add('right');
        if (bj === j && !ok) btn.classList.add('wrong');
      });
      const note = document.createElement('div'); note.className = 'qz-after';
      note.innerHTML = `<div class="fc-verdict ${ok ? 'ok' : 'no'}">${ok ? '✓ Hit!' : '✗ Blocked'}</div>${q.explanation ? `<div class="fc-explain">${md(q.explanation)}</div>` : ''}<button class="st-cta" data-act="boss-next">${b.i + 1 >= b.total ? 'Finish' : 'Next'}</button>`;
      $('stBody').appendChild(note);
    }
  }
  function nextBoss() { state.boss.i++; showBossQ(); }
  function finishBoss(timedOut) {
    const b = state.boss; if (!b || b.done) return; b.done = true; clearBossTimer();
    const answered = b.answers.length;
    const acc = answered ? Math.round((b.correct / answered) * 100) : 0;
    const passed = acc >= 60 && answered >= Math.ceil(b.total * 0.6);
    // record as a quiz too (feeds mastery + interconnection)
    SRS.recordQuiz(state.deck.id, { difficulty: 'Boss', qtype: 'Boss', total: answered, correct: b.correct, perTopic: b.perTopic, missed: b.missed.map((m) => m.q) });
    let reward = null;
    if (passed) reward = SRS.addXP(1000);
    SRS.flush();
    const ri = SRS.rankInfo();
    shell('⚔️ Battle Over', `
      <div class="boss-result ${passed ? 'win' : 'lose'}">
        <div class="boss-result__big">${passed ? '🏆' : '💀'}</div>
        <h2>${passed ? 'VICTORY' : timedOut ? "TIME'S UP" : 'DEFEATED'}</h2>
        <div class="qz-score__ring" style="--p:${acc}"><span>${acc}%</span></div>
        <p>${b.correct} / ${answered} correct${timedOut ? ' (ran out of time)' : ''}</p>
        ${passed ? `<div class="boss-reward">+1000 XP${reward && reward.leveled ? ` · RANK UP → <b>${escHtml(ri.rankName)}</b>` : ''}</div>` : `<p class="st-hint">Reach 60% to claim +1000 XP. Regroup and try again.</p>`}
        <div class="st-xpbar big"><i style="width:${ri.pct}%"></i></div><small>${escHtml(ri.rankName)} · ${ri.xp} XP</small>
        ${b.missed.length ? `<button class="st-cta st-cta--accent" data-act="boss-cards">+ Flashcards from ${b.missed.length} miss${b.missed.length === 1 ? '' : 'es'}</button>` : ''}
        <button class="st-cta st-cta--ghost" data-act="boss">Rematch</button>
        <button class="st-cta st-cta--ghost" data-act="home">Leave</button>
      </div>`);
  }
  async function bossCards() {
    const b = state.boss; if (!b || !b.missed.length) return;
    state.quiz = { missed: b.missed };          // reuse the mistake->cards path
    await cardsFromMistakes();
  }

  /* ---------------- copy buttons ---------------- */
  function addCopy(root) {
    root.querySelectorAll('pre').forEach((pre) => {
      if (pre.querySelector('.copy-btn')) return;
      const btn = document.createElement('button'); btn.className = 'copy-btn'; btn.textContent = 'copy';
      btn.addEventListener('click', () => { const code = pre.querySelector('code'); navigator.clipboard.writeText(code ? code.innerText : pre.innerText); btn.textContent = 'copied'; setTimeout(() => (btn.textContent = 'copy'), 1200); });
      pre.appendChild(btn);
    });
  }
  function toast(m) { if (window.__toast) window.__toast(m); }

  /* ---------------- routing ---------------- */
  const routes = {
    home: renderHome, flash: renderFlashMenu, quiz: () => renderQuizSetup(),
    revision: renderRevision, insights: renderInsights, summary: renderSummary, boss: renderBossSetup,
  };
  function go(view) { (routes[view] || renderHome)(); }

  function onClick(e) {
    const el = e.target.closest('[data-act],[data-grade],[data-tf],[data-self],[data-j],[data-bj],[data-rev],[data-n],[data-v],[data-k],[data-diff]');
    if (!el || !state.modal.contains(el)) return;

    // segmented selectors
    if (el.dataset.n && el.parentElement.id === 'stFlashN') { _flashN = +el.dataset.n; el.parentElement.querySelectorAll('button').forEach((b) => b.classList.toggle('is-active', b === el)); return; }
    if (el.parentElement && el.parentElement.id === 'qzDiff') { state.quizCfg.diff = el.dataset.v; const h = $('qzDiffHint'); if (h) h.textContent = diffHint(el.dataset.v); el.parentElement.querySelectorAll('button').forEach((b) => b.classList.toggle('is-active', b === el)); return; }
    if (el.parentElement && el.parentElement.id === 'qzType') { state.quizCfg.qtype = el.dataset.v; el.parentElement.querySelectorAll('button').forEach((b) => b.classList.toggle('is-active', b === el)); return; }
    if (el.parentElement && el.parentElement.id === 'qzN') { state.quizCfg.n = +el.dataset.v; el.parentElement.querySelectorAll('button').forEach((b) => b.classList.toggle('is-active', b === el)); return; }
    if (el.parentElement && el.parentElement.id === 'bossSize') { el.parentElement.querySelectorAll('button').forEach((b) => b.classList.toggle('is-active', b === el)); $('bossN').textContent = el.dataset.n; $('bossTime').textContent = el.dataset.t + ' min'; return; }
    if (el.dataset.k && el.parentElement.id === 'sumTabs') { showSummary(el.dataset.k); return; }

    if (el.dataset.grade) return gradeCard(el.dataset.grade);
    if (el.dataset.tf) return revealCard(el.dataset.tf === 'true');
    if (el.dataset.self) return selfGrade(el.dataset.self === '1');
    if (el.dataset.j != null && el.classList.contains('qz-opt')) return answerMCQ(+el.dataset.j, false);
    if (el.dataset.bj != null) return answerBoss(+el.dataset.bj);
    if (el.dataset.rev) return genRevision(el.dataset.rev);

    const a = el.dataset.act;
    switch (a) {
      case 'close': return close();
      case 'home': return go('home');
      case 'flash': return renderFlashMenu();
      case 'flash-gen': return generateFlashcards();
      case 'flash-more': return generateFlashcards({ n: 12 });
      case 'review-due': return startReview(SRS.dueCards(state.deck.id));
      case 'review-all': return startReview(SRS.deckCards(state.deck.id));
      case 'reveal': return revealCard();
      case 'quiz': return renderQuizSetup();
      case 'quiz-start': return startQuiz(state.quizCfg);
      case 'quiz-harder': return startQuiz(Object.assign(state.quizCfg, { diff: el.dataset.diff }));
      case 'quiz-remedial': return startQuiz(Object.assign({}, state.quizCfg, { diff: 'Beginner', n: 8 }), { weakTopics: SRS.weakTopics(state.deck.id, 70) });
      case 'quiz-weak': return startQuiz(state.quizCfg, { weakTopics: SRS.weakTopics(state.deck.id, 70) });
      case 'qz-reveal': return revealModel();
      case 'qz-next': return nextQuestion();
      case 'cards-from-miss': return cardsFromMistakes();
      case 'revision': return renderRevision();
      case 'rev-all': return buildFullPack();
      case 'insights': return renderInsights();
      case 'summary': return renderSummary();
      case 'boss': return renderBossSetup();
      case 'boss-start': { const sz = state.modal.querySelector('#bossSize .is-active'); return startBoss(+(sz ? sz.dataset.n : 25), +(sz ? sz.dataset.t : 20)); }
      case 'boss-next': return nextBoss();
      case 'boss-cards': return bossCards();
    }
  }

  /* ---------------- lifecycle ---------------- */
  function open(doc) {
    if (!doc || !doc.text) { toast('Load a PDF first.'); return; }
    state.doc = doc;
    state.deck = SRS.ensureDeck(doc.name, doc.pages);
    state.sessionStart = Date.now();
    state.modal = $('studyModal');
    state.modal.hidden = false;
    renderHome();
  }
  function close() {
    if (state.deck && state.sessionStart) SRS.addStudyTime(state.deck.id, Date.now() - state.sessionStart);
    clearRapid(); clearBossTimer(); SRS.flush();
    if (state.modal) state.modal.hidden = true;
    state.sessionStart = 0;
  }
  function isOpen() { return state.modal && !state.modal.hidden; }

  function init() {
    state.modal = $('studyModal');
    if (!state.modal) return;
    state.modal.addEventListener('click', (e) => { if (e.target === state.modal) close(); else onClick(e); });
  }

  window.Study = { init, open, close, isOpen };
})();
