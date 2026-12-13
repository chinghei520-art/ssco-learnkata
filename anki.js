/* Anki-style flip cards for WI Learning Tool.

   Scheduling uses the vendored ts-fsrs 6.0.0 DefaultScheduler on FSRS-6
   (the library default is FSRS-7). desiredRetention 0.90 and fuzz off match
   the vocab trial scheduler so the interval on a grade button is the interval
   that gets stored. This module does not read or write vocab grades.

   Card text and FSRS state are separate objects. Callers persist them apart.
*/
const MODEL = 'FSRS-6';
const DESIRED_RETENTION = 0.9;
const MAX_CARDS = 5000;
const MAX_FIELD = 100000;

export const ANKI_GRADES = Object.freeze([
  { grade: 1, key: 'again', zh: '重來', en: 'Again', tone: 'again' },
  { grade: 2, key: 'hard', zh: '難', en: 'Hard', tone: 'hard' },
  { grade: 3, key: 'good', zh: '好', en: 'Good', tone: 'good' },
  { grade: 4, key: 'easy', zh: '容易', en: 'Easy', tone: 'easy' }
]);

const ALLOWED_TAGS = new Set([
  'a', 'b', 'blockquote', 'br', 'code', 'div', 'em', 'h1', 'h2', 'h3', 'h4',
  'h5', 'h6', 'hr', 'i', 'li', 'ol', 'p', 'pre', 'span', 'strong', 'sub',
  'sup', 'table', 'tbody', 'td', 'th', 'thead', 'tr', 'u', 'ul', 'img'
]);
const VOID_TAGS = new Set(['br', 'hr', 'img']);
const DROP_WITH_CONTENT = new Set([
  'script', 'style', 'iframe', 'object', 'embed', 'noscript', 'template',
  'svg', 'math', 'form', 'textarea', 'button', 'select', 'option', 'link', 'meta'
]);

export function emptyAnkiDeck() {
  return { deckName: '', updatedAt: '', cards: [] };
}

export function emptyAnkiSchedule() {
  return { updatedAt: '', entries: [] };
}

export function fallbackGradeButtons() {
  return ANKI_GRADES.map((grade) => ({ ...grade, intervalLabel: '' }));
}

function fnvHex(str) {
  let h1 = 0x811c9dc5;
  let h2 = 0x811c9dc5 ^ 0x01000193;
  const text = String(str);
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    h1 ^= c;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= c + i;
    h2 = Math.imul(h2, 0x01000193);
  }
  return (h1 >>> 0).toString(16).padStart(8, '0') + (h2 >>> 0).toString(16).padStart(8, '0');
}

function clip(value, max) {
  const text = String(value ?? '');
  return text.length > max ? text.slice(0, max) : text;
}

