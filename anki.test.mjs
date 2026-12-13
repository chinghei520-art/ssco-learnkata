import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import {
  ankiCounts,
  ankiScreenHtml,
  applyAnkiGrade,
  buildAnkiQueue,
  emptyAnkiDeck,
  emptyAnkiSchedule,
  formatInterval,
  importIntoDeck,
  mergeAnkiDecks,
  mergeAnkiSchedules,
  normalizeAnkiSchedule,
  parseAnkiImport,
  parseAnkiTxt,
  parseDeckJson,
  previewAnkiGrades,
  resetAnkiEngine,
  sanitizeSimpleHtml
} from './anki.js';

const fsrsCode = fs.readFileSync(new URL('./vendor/ts-fsrs-6.0.0.umd.js', import.meta.url), 'utf8');
vm.runInThisContext(fsrsCode);
resetAnkiEngine();

const NOW = Date.parse('2026-12-13T08:00:00.000Z');

test('json import keeps the documented fields and strips scripts', () => {
  const parsed = parseDeckJson(JSON.stringify({
    deckName: 'Practice::compare',
    cards: [{
      id: 'card-1',
      deck: 'Practice::compare',
      front: 'What is two plus two?',
      back: '<b>Four</b><script>alert(1)</script><img src="javascript:alert(1)"><a href="javascript:alert(1)">link</a>',
      source: 'notes',
      tags: ['math', 'drill']
    }]
  }));
  assert.equal(parsed.ok, true);
  assert.equal(parsed.deck.deckName, 'Practice::compare');
  assert.equal(parsed.deck.cards.length, 1);
  const card = parsed.deck.cards[0];
  assert.equal(card.id, 'card-1');
  assert.equal(card.deck, 'Practice::compare');
  assert.equal(card.front, 'What is two plus two?');
  assert.match(card.back, /<b>Four<\/b>/);
  assert.doesNotMatch(card.back, /script|alert|javascript/i);
  assert.equal(card.source, 'notes');
  assert.deepEqual(card.tags, ['math', 'drill']);
});

test('empty and invalid decks do not invent cards', () => {
  const empty = parseDeckJson('{"deckName":"","cards":[]}');
  assert.equal(empty.ok, true);
  assert.deepEqual(empty.deck.cards, []);
  assert.equal(emptyAnkiDeck().cards.length, 0);
  const bad = parseDeckJson('{"cards":"no"}');
  assert.equal(bad.ok, false);
  const missing = parseAnkiImport('   ');
  assert.equal(missing.ok, false);
});

test('anki tab text accepts a header row and a plain front-back row', () => {
  const mapped = [
    '#separator:tab',
    '#html:true',
    '#deck:Practice',
    '#guid column:1',
    '#notetype column:2',
    '#deck column:3',
    '#tags column:4',
    'gid-9\tBasic\tPractice\tgeo drill\tCapital of the demo\tParis'
  ].join('\n');
  const parsed = parseAnkiTxt(mapped);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.deck.deckName, 'Practice');
  assert.equal(parsed.deck.cards.length, 1);
  assert.equal(parsed.deck.cards[0].id, 'gid-9');
  assert.equal(parsed.deck.cards[0].deck, 'Practice');
  assert.equal(parsed.deck.cards[0].front, 'Capital of the demo');
  assert.equal(parsed.deck.cards[0].back, 'Paris');
  assert.deepEqual(parsed.deck.cards[0].tags, ['geo', 'drill']);
  const plain = parseAnkiTxt([
    '#separator:Tab',
    '#html:true',
    '#deck:Practice',
    'What is 2+2?\t<b>4</b>\tmath'
  ].join('\n'));
  assert.equal(plain.ok, true);
  assert.equal(plain.deck.cards[0].front, 'What is 2+2?');
  assert.match(plain.deck.cards[0].back, /<b>4<\/b>/);
  assert.deepEqual(plain.deck.cards[0].tags, ['math']);
  const comma = parseAnkiTxt('#separator:comma\nA,B\n');
  assert.equal(comma.ok, false);
});

