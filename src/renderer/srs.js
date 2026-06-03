'use strict';
/* ============================================================
   JARVIS — Study data layer (spaced repetition + mastery)
   Pure logic + localStorage. No DOM. Exposed as window.SRS.

   Owns: decks (one per studied PDF), typed flashcards with SM-2
   scheduling + 0-100 memory strength, quiz history, weak/strong
   topic mastery, global study stats, and XP/rank gamification.

   The whole store is one JSON object under localStorage 'jarvis.study'.
   ============================================================ */
(function () {
  const KEY = 'jarvis.study';
  const DAY = 86400000;
  const now = () => Date.now();

  /* ---- card types ---- */
  const CARD_TYPES = ['basic', 'cloze', 'reverse', 'truefalse', 'link', 'scenario', 'mistake'];
  const TYPE_LABEL = {
    basic: 'Recall', cloze: 'Fill-in-blank', reverse: 'Reverse', truefalse: 'True / False',
    link: 'Concept Link', scenario: 'Scenario', mistake: 'Find the Bug',
  };

  /* ---- store load/save ---- */
  function blank() {
    return {
      decks: {},                 // docId -> Deck
      stats: { pdfsStudied: 0, questionsAnswered: 0, flashcardsReviewed: 0, studyTimeMs: 0, correct: 0 },
      xp: 0, rank: 0,            // rank is an index into RANKS
      version: 1,
    };
  }
  let store = null;
  function load() {
    if (store) return store;
    try { store = JSON.parse(localStorage.getItem(KEY)) || blank(); }
    catch { store = blank(); }
    if (!store.decks) store = blank();
    return store;
  }
  let _saveT = null;
  function save() {
    if (_saveT) return;                 // debounce bursty writes (review sessions)
    _saveT = setTimeout(() => {
      _saveT = null;
      try { localStorage.setItem(KEY, JSON.stringify(store)); } catch {}
    }, 150);
  }
  function flush() { if (_saveT) { clearTimeout(_saveT); _saveT = null; } try { localStorage.setItem(KEY, JSON.stringify(store)); } catch {} }

  /* ---- ids ---- */
  const slug = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48);
  function deckId(name, pages) { return slug(name) + '-' + (pages || 0); }
  let _n = 0;
  const uid = (p) => p + Date.now().toString(36) + (_n++).toString(36) + Math.random().toString(36).slice(2, 5);

  /* ---- decks ---- */
  function getDeck(id) { return load().decks[id] || null; }
  function allDecks() { return Object.values(load().decks); }
  function ensureDeck(name, pages) {
    const s = load();
    const id = deckId(name, pages);
    if (!s.decks[id]) {
      s.decks[id] = {
        id, name, pages: pages || 0, createdAt: now(),
        cards: [], gen: {}, quizHistory: [], topics: {}, studyTimeMs: 0, lastStudied: now(),
      };
      s.stats.pdfsStudied = Object.keys(s.decks).length;
      save();
    }
    s.decks[id].lastStudied = now();
    return s.decks[id];
  }
  function setGen(deckId, key, value) {
    const d = getDeck(deckId); if (!d) return;
    d.gen[key] = { text: value, at: now() };
    save();
  }
  function getGen(deckId, key) { const d = getDeck(deckId); return d && d.gen[key] ? d.gen[key].text : null; }

  /* ---- cards ---- */
  function normalizeCard(raw) {
    const type = CARD_TYPES.includes(raw.type) ? raw.type : 'basic';
    const c = {
      id: uid('c'), type,
      topic: String(raw.topic || 'General').trim().slice(0, 60) || 'General',
      front: String(raw.front || raw.q || raw.statement || raw.text || '').trim(),
      back: String(raw.back || raw.answer || raw.a || '').trim(),
      explain: String(raw.explanation || raw.explain || '').trim(),
      // SM-2 / mastery state
      ease: 2.5, interval: 0, reps: 0, lapses: 0, reviewCount: 0,
      lastReviewed: 0, nextReviewDate: 0, strength: 0, createdAt: now(),
    };
    if (type === 'cloze') {
      // text with blanks ("___") + answer(s)
      c.front = String(raw.text || raw.front || '').replace(/_{2,}/g, '____');
      c.back = String(raw.answer || raw.back || '').trim();
    }
    if (type === 'truefalse') {
      c.front = String(raw.statement || raw.front || raw.q || '').trim();
      const a = raw.answer;
      c.tf = (a === true || a === 'true' || /^t(rue)?$/i.test(String(a)));
      c.back = c.tf ? 'True' : 'False';
    }
    return c.front ? c : null;
  }
  function addCards(deckId, rawCards, opts = {}) {
    const d = getDeck(deckId); if (!d || !Array.isArray(rawCards)) return 0;
    const seen = new Set(d.cards.map((c) => (c.front || '').toLowerCase().replace(/\s+/g, ' ').trim()));
    let added = 0;
    for (const raw of rawCards) {
      const c = normalizeCard(raw || {});
      if (!c) continue;
      const k = c.front.toLowerCase().replace(/\s+/g, ' ').trim();
      if (seen.has(k)) continue;                 // dedup by front text
      seen.add(k);
      if (opts.priority) c.priority = true;      // e.g. cards born from quiz mistakes
      d.cards.push(c);
      added++;
    }
    save();
    return added;
  }
  function deckCards(deckId) { const d = getDeck(deckId); return d ? d.cards : []; }

  // current strength with light overdue decay applied (never mutates store)
  function liveStrength(c) {
    if (!c.lastReviewed) return c.strength || 0;
    const overdueDays = Math.max(0, (now() - (c.nextReviewDate || c.lastReviewed)) / DAY);
    return Math.max(0, Math.round((c.strength || 0) - overdueDays * 1.5));
  }
  function strengthBand(v) {
    if (v >= 80) return { label: 'Mastered', cls: 'mastered' };
    if (v >= 50) return { label: 'Strong', cls: 'strong' };
    if (v >= 20) return { label: 'Learning', cls: 'learning' };
    return { label: 'Weak', cls: 'weak' };
  }
  function dueCards(deckId) {
    const t = now();
    return deckCards(deckId).filter((c) => !c.nextReviewDate || c.nextReviewDate <= t);
  }

  /* ---- SM-2 review ---- grade: 'again'|'hard'|'good'|'easy' */
  const STRENGTH_DELTA = { again: -35, hard: +6, good: +16, easy: +26 };
  function review(deckId, cardId, grade) {
    const d = getDeck(deckId); if (!d) return null;
    const c = d.cards.find((x) => x.id === cardId); if (!c) return null;
    const g = ['again', 'hard', 'good', 'easy'].includes(grade) ? grade : 'good';

    c.reviewCount = (c.reviewCount || 0) + 1;
    c.lastReviewed = now();

    if (g === 'again') {
      c.reps = 0; c.lapses = (c.lapses || 0) + 1;
      c.ease = Math.max(1.3, c.ease - 0.2);
      c.interval = 0;
      c.nextReviewDate = now() + 6 * 60000;          // ~6 min — re-see this session
    } else {
      if (g === 'hard') {
        c.ease = Math.max(1.3, c.ease - 0.15);
        c.interval = c.interval ? Math.max(1, Math.round(c.interval * 1.2)) : 1;
      } else if (g === 'good') {
        c.interval = c.reps === 0 ? 1 : c.reps === 1 ? 3 : Math.round((c.interval || 1) * c.ease);
      } else { // easy
        c.ease = c.ease + 0.15;
        c.interval = Math.max(4, Math.round((c.interval || 1) * c.ease * 1.3));
      }
      c.reps = (c.reps || 0) + 1;
      c.nextReviewDate = now() + c.interval * DAY;
    }
    c.strength = Math.max(0, Math.min(100, (c.strength || 0) + STRENGTH_DELTA[g]));

    const s = load();
    s.stats.flashcardsReviewed = (s.stats.flashcardsReviewed || 0) + 1;
    bumpTopic(d, c.topic, g !== 'again');
    addXP(g === 'again' ? 1 : g === 'easy' ? 6 : 4);
    save();
    return c;
  }

  /* ---- topic mastery ---- */
  function bumpTopic(deck, topic, correct) {
    topic = topic || 'General';
    const t = deck.topics[topic] || (deck.topics[topic] = { correct: 0, total: 0 });
    t.total++; if (correct) t.correct++;
  }
  function topicMastery(deckId) {
    const d = getDeck(deckId); if (!d) return [];
    return Object.entries(d.topics).map(([topic, t]) => ({
      topic, total: t.total, correct: t.correct,
      acc: t.total ? Math.round((t.correct / t.total) * 100) : 0,
    })).sort((a, b) => a.acc - b.acc);
  }
  function weakTopics(deckId, threshold = 60) {
    return topicMastery(deckId).filter((t) => t.total >= 1 && t.acc < threshold).map((t) => t.topic);
  }
  function strongTopics(deckId, threshold = 80) {
    return topicMastery(deckId).filter((t) => t.total >= 1 && t.acc >= threshold).map((t) => t.topic);
  }
  // topics whose flashcards are weak (drives quiz bias: weak cards -> more quiz Qs)
  function weakCardTopics(deckId) {
    const d = getDeck(deckId); if (!d) return [];
    const agg = {};
    for (const c of d.cards) {
      const t = c.topic || 'General';
      (agg[t] || (agg[t] = [])).push(liveStrength(c));
    }
    return Object.entries(agg)
      .map(([t, arr]) => ({ topic: t, avg: arr.reduce((a, b) => a + b, 0) / arr.length }))
      .filter((x) => x.avg < 50).sort((a, b) => a.avg - b.avg).map((x) => x.topic);
  }

  /* ---- quizzes ---- */
  function recordQuiz(deckId, result) {
    const d = getDeck(deckId); if (!d) return;
    // result: { difficulty, qtype, total, correct, perTopic:{topic:{correct,total}}, missed:[...], at }
    result.at = now();
    result.accuracy = result.total ? Math.round((result.correct / result.total) * 100) : 0;
    d.quizHistory.push(result);
    if (d.quizHistory.length > 50) d.quizHistory = d.quizHistory.slice(-50);
    for (const [topic, t] of Object.entries(result.perTopic || {})) {
      const dt = d.topics[topic] || (d.topics[topic] = { correct: 0, total: 0 });
      dt.correct += t.correct; dt.total += t.total;
    }
    const s = load();
    s.stats.questionsAnswered = (s.stats.questionsAnswered || 0) + (result.total || 0);
    s.stats.correct = (s.stats.correct || 0) + (result.correct || 0);
    addXP(result.correct * 10 + (result.accuracy >= 90 ? 50 : 0));
    save();
    return result;
  }
  function lastQuizDifficulty(deckId) {
    const d = getDeck(deckId);
    if (!d || !d.quizHistory.length) return null;
    return d.quizHistory[d.quizHistory.length - 1].difficulty;
  }
  // adaptive: 2+ consecutive sub-50% results on same difficulty => suggest remediation
  function strugglingStreak(deckId) {
    const d = getDeck(deckId); if (!d) return 0;
    let n = 0;
    for (let i = d.quizHistory.length - 1; i >= 0; i--) {
      if (d.quizHistory[i].accuracy < 50) n++; else break;
    }
    return n;
  }

  /* ---- gamification ---- */
  const RANKS = [
    'Novice', 'Apprentice', 'Adept', 'Specialist', 'Expert',
    'Master', 'Grandmaster', 'Sage', 'Legend',
  ];
  // XP needed to reach rank i (cumulative)
  function rankThreshold(i) { return Math.round(500 * i * (i + 1) / 2); } // 0,500,1500,3000,...
  function addXP(n) {
    const s = load();
    s.xp = (s.xp || 0) + Math.max(0, Math.round(n));
    let r = 0;
    while (r < RANKS.length - 1 && s.xp >= rankThreshold(r + 1)) r++;
    const leveled = r > (s.rank || 0);
    s.rank = r;
    save();
    return { xp: s.xp, rank: r, rankName: RANKS[r], leveled };
  }
  function rankInfo() {
    const s = load();
    const r = s.rank || 0;
    const cur = rankThreshold(r), next = rankThreshold(r + 1);
    return {
      xp: s.xp || 0, rank: r, rankName: RANKS[r],
      nextName: RANKS[Math.min(RANKS.length - 1, r + 1)],
      into: (s.xp || 0) - cur, span: Math.max(1, next - cur),
      pct: Math.min(100, Math.round((((s.xp || 0) - cur) / Math.max(1, next - cur)) * 100)),
      max: r >= RANKS.length - 1,
    };
  }

  /* ---- study time ---- */
  function addStudyTime(deckId, ms) {
    if (!ms || ms < 0) return;
    const s = load();
    s.stats.studyTimeMs = (s.stats.studyTimeMs || 0) + ms;
    const d = getDeck(deckId); if (d) d.studyTimeMs = (d.studyTimeMs || 0) + ms;
    save();
  }

  /* ---- global insights ---- */
  function insights() {
    const s = load();
    const decks = allDecks();
    let cards = 0, mastered = 0, strengthSum = 0;
    const topicAgg = {};
    for (const d of decks) {
      for (const c of d.cards) {
        cards++; const st = liveStrength(c); strengthSum += st;
        if (st >= 80) mastered++;
      }
      for (const [t, v] of Object.entries(d.topics)) {
        const a = topicAgg[t] || (topicAgg[t] = { correct: 0, total: 0 });
        a.correct += v.correct; a.total += v.total;
      }
    }
    const topics = Object.entries(topicAgg).map(([topic, v]) => ({
      topic, acc: v.total ? Math.round((v.correct / v.total) * 100) : 0, total: v.total,
    }));
    const retention = cards ? Math.round(strengthSum / cards) : 0;
    return {
      pdfsStudied: decks.length,
      questionsAnswered: s.stats.questionsAnswered || 0,
      flashcardsReviewed: s.stats.flashcardsReviewed || 0,
      studyTimeMs: s.stats.studyTimeMs || 0,
      retention, totalCards: cards, mastered,
      strongest: topics.filter((t) => t.total >= 2).sort((a, b) => b.acc - a.acc).slice(0, 5),
      weakest: topics.filter((t) => t.total >= 2).sort((a, b) => a.acc - b.acc).slice(0, 5),
      ...rankInfo(),
    };
  }

  function fmtTime(ms) {
    const m = Math.round((ms || 0) / 60000);
    if (m < 60) return m + 'm';
    return Math.floor(m / 60) + 'h ' + (m % 60) + 'm';
  }

  window.SRS = {
    CARD_TYPES, TYPE_LABEL, RANKS,
    load, flush, save,
    ensureDeck, getDeck, allDecks, deckId, setGen, getGen,
    addCards, deckCards, dueCards, review, normalizeCard,
    liveStrength, strengthBand,
    topicMastery, weakTopics, strongTopics, weakCardTopics,
    recordQuiz, lastQuizDifficulty, strugglingStreak,
    addXP, rankInfo, addStudyTime, insights, fmtTime, uid,
  };
})();