export function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function escapeText(str) {
  return String(str ?? '')
    .replace(/&(?![a-zA-Z]+;|#[0-9]+;|#x[0-9a-fA-F]+;)/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function escapeAttr(str) {
  return escapeHtml(str).replace(/'/g, '&#39;');
}

function cleanLine(value, max) {
  return clip(String(value ?? '').replace(/[\u0000-\u001F]/g, '').trim(), max);
}

export function cleanAnkiId(value) {
  if (typeof value !== 'string' && typeof value !== 'number') return '';
  const text = String(value).trim();
  if (!text || text.length > 200) return '';
  if (/[\u0000-\u001F]/.test(text)) return '';
  if (text === '__proto__' || text === 'constructor' || text === 'prototype') return '';
  return text;
}

function contentId(deck, front, back) {
  return 'a_' + fnvHex([deck, front, back].join('\u001e'));
}

function normalizeTags(tags) {
  const list = Array.isArray(tags)
    ? tags
    : typeof tags === 'string'
      ? tags.split(/[\s,]+/)
      : [];
  const out = [];
  for (const tag of list) {
    const clean = cleanLine(tag, 40);
    if (!clean || out.includes(clean)) continue;
    out.push(clean);
    if (out.length >= 20) break;
  }
  return out;
}

function safeUrl(value) {
  if (!value) return '';
  const compact = String(value)
    .replace(/[\u0000-\u0020]+/g, '')
    .replace(/&colon;|&#0*58;|&#x0*3a;/gi, ':');
  if (!compact || /^(javascript|data|vbscript):/i.test(compact)) return '';
  if (/^https?:\/\//i.test(compact)) return compact;
  return '';
}

function sanitizeAttrs(name, raw) {
  const re = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*=\s*("([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/g;
  let href = '';
  let src = '';
  let alt = '';
  let match;
  while ((match = re.exec(raw))) {
    const key = match[1].toLowerCase();
    const val = match[3] != null ? match[3] : match[4] != null ? match[4] : match[5];
    if (key.startsWith('on') || key === 'style' || key === 'srcset' || key === 'formaction') continue;
    if (name === 'a' && key === 'href') href = val;
    else if (name === 'img' && key === 'src') src = val;
    else if (name === 'img' && key === 'alt') alt = val;
  }
  if (name === 'a') {
    const url = safeUrl(href);
    return url ? ` href="${escapeAttr(url)}" rel="noopener noreferrer"` : '';
  }
  if (name === 'img') {
    const url = safeUrl(src);
    if (!url) return null;
    const altAttr = alt ? ` alt="${escapeAttr(cleanLine(alt, 180))}"` : '';
    return ` src="${escapeAttr(url)}"${altAttr}`;
  }
  return '';
}

export function sanitizeSimpleHtml(input) {
  const src = String(input ?? '').replace(/\u0000/g, '');
  let i = 0;
  let out = '';
  while (i < src.length) {
    const lt = src.indexOf('<', i);
    if (lt === -1) {
      out += escapeText(src.slice(i)).replace(/\n/g, '<br>');
      break;
    }
    out += escapeText(src.slice(i, lt)).replace(/\n/g, '<br>');
    if (src.startsWith('<!--', lt)) {
      const end = src.indexOf('-->', lt + 4);
      i = end === -1 ? src.length : end + 3;
      continue;
    }
    if (src.startsWith('<!', lt) || src.startsWith('<?', lt)) {
      const end = src.indexOf('>', lt + 2);
      i = end === -1 ? src.length : end + 1;
      continue;
    }
    const bodyStart = lt + 1;
    const probe = src.slice(bodyStart, bodyStart + 32).trimStart();
    const nameProbe = /^\/?\s*([a-zA-Z][a-zA-Z0-9]*)/.exec(probe);
    if (!nameProbe) {
      out += '&lt;';
      i = lt + 1;
      continue;
    }
    const gt = src.indexOf('>', lt + 1);
    if (gt === -1) {
      out += escapeText(src.slice(lt)).replace(/\n/g, '<br>');
      break;
    }
    const raw = src.slice(lt + 1, gt).trim();
    const isClose = raw.startsWith('/');
    const body = (isClose ? raw.slice(1) : raw).trim();
    const nameMatch = /^([a-zA-Z][a-zA-Z0-9]*)/.exec(body);
    const name = nameMatch ? nameMatch[1].toLowerCase() : '';
    if (DROP_WITH_CONTENT.has(name) && !isClose) {
      const closeRe = new RegExp(`</\\s*${name}\\s*>`, 'i');
      const rest = src.slice(gt + 1);
      const found = closeRe.exec(rest);
      i = found ? gt + 1 + found.index + found[0].length : src.length;
      continue;
    }
    i = gt + 1;
    if (!name || !ALLOWED_TAGS.has(name)) continue;
    if (isClose) {
      if (!VOID_TAGS.has(name)) out += `</${name}>`;
      continue;
    }
    const attrs = sanitizeAttrs(name, body.slice(nameMatch[1].length));
    if (attrs == null) continue;
    out += `<${name}${attrs}>`;
  }
  return out;
}

function asStoredField(value, html) {
  const text = clip(String(value ?? ''), MAX_FIELD).trim();
  if (!text) return '';
  if (!html) return escapeHtml(text).replace(/\n/g, '<br>');
  return sanitizeSimpleHtml(text);
}

function cardFromParts({ id, deck, front, back, source, tags, html }) {
  const deckName = cleanLine(deck, 120);
  const frontRaw = clip(String(front ?? ''), MAX_FIELD).trim();
  const backRaw = clip(String(back ?? ''), MAX_FIELD).trim();
  if (!frontRaw || !backRaw) return null;
  const safeFront = asStoredField(frontRaw, html);
  const safeBack = asStoredField(backRaw, html);
  if (!safeFront.replace(/<[^>]+>/g, '').trim()) return null;
  return {
    id: cleanAnkiId(id) || contentId(deckName, frontRaw, backRaw),
    deck: deckName,
    front: safeFront,
    back: safeBack,
    source: cleanLine(source, 80),
    tags: normalizeTags(tags)
  };
}

function coerceStoredCard(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const front = sanitizeSimpleHtml(clip(raw.front, MAX_FIELD)).trim();
  const back = sanitizeSimpleHtml(clip(raw.back, MAX_FIELD)).trim();
  const id = cleanAnkiId(raw.id);
  if (!id || !front) return null;
  return {
    id,
    deck: cleanLine(raw.deck, 120),
    front,
    back,
    source: cleanLine(raw.source, 80),
    tags: normalizeTags(raw.tags)
  };
}

export function normalizeAnkiDeck(raw) {
  const deck = emptyAnkiDeck();
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return deck;
  deck.deckName = cleanLine(raw.deckName, 120);
  deck.updatedAt = typeof raw.updatedAt === 'string' ? cleanLine(raw.updatedAt, 40) : '';
  const list = Array.isArray(raw.cards) ? raw.cards : [];
  const seen = new Set();
  for (const item of list) {
    if (deck.cards.length >= MAX_CARDS) break;
    const card = coerceStoredCard(item);
    if (!card || seen.has(card.id)) continue;
    seen.add(card.id);
    deck.cards.push(card);
  }
  return deck;
}

function finiteOr(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function intMin(value, fallback) {
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n < 0) return fallback;
  return n;
}

function coerceEntry(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const id = cleanAnkiId(raw.id);
  const dueAt = Number(raw.dueAt);
  if (!id || !Number.isFinite(dueAt)) return null;
  const last = raw.lastReviewAt == null || raw.lastReviewAt === '' ? null : Number(raw.lastReviewAt);
  const state = intMin(raw.state, 0);
  return {
    id,
    cardId: cleanAnkiId(raw.cardId) || id,
    dueAt,
    lastReviewAt: Number.isFinite(last) ? last : null,
    stability: finiteOr(raw.stability, 0),
    difficulty: finiteOr(raw.difficulty, 0),
    state: state > 3 ? 0 : state,
    scheduleStatus: raw.scheduleStatus === 'new' || raw.scheduleStatus === 'learning' || raw.scheduleStatus === 'review'
      ? raw.scheduleStatus
      : 'review',
    reps: intMin(raw.reps, 0),
    lapses: intMin(raw.lapses, 0),
    scheduledDays: Math.max(0, finiteOr(raw.scheduledDays, 0)),
    learningStep: intMin(raw.learningStep, 0)
  };
}

export function normalizeAnkiSchedule(raw) {
  const schedule = emptyAnkiSchedule();
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return schedule;
  schedule.updatedAt = typeof raw.updatedAt === 'string' ? cleanLine(raw.updatedAt, 40) : '';
  const list = Array.isArray(raw.entries) ? raw.entries : [];
  const seen = new Set();
  for (const item of list) {
    const entry = coerceEntry(item);
    if (!entry || seen.has(entry.id)) continue;
    seen.add(entry.id);
    schedule.entries.push(entry);
  }
  return schedule;
}

function pushCard(cards, seen, card) {
  if (!card) return;
  const prev = seen.get(card.id);
  if (prev == null) {
    seen.set(card.id, cards.length);
    cards.push(card);
    return;
  }
  cards[prev] = card;
}

export function parseDeckJson(text) {
  let data;
  try {
    data = JSON.parse(String(text ?? '').replace(/^\uFEFF/, ''));
  } catch (_) {
    return { ok: false, error: 'JSON 格式唔正確' };
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    return { ok: false, error: 'JSON 要係一個牌組物件' };
  }
  if (!Array.isArray(data.cards)) {
    return { ok: false, error: 'JSON 缺少 cards 陣列' };
  }
  if (data.cards.length > MAX_CARDS) {
    return { ok: false, error: '牌組超過 5000 張' };
  }
  const deckName = cleanLine(data.deckName, 120);
  const cards = [];
  const seen = new Map();
  for (const raw of data.cards) {
    if (!raw || typeof raw !== 'object') continue;
    pushCard(cards, seen, cardFromParts({
      id: raw.id,
      deck: raw.deck || deckName,
      front: raw.front,
      back: raw.back,
      source: raw.source || 'json',
      tags: raw.tags,
      html: true
    }));
  }
  if (data.cards.length && !cards.length) {
    return { ok: false, error: '冇有效卡片（每張要有 front 同 back）' };
  }
  return {
    ok: true,
    deck: {
      deckName: deckName || (cards[0] && cards[0].deck) || '',
      cards
    }
  };
}

function columnNumber(value) {
  const match = /^column\s*:\s*(\d+)$/i.exec(value);
  if (!match) return 0;
  const n = Number(match[1]);
  return Number.isSafeInteger(n) && n > 0 ? n : 0;
}

function cellName(value) {
  return String(value || '').trim().toLowerCase();
}

function isFrontBackHeader(cols) {
  return cellName(cols[0]) === 'front' && cellName(cols[1]) === 'back';
}

export function parseAnkiTxt(text) {
  const source = String(text ?? '').replace(/^\uFEFF/, '');
  if (source.length > 5000000) return { ok: false, error: '檔案太大' };
  const lines = source.split(/\r?\n/);
  let html = false;
  let deckName = '';
  let guidCol = 0;
  let noteCol = 0;
  let deckCol = 0;
  let tagsCol = 0;
  let learnedTagsIndex = null;
  let learnedSourceIndex = null;
  let skippedTitle = false;
  const cards = [];
  const seen = new Map();
  for (const lineRaw of lines) {
    const trimmed = lineRaw.trim();
    if (!trimmed) continue;
    if (trimmed.startsWith('#')) {
      const body = trimmed.slice(1).trim();
      const columnHeader = /^(.*?)\s+column\s*:\s*(\d+)\s*$/i.exec(body);
      const colon = body.indexOf(':');
      const key = (columnHeader
        ? columnHeader[1]
        : colon === -1 ? body : body.slice(0, colon)
      ).trim().toLowerCase();
      const value = columnHeader
        ? `column:${columnHeader[2]}`
        : colon === -1 ? '' : body.slice(colon + 1).trim();
      if (key === 'separator') {
        if (!/^tab$/i.test(value)) return { ok: false, error: '請用 Anki 嘅 Tab 分隔匯出' };
      } else if (key === 'html') {
        html = /^true$/i.test(value);
      } else if (key === 'deck') {
        const col = columnNumber(value);
        if (col) deckCol = col;
        else if (value && !/^column\b/i.test(value)) deckName = cleanLine(value, 120);
      } else if (key === 'tags') {
        const col = columnNumber(value);
        if (col) tagsCol = col;
      } else if (key === 'guid') {
        const col = columnNumber(value);
        if (col) guidCol = col;
      } else if (key === 'notetype') {
        const col = columnNumber(value);
        if (col) noteCol = col;
      }
      continue;
    }
    if (!lineRaw.includes('\t')) continue;
    if (cards.length >= MAX_CARDS) return { ok: false, error: '牌組超過 5000 張' };
    const cols = lineRaw.split('\t').map((part) => part.trim());
    let front = '';
    let back = '';
    let tags = '';
    let deck = deckName;
    let id = '';
    let cardSource = 'anki-txt';
    const columnMapped = Boolean(guidCol || noteCol || deckCol);
    if (!columnMapped && isFrontBackHeader(cols)) {
      if (!skippedTitle) {
        skippedTitle = true;
        cols.forEach((value, index) => {
          const name = cellName(value);
          if (name === 'tags') learnedTagsIndex = index;
          else if (name === 'source') learnedSourceIndex = index;
        });
      }
      continue;
    }
    if (columnMapped) {
      const reserved = new Set([guidCol, noteCol, deckCol, tagsCol].filter((n) => n > 0));
      const fields = [];
      cols.forEach((value, index) => {
        if (!reserved.has(index + 1)) fields.push(value);
      });
      front = fields[0] || '';
      back = fields[1] || '';
      if (tagsCol) tags = cols[tagsCol - 1] || '';
      if (deckCol) deck = cols[deckCol - 1] || deckName;
      if (guidCol) id = cols[guidCol - 1] || '';
      if (isFrontBackHeader([front, back])) {
        skippedTitle = true;
        continue;
      }
    } else {
      front = cols[0] || '';
      back = cols[1] || '';
      const tagsIndex = learnedTagsIndex != null ? learnedTagsIndex : (tagsCol ? tagsCol - 1 : -1);
      tags = tagsIndex >= 0 ? (cols[tagsIndex] || '') : (cols[2] || '');
      const sourceBetweenTags = learnedSourceIndex != null
        && learnedSourceIndex > 1
        && tagsIndex > learnedSourceIndex;
      if (sourceBetweenTags) {
        const named = cols[learnedSourceIndex] || '';
        if (named) cardSource = named;
      }
    }
    pushCard(cards, seen, cardFromParts({
      id,
      deck: deck || deckName,
      front,
      back,
      source: cardSource,
      tags,
      html
    }));
  }
  const sharedDeck = cards.length && cards.every((card) => card.deck === cards[0].deck) ? cards[0].deck : '';
  return {
    ok: true,
    deck: {
      deckName: deckName || sharedDeck || '',
      cards
    }
  };
}

export function parseAnkiImport(text) {
  const raw = String(text ?? '').replace(/^\uFEFF/, '').trim();
  if (!raw) return { ok: false, error: '檔案係空嘅' };
  if (raw.startsWith('{') || raw.startsWith('[')) return parseDeckJson(raw);
  return parseAnkiTxt(raw);
}

export function mergeAnkiDecks(base, incoming) {
  const left = normalizeAnkiDeck(base);
  const right = normalizeAnkiDeck(incoming);
  const map = new Map();
  const order = [];
  for (const card of left.cards) {
    map.set(card.id, card);
    order.push(card.id);
  }
  for (const card of right.cards) {
    if (!map.has(card.id)) order.push(card.id);
    map.set(card.id, card);
  }
  const rightNewer = !left.updatedAt || (right.updatedAt && right.updatedAt >= left.updatedAt);
  const named = rightNewer ? right.deckName : left.deckName;
  const updatedAt = [left.updatedAt, right.updatedAt].filter(Boolean).sort().pop() || '';
  return {
    deckName: named || right.deckName || left.deckName || '',
    updatedAt,
    cards: order.map((id) => map.get(id))
  };
}

export function importIntoDeck(current, parsed, nowIso) {
  return mergeAnkiDecks(current, {
    deckName: parsed && parsed.deckName || '',
    updatedAt: nowIso,
    cards: parsed && parsed.cards || []
  });
}

export function mergeAnkiSchedules(a, b) {
  const left = normalizeAnkiSchedule(a);
  const right = normalizeAnkiSchedule(b);
  const map = new Map();
  for (const entry of left.entries) map.set(entry.id, entry);
  for (const entry of right.entries) {
    const prev = map.get(entry.id);
    const nextAt = Number(entry.lastReviewAt) || 0;
    const prevAt = prev ? Number(prev.lastReviewAt) || 0 : -1;
    if (!prev || nextAt >= prevAt) map.set(entry.id, entry);
  }
  const updatedAt = [left.updatedAt, right.updatedAt].filter(Boolean).sort().pop() || '';
  return { updatedAt, entries: [...map.values()] };
}

export function ankiDeckSignature(deck) {
  const clean = normalizeAnkiDeck(deck);
  const cards = [...clean.cards].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return JSON.stringify({ deckName: clean.deckName, cards });
}

export function ankiScheduleSignature(schedule) {
  const clean = normalizeAnkiSchedule(schedule);
  const entries = [...clean.entries].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return JSON.stringify(entries);
}

function scheduleMap(schedule) {
  const map = new Map();
  const clean = normalizeAnkiSchedule(schedule);
  for (const entry of clean.entries) map.set(entry.id, entry);
  return map;
}

export function buildAnkiQueue(cards, schedule, now) {
  const list = Array.isArray(cards) ? cards : [];
  const byId = scheduleMap(schedule);
  const due = [];
  const fresh = [];
  for (const card of list) {
    if (!card || !card.id) continue;
    const rec = byId.get(card.id);
    if (!rec) {
      fresh.push(card);
      continue;
    }
    if (Number(rec.dueAt) <= now) due.push(card);
  }
  due.sort((a, b) => {
    const da = byId.get(a.id).dueAt;
    const db = byId.get(b.id).dueAt;
    if (da !== db) return da - db;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
  return due.concat(fresh);
}

export function ankiCounts(cards, schedule, now) {
  const list = Array.isArray(cards) ? cards : [];
  const queue = buildAnkiQueue(list, schedule, now);
  const byId = scheduleMap(schedule);
  let due = 0;
  let fresh = 0;
  for (const card of queue) {
    const rec = byId.get(card.id);
    if (rec && Number(rec.dueAt) <= now) due += 1;
    else fresh += 1;
  }
  let nextDueAt = null;
  for (const card of list) {
    const rec = byId.get(card.id);
    if (!rec || !(Number(rec.dueAt) > now)) continue;
    if (nextDueAt == null || rec.dueAt < nextDueAt) nextDueAt = rec.dueAt;
  }
  return {
    due,
    fresh,
    waiting: Math.max(0, list.length - due - fresh),
    nextDueAt,
    queue
  };
}

function trimNum(n) {
  const rounded = Math.round(n * 10) / 10;
  if (Math.abs(rounded - Math.round(rounded)) < 0.05) return String(Math.round(rounded));
  return rounded.toFixed(1);
}

export function formatInterval(ms) {
  if (!Number.isFinite(ms) || ms < 60000) return '<1分';
  const minutes = ms / 60000;
  if (minutes < 60) return trimNum(minutes) + '分';
  const hours = minutes / 60;
  if (hours < 24) return trimNum(hours) + '小時';
  const days = hours / 24;
  if (days < 30) return trimNum(days) + '天';
  if (days < 365) return trimNum(days / 30.436875) + '個月';
  return trimNum(days / 365.2425) + '年';
}

let schedulerPromise = null;

export function resetAnkiEngine() {
  schedulerPromise = null;
}

export function ankiEngine() {
  const lib = typeof globalThis !== 'undefined' ? globalThis.FSRS : null;
  if (!lib || typeof lib.DefaultScheduler !== 'function') return Promise.resolve(null);
  if (!schedulerPromise) {
    schedulerPromise = Promise.resolve(lib.DefaultScheduler({
      version: MODEL,
      desiredRetention: DESIRED_RETENTION,
      enableFuzz: false
    })).catch(() => {
      schedulerPromise = null;
      return null;
    });
  }
  return schedulerPromise;
}

function hydrateEntry(entry) {
  return {
    stability: entry.stability,
    difficulty: entry.difficulty,
    state: entry.state,
    scheduleStatus: entry.scheduleStatus,
    dueAt: new Date(entry.dueAt),
    lastReviewAt: entry.lastReviewAt == null ? null : new Date(entry.lastReviewAt),
    cardId: entry.cardId || entry.id,
    reps: entry.reps,
    lapses: entry.lapses,
    scheduledDays: entry.scheduledDays,
    learningStep: entry.learningStep
  };
}

function snapshotCard(card) {
  return {
    cardId: String(card.cardId),
    dueAt: new Date(card.dueAt).getTime(),
    lastReviewAt: card.lastReviewAt == null ? null : new Date(card.lastReviewAt).getTime(),
    stability: card.stability,
    difficulty: card.difficulty,
    state: card.state,
    scheduleStatus: card.scheduleStatus,
    reps: card.reps,
    lapses: card.lapses,
    scheduledDays: card.scheduledDays,
    learningStep: card.learningStep
  };
}

function cardForSchedule(schedule, id, now, fsrs) {
  const prev = normalizeAnkiSchedule(schedule).entries.find((entry) => entry.id === id) || null;
  if (prev) return hydrateEntry(prev);
  return fsrs.newCard({ now: new Date(now), cardId: id });
}

export function applyAnkiGrade(schedule, id, grade, now, fsrs) {
  const safeId = cleanAnkiId(id);
  const rating = Number(grade);
  if (!safeId || !fsrs || ![1, 2, 3, 4].includes(rating)) {
    return normalizeAnkiSchedule(schedule);
  }
  const when = new Date(now);
  const card = cardForSchedule(schedule, safeId, now, fsrs);
  const reviewed = fsrs.review({ card, grade: rating, now: when }).card;
  const entry = { id: safeId, ...snapshotCard(reviewed) };
  const entries = normalizeAnkiSchedule(schedule).entries.filter((item) => item.id !== safeId);
  entries.push(entry);
  return { updatedAt: when.toISOString(), entries };
}

export function previewAnkiGrades(schedule, id, now, fsrs) {
  const safeId = cleanAnkiId(id);
  if (!safeId || !fsrs) return fallbackGradeButtons();
  const when = new Date(now);
  const card = cardForSchedule(schedule, safeId, now, fsrs);
  const byGrade = new Map();
  for (const item of fsrs.preview({ card, now: when })) {
    const due = item.card && item.card.dueAt ? new Date(item.card.dueAt).getTime() : now;
    byGrade.set(item.grade, due - now);
  }
  return ANKI_GRADES.map((meta) => ({
    ...meta,
    intervalLabel: formatInterval(byGrade.has(meta.grade) ? byGrade.get(meta.grade) : NaN)
  }));
}

function gradeButtonsHtml(buttons) {
  return buttons.map((btn) => {
    const label = `${btn.zh} ${btn.en}${btn.intervalLabel ? '，' + btn.intervalLabel : ''}`;
    const interval = btn.intervalLabel
      ? `<span class="anki-grade-iv">${escapeHtml(btn.intervalLabel)}</span>`
      : '';
    return `<button type="button" class="anki-grade anki-grade-${btn.tone}" data-anki-grade="${btn.grade}" aria-label="${escapeHtml(label)}">
      <span class="anki-grade-name">${escapeHtml(btn.zh)} <span class="anki-grade-en">${escapeHtml(btn.en)}</span></span>
      ${interval}
    </button>`;
  }).join('');
}

function importControl(primary) {
  const cls = primary ? 'btn btn-primary' : 'btn btn-secondary btn-sm anki-import';
  const label = primary ? '匯入牌組' : '匯入';
  return `<label class="${cls}">${label}
    <input id="ankiFile" type="file" accept=".json,.txt,application/json,text/plain" />
  </label>`;
}

export function ankiScreenHtml(view) {
  const total = view.total || 0;
  const counts = view.counts || { due: 0, fresh: 0, waiting: 0 };
  const card = view.card || null;
  const revealed = !!(view.revealed && card);
  const deckTitle = escapeHtml(view.deckName || '翻卡');
  if (!total) {
    return `<section class="anki-screen" aria-label="翻卡">
      <div class="empty-state anki-empty">
        <div class="anki-empty-mark" aria-hidden="true">🃏</div>
        <h2>未有翻卡</h2>
        <p>匯入你自己嘅牌組。JSON 或者 Anki 匯出嘅 Tab 文字檔都可以。牌組同排程分開儲存，唔會改生字、背句、MCQ 或戰報。</p>
        ${importControl(true)}
      </div>
    </section>`;
  }
  const countLine = `到期 ${counts.due} · 新卡 ${counts.fresh}`;
  const toolbar = `<div class="anki-toolbar">
    <div>
      <h2>${deckTitle}</h2>
      <p class="anki-counts">${countLine}</p>
    </div>
    ${importControl(false)}
  </div>`;
  if (!card) {
    const next = view.nextLabel ? `<p>下一張約 ${escapeHtml(view.nextLabel)} 後。</p>` : '';
    return `<section class="anki-screen" aria-label="翻卡">
      ${toolbar}
      <div class="empty-state anki-empty">
        <h2>呢輪翻完啦</h2>
        <p>而家冇到期卡，亦冇新卡。</p>
        ${next}
      </div>
    </section>`;
  }
  const front = sanitizeSimpleHtml(card.front || '');
  const back = revealed ? sanitizeSimpleHtml(card.back || '') : '';
  const kicker = card.deck && card.deck !== (view.deckName || '')
    ? `<span class="anki-kicker">${escapeHtml(card.deck)}</span>`
    : '<span class="anki-kicker">正面</span>';
  if (!revealed) {
    return `<section class="anki-screen" aria-label="翻卡">
      ${toolbar}
      <button type="button" class="anki-face" id="ankiReveal">
        ${kicker}
        <div class="anki-front">${front}</div>
        <span class="anki-hint">顯示答案</span>
      </button>
    </section>`;
  }
  const buttons = Array.isArray(view.buttons) && view.buttons.length ? view.buttons : fallbackGradeButtons();
  return `<section class="anki-screen" aria-label="翻卡">
    ${toolbar}
    <div class="anki-face anki-face-open">
      ${kicker}
      <div class="anki-front">${front}</div>
      <span class="anki-kicker">答案</span>
      <div class="anki-back">${back}</div>
    </div>
    <div class="anki-grades" role="group" aria-label="評分">
      ${gradeButtonsHtml(buttons)}
    </div>
  </section>`;
}