test('front/back/source/tags header is not a card and tags stay in the tags column', () => {
  const text = [
    '#separator:tab',
    '#html:true',
    '#deck:Demo',
    '#tags column:4',
    'Front\tBack\tSource\tTags',
    'Apple color\t<b>Red</b>\ttextbook\tfruit drill',
    'front\tback\tsource\ttags',
    'Two plus two\tFour\tnotes\tmath'
  ].join('\n');
  const parsed = parseAnkiTxt(text);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.deck.deckName, 'Demo');
  assert.equal(parsed.deck.cards.length, 2);
  assert.equal(parsed.deck.cards[0].front, 'Apple color');
  assert.match(parsed.deck.cards[0].back, /<b>Red<\/b>/);
  assert.deepEqual(parsed.deck.cards[0].tags, ['fruit', 'drill']);
  assert.equal(parsed.deck.cards[0].source, 'textbook');
  assert.equal(parsed.deck.cards[1].front, 'Two plus two');
  assert.deepEqual(parsed.deck.cards[1].tags, ['math']);
  assert.equal(parsed.deck.cards[1].source, 'notes');
  assert.equal(parsed.deck.cards.some((card) => cellIsTitle(card.front)), false);

  const fromHeaderOnly = parseAnkiTxt([
    '#deck:Demo',
    'Front\tBack\tSource\tTags',
    'Capital of the demo\tParis\tatlas\tgeo'
  ].join('\n'));
  assert.equal(fromHeaderOnly.deck.cards.length, 1);
  assert.equal(fromHeaderOnly.deck.cards[0].front, 'Capital of the demo');
  assert.deepEqual(fromHeaderOnly.deck.cards[0].tags, ['geo']);
  assert.equal(fromHeaderOnly.deck.cards[0].source, 'atlas');

  const twoColumn = parseAnkiTxt('Question one\tAnswer one\nQuestion two\tAnswer two');
  assert.equal(twoColumn.ok, true);
  assert.equal(twoColumn.deck.cards.length, 2);
  assert.equal(twoColumn.deck.cards[0].front, 'Question one');
  assert.equal(twoColumn.deck.cards[0].back, 'Answer one');
  assert.deepEqual(twoColumn.deck.cards[0].tags, []);
  assert.equal(twoColumn.deck.cards[1].front, 'Question two');
});

function cellIsTitle(value) {
  return String(value || '').trim().toLowerCase() === 'front';
}

test('simple html keeps formatting and drops event handlers', () => {
  const html = sanitizeSimpleHtml('<b onclick="alert(1)">ok</b><img src="https://example.com/a.png" onerror="alert(1)" alt="pic">');
  assert.match(html, /<b>ok<\/b>/);
  assert.match(html, /src="https:\/\/example.com\/a.png"/);
  assert.match(html, /alt="pic"/);
  assert.doesNotMatch(html, /onerror|onclick|alert/i);
  assert.equal(sanitizeSimpleHtml('hello\nworld'), 'hello<br>world');
});

test('due cards come before new cards and future cards wait', () => {
  const cards = [
    { id: 'b-new', front: 'b', back: 'B' },
    { id: 'a-new', front: 'a', back: 'A' },
    { id: 'due-late', front: 'late', back: 'L' },
    { id: 'due-early', front: 'early', back: 'E' },
    { id: 'waiting', front: 'wait', back: 'W' }
  ];
  const schedule = {
    updatedAt: '',
    entries: [
      { id: 'due-late', dueAt: NOW - 1000, lastReviewAt: NOW - 5000, state: 2, scheduleStatus: 'review', reps: 2, lapses: 0, stability: 3, difficulty: 5, scheduledDays: 1, learningStep: 0 },
      { id: 'due-early', dueAt: NOW - 5000, lastReviewAt: NOW - 9000, state: 2, scheduleStatus: 'review', reps: 3, lapses: 0, stability: 4, difficulty: 4, scheduledDays: 2, learningStep: 0 },
      { id: 'waiting', dueAt: NOW + 86400000, lastReviewAt: NOW - 1000, state: 2, scheduleStatus: 'review', reps: 1, lapses: 0, stability: 8, difficulty: 2, scheduledDays: 8, learningStep: 0 }
    ]
  };
  const queue = buildAnkiQueue(cards, schedule, NOW);
  assert.deepEqual(queue.map((card) => card.id), ['due-early', 'due-late', 'b-new', 'a-new']);
  const counts = ankiCounts(cards, schedule, NOW);
  assert.equal(counts.due, 2);
  assert.equal(counts.fresh, 2);
  assert.equal(counts.waiting, 1);
  assert.equal(counts.nextDueAt, NOW + 86400000);
});

