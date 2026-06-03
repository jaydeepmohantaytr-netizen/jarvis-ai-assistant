/* Throwaway smoke test for the renderer Study data layer (srs.js) +
   load-check for study.js. Stubs the browser globals, then exercises the
   spaced-repetition / mastery / XP logic. Run: node voice/_srs_smoke.cjs */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

// --- minimal browser stubs ---
const mem = {};
const localStorage = {
  getItem: (k) => (k in mem ? mem[k] : null),
  setItem: (k, v) => { mem[k] = String(v); },
  removeItem: (k) => { delete mem[k]; },
};
const win = {};
const document = { getElementById: () => null, querySelectorAll: () => [], addEventListener() {} };
const sandbox = { window: win, localStorage, document, console, setTimeout, clearTimeout, Date, Math, JSON };
sandbox.window = win; vm.createContext(sandbox);

const R = path.join(__dirname, '..', 'src', 'renderer');
function loadInto(file) {
  const code = fs.readFileSync(path.join(R, file), 'utf8');
  vm.runInContext(code, sandbox, { filename: file });
}

let fail = 0;
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fail++; };

loadInto('srs.js');
ok(win.SRS, 'srs.js loaded, window.SRS exposed');
win.renderMarkdown = (s) => s;     // study.js needs this defined
loadInto('study.js');
ok(win.Study && typeof win.Study.open === 'function', 'study.js loaded, window.Study exposed');

const SRS = win.SRS;
const deck = SRS.ensureDeck('Test.pdf', 10);
ok(deck && deck.id, 'ensureDeck creates a deck');

// add typed cards (incl. duplicate that should be deduped)
const added = SRS.addCards(deck.id, [
  { type: 'basic', topic: 'Lists', front: 'What is a list?', back: 'ordered mutable' },
  { type: 'cloze', topic: 'Syntax', text: 'Python uses ____ for indentation', answer: 'whitespace' },
  { type: 'truefalse', topic: 'Tuples', statement: 'Tuples are mutable', answer: false, explanation: 'immutable' },
  { type: 'mistake', topic: 'Tuples', front: 'numbers=(1,2,3); numbers[0]=5', back: 'tuples are immutable' },
  { type: 'basic', topic: 'Lists', front: 'What is a list?', back: 'dup' }, // duplicate front
]);
ok(added === 4, 'addCards added 4 unique cards (deduped 1), got ' + added);

const cards = SRS.deckCards(deck.id);
const tf = cards.find((c) => c.type === 'truefalse');
ok(tf && tf.tf === false && tf.back === 'False', 'truefalse normalized (answer false)');
const cloze = cards.find((c) => c.type === 'cloze');
ok(cloze && /____/.test(cloze.front) && cloze.back === 'whitespace', 'cloze normalized with blank + answer');

// all new cards are due
ok(SRS.dueCards(deck.id).length === 4, 'new cards are all due');

// review: SM-2 scheduling + strength
const c0 = cards[0];
SRS.review(deck.id, c0.id, 'good');
ok(c0.reps === 1 && c0.interval === 1 && c0.nextReviewDate > Date.now(), 'good review: reps=1, interval=1 day');
ok(c0.strength === 16, 'strength after one good = 16, got ' + c0.strength);
SRS.review(deck.id, c0.id, 'easy');
ok(c0.reps === 2 && c0.ease > 2.5, 'easy review bumps ease + reps');
SRS.review(deck.id, c0.id, 'again');
ok(c0.reps === 0 && c0.lapses === 1 && c0.interval === 0, 'again review resets reps + records lapse');
ok(c0.nextReviewDate - Date.now() < 10 * 60000, 'again reschedules within ~minutes (same session)');

const band = SRS.strengthBand(SRS.liveStrength(c0));
ok(band && band.label, 'strengthBand returns a label: ' + band.label);

// quiz recording -> mastery + weak topics
SRS.recordQuiz(deck.id, { difficulty: 'Intermediate', qtype: 'MCQ', total: 4, correct: 1,
  perTopic: { Lists: { correct: 0, total: 2 }, Tuples: { correct: 1, total: 2 } }, missed: [] });
const weak = SRS.weakTopics(deck.id);
ok(weak.includes('Lists'), 'weakTopics flags Lists (0/2): ' + JSON.stringify(weak));

// XP + rank
const before = SRS.rankInfo().xp;
const r = SRS.addXP(1000);
ok(r.xp === before + 1000, 'addXP increments XP');
ok(r.rankName && SRS.RANKS.includes(r.rankName), 'rank resolves to a name: ' + r.rankName);

// insights aggregate
const ins = SRS.insights();
ok(ins.totalCards === 4 && ins.pdfsStudied === 1, 'insights aggregates cards + pdfs');
ok(typeof ins.retention === 'number', 'insights retention is numeric: ' + ins.retention);
ok(SRS.fmtTime(3720000) === '1h 2m', 'fmtTime formats h/m: ' + SRS.fmtTime(3720000));

console.log(fail ? `\n${fail} CHECK(S) FAILED` : '\nALL SRS CHECKS PASSED');
process.exit(fail ? 1 : 0);