test('schedule is stored apart from card text and uses FSRS-6 intervals', async () => {
  const fsrs = globalThis.FSRS;
  assert.equal(typeof fsrs.DefaultScheduler, 'function');
  const scheduler = await fsrs.DefaultScheduler({
    version: 'FSRS-6',
    desiredRetention: 0.9,
    enableFuzz: false
  });
  const buttons = previewAnkiGrades(emptyAnkiSchedule(), 'card-1', NOW, scheduler);
  assert.deepEqual(buttons.map((btn) => btn.zh), ['重來', '難', '好', '容易']);
  assert.deepEqual(buttons.map((btn) => btn.en), ['Again', 'Hard', 'Good', 'Easy']);
  assert.match(buttons[0].intervalLabel, /分/);
  assert.match(buttons[3].intervalLabel, /天/);
  const gaps = buttons.map((btn) => {
    const card = scheduler.newCard({ now: new Date(NOW), cardId: 'card-1' });
    return scheduler.review({ card, grade: btn.grade, now: new Date(NOW) }).card.dueAt.getTime() - NOW;
  });
  assert.ok(gaps[0] < gaps[1] && gaps[1] < gaps[2] && gaps[2] < gaps[3]);

  let schedule = applyAnkiGrade(emptyAnkiSchedule(), 'card-1', 3, NOW, scheduler);
  assert.equal(schedule.entries.length, 1);
  const entry = schedule.entries[0];
  assert.equal(entry.id, 'card-1');
  assert.equal('front' in entry, false);
  assert.equal('back' in entry, false);
  assert.equal(entry.reps, 1);
  assert.ok(entry.dueAt > NOW);

  const poisoned = normalizeAnkiSchedule({
    entries: [{ ...entry, front: 'SECRET FACE', back: 'SECRET BACK' }]
  });
  assert.equal('front' in poisoned.entries[0], false);
  assert.equal('back' in poisoned.entries[0], false);

  const later = entry.dueAt;
  schedule = applyAnkiGrade(schedule, 'card-1', 1, later, scheduler);
  assert.equal(schedule.entries.length, 1);
  assert.equal(schedule.entries[0].reps, 2);
  assert.ok(schedule.entries[0].dueAt > later);
});

test('import updates card text and leaves the schedule object alone', () => {
  const first = parseDeckJson(JSON.stringify({
    deckName: 'Practice',
    cards: [{ id: 'card-1', deck: 'Practice', front: 'Front A', back: 'Back A', source: 'json', tags: [] }]
  }));
  let deck = importIntoDeck(emptyAnkiDeck(), first.deck, '2026-12-13T08:00:00.000Z');
  const schedule = {
    updatedAt: '2026-12-13T08:05:00.000Z',
    entries: [{ id: 'card-1', cardId: 'card-1', dueAt: NOW + 600000, lastReviewAt: NOW, state: 1, scheduleStatus: 'learning', reps: 1, lapses: 0, stability: 2, difficulty: 3, scheduledDays: 0, learningStep: 1 }]
  };
  const second = parseDeckJson(JSON.stringify({
    deckName: 'Practice',
    cards: [{ id: 'card-1', deck: 'Practice', front: 'Front B', back: 'Back B', source: 'json', tags: ['t'] }]
  }));
  deck = importIntoDeck(deck, second.deck, '2026-12-13T09:00:00.000Z');
  assert.equal(deck.cards.length, 1);
  assert.equal(deck.cards[0].front, 'Front B');
  assert.equal(schedule.entries[0].reps, 1);
  assert.equal(schedule.entries[0].dueAt, NOW + 600000);
  const other = parseDeckJson('{"deckName":"Practice","cards":[{"id":"card-2","front":"Other","back":"Side"}]}');
  const union = mergeAnkiDecks(deck, { ...other.deck, updatedAt: '2026-12-13T10:00:00.000Z' });
  assert.deepEqual(union.cards.map((card) => card.id), ['card-1', 'card-2']);
});

test('schedule merge keeps the later review of each card', () => {
  const local = {
    updatedAt: '2026-12-13T09:00:00.000Z',
    entries: [
      { id: 'a', dueAt: 20, lastReviewAt: 20, state: 2, scheduleStatus: 'review', reps: 2, lapses: 0, stability: 1, difficulty: 1, scheduledDays: 1, learningStep: 0 }
    ]
  };
  const remote = {
    updatedAt: '2026-12-13T08:00:00.000Z',
    entries: [
      { id: 'a', dueAt: 10, lastReviewAt: 10, state: 2, scheduleStatus: 'review', reps: 1, lapses: 0, stability: 1, difficulty: 1, scheduledDays: 1, learningStep: 0 },
      { id: 'b', dueAt: 15, lastReviewAt: 15, state: 2, scheduleStatus: 'review', reps: 1, lapses: 0, stability: 1, difficulty: 1, scheduledDays: 1, learningStep: 0 }
    ]
  };
  const merged = mergeAnkiSchedules(local, remote);
  const byId = new Map(merged.entries.map((entry) => [entry.id, entry]));
  assert.equal(byId.get('a').lastReviewAt, 20);
  assert.equal(byId.get('b').lastReviewAt, 15);
});

test('the answer stays off the card until reveal', () => {
  const card = {
    id: 'card-1',
    deck: 'Practice',
    front: 'Visible prompt',
    back: '<b>Hidden answer token</b>'
  };
  const hidden = ankiScreenHtml({
    deckName: 'Practice',
    total: 1,
    counts: { due: 0, fresh: 1, waiting: 0 },
    card,
    revealed: false,
    buttons: []
  });
  assert.match(hidden, /Visible prompt/);
  assert.match(hidden, /顯示答案/);
  assert.doesNotMatch(hidden, /Hidden answer token/);
  assert.doesNotMatch(hidden, /data-anki-grade/);
  const shown = ankiScreenHtml({
    deckName: 'Practice',
    total: 1,
    counts: { due: 0, fresh: 1, waiting: 0 },
    card,
    revealed: true,
    buttons: [
      { grade: 1, key: 'again', zh: '重來', en: 'Again', tone: 'again', intervalLabel: '1分' },
      { grade: 2, key: 'hard', zh: '難', en: 'Hard', tone: 'hard', intervalLabel: '6分' },
      { grade: 3, key: 'good', zh: '好', en: 'Good', tone: 'good', intervalLabel: '10分' },
      { grade: 4, key: 'easy', zh: '容易', en: 'Easy', tone: 'easy', intervalLabel: '8天' }
    ]
  });
  assert.match(shown, /Hidden answer token/);
  assert.match(shown, /重來/);
  assert.match(shown, /Again/);
  assert.match(shown, /難/);
  assert.match(shown, /好/);
  assert.match(shown, /容易/);
  assert.match(shown, /1分/);
  assert.match(shown, /8天/);
  const empty = ankiScreenHtml({ deckName: '', total: 0, counts: { due: 0, fresh: 0, waiting: 0 }, card: null, revealed: false });
  assert.match(empty, /未有翻卡/);
  assert.match(empty, /匯入牌組/);
  assert.doesNotMatch(empty, /Hidden answer token|Visible prompt/);
});

test('interval labels use minutes and days', () => {
  assert.equal(formatInterval(59999), '<1分');
  assert.equal(formatInterval(60000), '1分');
  assert.equal(formatInterval(330000), '5.5分');
  assert.equal(formatInterval(8 * 86400000), '8天');
});

test('shell cache moves past v14 and keeps the anki modules', () => {
  const sw = fs.readFileSync(new URL('./sw.js', import.meta.url), 'utf8');
  assert.match(sw, /ssco-learnkata-v15/);
  assert.doesNotMatch(sw, /ssco-learnkata-v14/);
  assert.match(sw, /\.\/anki\.js/);
  assert.match(sw, /\.\/anki-tab\.js/);
  const html = fs.readFileSync(new URL('./index.html', import.meta.url), 'utf8');
  const tabs = [...html.matchAll(/data-tab="([^"]+)"/g)].map((match) => match[1]);
  assert.deepEqual(tabs, ['vocab', 'sentences', 'roadmap', 'mixed', 'report', 'anki']);
  assert.match(html, /生字熱身/);
  assert.match(html, /背句打字/);
  assert.match(html, /WI 路線/);
  assert.match(html, /抽測\/錯題/);
  assert.match(html, /戰報\/雲/);
  assert.match(html, /翻卡/);
  assert.match(html, /<h1>My Learning Tool<\/h1>/);
  assert.match(html, /apple-mobile-web-app-title" content="My Learning Tool"/);
  assert.match(html, /<title>My Learning Tool/);
  const manifest = JSON.parse(fs.readFileSync(new URL('./manifest.json', import.meta.url), 'utf8'));
  assert.equal(manifest.name, 'My Learning Tool');
  assert.equal(manifest.short_name, 'My Learning Tool');
  const app = fs.readFileSync(new URL('./app.js', import.meta.url), 'utf8');
  assert.match(app, /My Learning Tool 戰報/);
  assert.match(app, /My Learning Tool 綜合戰報/);
  const rules = fs.readFileSync(new URL('./firestore.rules', import.meta.url), 'utf8');
  assert.match(rules, /learnkata_packs\/\{packId\}/);
  assert.match(rules, /learnkata_progress\/\{docId\}/);
  const sync = fs.readFileSync(new URL('./auth-sync.js', import.meta.url), 'utf8');
  assert.match(sync, /learnkata_packs',\s*'anki'/);
  assert.match(sync, /learnkata_progress',\s*'anki'/);
});
