import {
  ankiDeckSignature,
  ankiScheduleSignature,
  emptyAnkiDeck,
  emptyAnkiSchedule,
  mergeAnkiDecks,
  mergeAnkiSchedules,
  normalizeAnkiDeck,
  normalizeAnkiSchedule
} from './anki.js';
import { normalizeGeminiTtsVoice } from './speech.js';

// auth-sync.js
// 雙模式架構：
// 1. 本機 MVP 模式（未設 window.FIREBASE_CONFIG）：直接載入本機 ./data/pack-mvp.json 及 ./data/sentences-pack.json，進度存 localStorage。
// 2. 私有 Google 登入鎖死模式（已設 window.FIREBASE_CONFIG）：
//    - 公開網頁不含任何 MTR 題庫或句庫檔！
//    - 必須用允許嘅 Google 帳戶登入先從 Firestore users/{uid}/learnkata_packs/{mvp|sentences} 拉取並快取到本機（離線搭車都玩到）。
//    - 進度同步到 Firestore users/{uid}/learnkata_progress/{state|sentences}。

const STORAGE_PROGRESS_KEY = 'ssco-learnkata-progress-v1';
const STORAGE_CACHED_PACK_KEY = 'ssco-learnkata-pack-cache-v1';
const STORAGE_SENTENCE_PACK_KEY = 'ssco-learnkata-sentences-pack-v1';
const STORAGE_SENTENCE_PROG_KEY = 'ssco-learnkata-sentences-prog-v1';

export function isPrivateCloudConfigured() {
  return Boolean(window.FIREBASE_CONFIG && window.FIREBASE_CONFIG.apiKey);
}

export function loadLocalProgress() {
  try {
    const raw = localStorage.getItem(STORAGE_PROGRESS_KEY);
    if (raw) return JSON.parse(raw);
  } catch (_) {}
  return createEmptyProgress();
}

export function saveLocalProgress(progress, touchTimestamp = true) {
  if (touchTimestamp) {
    progress.updatedAt = new Date().toISOString();
  }
  localStorage.setItem(STORAGE_PROGRESS_KEY, JSON.stringify(progress));
}

export function createEmptyProgress() {
  return {
    modules: {},       // { [moduleId]: { bestScore, total, attempts, conceptsRead, lastAt } }
    wrongIds: [],      // array of mcq.id currently in wrong bank
    trapMisses: {},    // { [trapType]: count }
    totalAttempts: 0,
    totalCorrect: 0,
    history: [],       // recent sessions [{ at, label, score, total }]
    updatedAt: ''      // empty until user actually answers or resets
  };
}

export function createEmptySentenceProgress() {
  return {
    passages: {},      // { [passageId]: { masteredChunks: { [idx]: bestMode }, fullBlindPassed: bool, attempts: 0, lastAt: '' } }
    totalChunksTyped: 0,
    totalBlindExact: 0,
    updatedAt: ''
  };
}

export function loadLocalSentenceProgress() {
  try {
    const raw = localStorage.getItem(STORAGE_SENTENCE_PROG_KEY);
    if (raw) return JSON.parse(raw);
  } catch (_) {}
  return createEmptySentenceProgress();
}

export function saveLocalSentenceProgress(prog, touchTimestamp = true) {
  if (touchTimestamp) {
    prog.updatedAt = new Date().toISOString();
  }
  localStorage.setItem(STORAGE_SENTENCE_PROG_KEY, JSON.stringify(prog));
}

let firebaseCtx = null;

async function ensureFirebase() {
  if (firebaseCtx) return firebaseCtx;
  const [appMod, authMod, fsMod] = await Promise.all([
    import('https://www.gstatic.com/firebasejs/11.10.0/firebase-app.js'),
    import('https://www.gstatic.com/firebasejs/11.10.0/firebase-auth.js'),
    import('https://www.gstatic.com/firebasejs/11.10.0/firebase-firestore.js')
  ]);
  const apps = appMod.getApps();
  const app = apps.length ? apps[0] : appMod.initializeApp(window.FIREBASE_CONFIG);
  const auth = authMod.getAuth(app);
  const db = fsMod.getFirestore(app);
  firebaseCtx = { auth, db, authMod, fsMod };
  return firebaseCtx;
}

export async function signInWithGoogle() {
  const { auth, authMod } = await ensureFirebase();
  const provider = new authMod.GoogleAuthProvider();
  provider.setCustomParameters({ prompt: 'select_account' });
  const result = await authMod.signInWithPopup(auth, provider);
  return result.user;
}

export async function signOutGoogle() {
  if (!firebaseCtx) return;
  await firebaseCtx.authMod.signOut(firebaseCtx.auth);
}

export async function watchAuthState(callback) {
  if (!isPrivateCloudConfigured()) {
    callback(null);
    return;
  }
  const { auth, authMod } = await ensureFirebase();
  authMod.onAuthStateChanged(auth, callback);
}

export async function loadPack(user) {
  // Mode 1: Local MVP mode
  if (!isPrivateCloudConfigured()) {
    const resp = await fetch('./data/pack-mvp.json', { cache: 'no-store' });
    if (!resp.ok) throw new Error('無法載入本機題庫 ./data/pack-mvp.json');
    const pack = await resp.json();
    localStorage.setItem(STORAGE_CACHED_PACK_KEY, JSON.stringify(pack));
    return { pack, source: 'local-file' };
  }

  // Mode 2: Private Cloud mode (requires signed-in user)
  if (!user) return { pack: null, source: 'auth-required' };

  try {
    const { db, fsMod } = await ensureFirebase();
    const ref = fsMod.doc(db, 'users', user.uid, 'learnkata_packs', 'mvp');
    const snap = await fsMod.getDoc(ref);
    if (snap.exists()) {
      const pack = snap.data();
      localStorage.setItem(STORAGE_CACHED_PACK_KEY, JSON.stringify(pack));
      return { pack, source: 'firestore' };
    }
  } catch (err) {
    console.warn('Firestore pack fetch failed, checking offline cache:', err);
  }

  // Fallback to offline cache when on MTR train
  try {
    const cached = localStorage.getItem(STORAGE_CACHED_PACK_KEY);
    if (cached) return { pack: JSON.parse(cached), source: 'offline-cache' };
  } catch (_) {}

  return { pack: null, source: 'empty-cloud' };
}

export async function loadSentencePack(user) {
  if (!isPrivateCloudConfigured()) {
    try {
      const cached = localStorage.getItem(STORAGE_SENTENCE_PACK_KEY);
      if (cached) return { sentencePack: JSON.parse(cached), source: 'local-cache' };
    } catch (_) {}
    try {
      const resp = await fetch('./data/sentences-pack.json', { cache: 'no-store' });
      if (resp.ok) {
        const pack = await resp.json();
        localStorage.setItem(STORAGE_SENTENCE_PACK_KEY, JSON.stringify(pack));
        return { sentencePack: pack, source: 'local-file' };
      }
    } catch (_) {}
    return { sentencePack: { packVersion: '1.0.0', updatedAt: '', passages: [] }, source: 'empty-local' };
  }

  if (!user) return { sentencePack: null, source: 'auth-required' };

  try {
    const { db, fsMod } = await ensureFirebase();
    const ref = fsMod.doc(db, 'users', user.uid, 'learnkata_packs', 'sentences');
    const snap = await fsMod.getDoc(ref);
    if (snap.exists()) {
      const remotePack = snap.data();
      // Check if local cache has newer user-added passages while offline
      let finalPack = remotePack;
      try {
        const cachedRaw = localStorage.getItem(STORAGE_SENTENCE_PACK_KEY);
        if (cachedRaw) {
          const cached = JSON.parse(cachedRaw);
          if (cached.updatedAt && (!remotePack.updatedAt || cached.updatedAt > remotePack.updatedAt)) {
            finalPack = cached;
            await fsMod.setDoc(ref, finalPack);
          }
        }
      } catch (_) {}
      localStorage.setItem(STORAGE_SENTENCE_PACK_KEY, JSON.stringify(finalPack));
      return { sentencePack: finalPack, source: 'firestore' };
    }
  } catch (err) {
    console.warn('Firestore sentence pack fetch failed, checking cache:', err);
  }

  try {
    const cached = localStorage.getItem(STORAGE_SENTENCE_PACK_KEY);
    if (cached) return { sentencePack: JSON.parse(cached), source: 'offline-cache' };
  } catch (_) {}

  return { sentencePack: { packVersion: '1.0.0', updatedAt: '', passages: [] }, source: 'empty-cloud' };
}

export async function saveSentencePack(user, sentencePack) {
  sentencePack.updatedAt = new Date().toISOString();
  localStorage.setItem(STORAGE_SENTENCE_PACK_KEY, JSON.stringify(sentencePack));
  if (!isPrivateCloudConfigured() || !user) return;
  try {
    const { db, fsMod } = await ensureFirebase();
    const ref = fsMod.doc(db, 'users', user.uid, 'learnkata_packs', 'sentences');
    await fsMod.setDoc(ref, sentencePack);
  } catch (err) {
    console.warn('Failed to push sentence pack to Firestore (cached locally):', err);
  }
}

export async function syncProgressCloud(user, localProgress, opts = {}) {
  if (!isPrivateCloudConfigured() || !user) return localProgress;
  const forceReset = Boolean(opts.forceReset);
  try {
    const { db, fsMod } = await ensureFirebase();
    const ref = fsMod.doc(db, 'users', user.uid, 'learnkata_progress', 'state');

    if (forceReset) {
      await fsMod.setDoc(ref, localProgress);
      return localProgress;
    }

    const snap = await fsMod.getDoc(ref);
    if (snap.exists()) {
      const remote = snap.data();
      const localEmpty = !localProgress.updatedAt && !(localProgress.totalAttempts > 0);
      const remoteNewer = Boolean(
        remote.updatedAt && (!localProgress.updatedAt || remote.updatedAt > localProgress.updatedAt)
      );
      if (localEmpty || remoteNewer) {
        saveLocalProgress(remote, false);
        return remote;
      }
      if (localProgress.updatedAt === remote.updatedAt) {
        return localProgress;
      }
    }

    if (localProgress.updatedAt) {
      await fsMod.setDoc(ref, localProgress);
    }
    return localProgress;
  } catch (err) {
    console.warn('Cloud progress sync skipped (offline?):', err);
    return localProgress;
  }
}

export async function syncSentenceProgressCloud(user, localProg, opts = {}) {
  if (!isPrivateCloudConfigured() || !user) return localProg;
  const forceReset = Boolean(opts.forceReset);
  try {
    const { db, fsMod } = await ensureFirebase();
    const ref = fsMod.doc(db, 'users', user.uid, 'learnkata_progress', 'sentences');

    if (forceReset) {
      await fsMod.setDoc(ref, localProg);
      return localProg;
    }

    const snap = await fsMod.getDoc(ref);
    if (snap.exists()) {
      const remote = snap.data();
      const localEmpty = !localProg.updatedAt && !(localProg.totalChunksTyped > 0);
      const remoteNewer = Boolean(
        remote.updatedAt && (!localProg.updatedAt || remote.updatedAt > localProg.updatedAt)
      );
      if (localEmpty || remoteNewer) {
        saveLocalSentenceProgress(remote, false);
        return remote;
      }
      if (localProg.updatedAt === remote.updatedAt) {
        return localProg;
      }
    }

    if (localProg.updatedAt) {
      await fsMod.setDoc(ref, localProg);
    }
    return localProg;
  } catch (err) {
    console.warn('Cloud sentence progress sync skipped:', err);
    return localProg;
  }
}

export async function uploadPackToMyFirestore(user, packObject) {
  if (!isPrivateCloudConfigured() || !user) {
    throw new Error('請先登入私有 Google 帳戶');
  }
  const { db, fsMod } = await ensureFirebase();
  const ref = fsMod.doc(db, 'users', user.uid, 'learnkata_packs', 'mvp');
  await fsMod.setDoc(ref, packObject);
  localStorage.setItem(STORAGE_CACHED_PACK_KEY, JSON.stringify(packObject));
}


const STORAGE_VOCAB_ITEMS_KEY = 'ssco-vocab-items-v1';

export async function loadVocabItems(user) {
  // 1. Try live upstream Appbot vocab.json (same origin on GitHub Pages) or local ./data/vocab.json
  const urls = isPrivateCloudConfigured()
    ? ['https://chinghei520-art.github.io/ssco-vocab-type/vocab.json']
    : ['./data/vocab.json', 'https://chinghei520-art.github.io/ssco-vocab-type/vocab.json'];

  for (const u of urls) {
    try {
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), 3500);
      const resp = await fetch(u, { cache: 'no-cache', signal: ctl.signal });
      clearTimeout(timer);
      if (resp.ok) {
        const items = await resp.json();
        if (Array.isArray(items) && items.length > 0) {
          localStorage.setItem(STORAGE_VOCAB_ITEMS_KEY, JSON.stringify(items));
          if (isPrivateCloudConfigured() && user) {
            saveVocabItemsToCloud(user, items).catch(() => {});
          }
          return { items, source: u.startsWith('http') ? 'appbot-live' : 'local-file' };
        }
      }
    } catch (_) {}
  }

  // 2. Try private Firestore backup
  if (isPrivateCloudConfigured() && user) {
    try {
      const { db, fsMod } = await ensureFirebase();
      const ref = fsMod.doc(db, 'users', user.uid, 'learnkata_packs', 'vocab');
      const snap = await fsMod.getDoc(ref);
      if (snap.exists()) {
        const data = snap.data();
        if (data && Array.isArray(data.items) && data.items.length) {
          localStorage.setItem(STORAGE_VOCAB_ITEMS_KEY, JSON.stringify(data.items));
          return { items: data.items, source: 'firestore' };
        }
      }
    } catch (_) {}
  }

  // 3. Offline localStorage fallback
  try {
    const raw = localStorage.getItem(STORAGE_VOCAB_ITEMS_KEY);
    if (raw) {
      const items = JSON.parse(raw);
      if (Array.isArray(items) && items.length) {
        return { items, source: 'offline-cache' };
      }
    }
  } catch (_) {}

  return { items: [], source: 'empty' };
}

export async function saveVocabItemsToCloud(user, items) {
  if (!Array.isArray(items) || !items.length) return;
  localStorage.setItem(STORAGE_VOCAB_ITEMS_KEY, JSON.stringify(items));
  if (!isPrivateCloudConfigured() || !user) return;
  const { db, fsMod } = await ensureFirebase();
  const ref = fsMod.doc(db, 'users', user.uid, 'learnkata_packs', 'vocab');
  await fsMod.setDoc(ref, {
    updatedAt: new Date().toISOString(),
    count: items.length,
    items
  });
}


const STORAGE_AI_CONFIG_KEY = 'ssco-learnkata-ai-cfg-v1';
const DEFAULT_AI_MODEL = 'gemini-3.5-flash-lite';

function readRawAiConfig() {
  try {
    const raw = localStorage.getItem(STORAGE_AI_CONFIG_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch (_) {
    return {};
  }
}

/** Fields stored on this device and on users/{uid}/learnkata_progress/ai_config. */
export function aiConfigDocument(cfg) {
  return {
    apiKey: cfg.apiKey,
    model: cfg.model,
    ttsVoice: cfg.ttsVoice,
    updatedAt: cfg.updatedAt
  };
}

export function normalizeStoredAiConfig(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const model = typeof src.model === 'string' && src.model.trim() ? src.model.trim() : DEFAULT_AI_MODEL;
  const storedVoice = typeof src.ttsVoice === 'string' ? src.ttsVoice.trim() : '';
  return {
    apiKey: typeof src.apiKey === 'string' ? src.apiKey.trim() : '',
    model,
    ttsVoice: normalizeGeminiTtsVoice(storedVoice),
    updatedAt: typeof src.updatedAt === 'string' ? src.updatedAt : '',
    ttsVoiceSet: storedVoice.length > 0
  };
}

/**
 * Same private document as the saved Gemini key.
 * A newer updatedAt wins. Push only when this device has something to store
 * (a key, or a voice the user actually saved) and the cloud copy is missing
 * or older. Does not add Firestore fields beyond that one document.
 */
export function resolveAiConfigSync(localRaw, remoteRaw, remoteExists) {
  const localCfg = normalizeStoredAiConfig(localRaw);
  if (remoteExists) {
    const remoteCfg = normalizeStoredAiConfig(remoteRaw);
    const remoteWins = Boolean(
      remoteCfg.updatedAt && (!localCfg.updatedAt || remoteCfg.updatedAt >= localCfg.updatedAt)
    );
    if (remoteWins) return { config: aiConfigDocument(remoteCfg), push: false };
  }
  const push = Boolean(localCfg.updatedAt && (localCfg.apiKey || localCfg.ttsVoiceSet));
  return { config: aiConfigDocument(localCfg), push };
}

export async function loadAiConfig(user) {
  const localRaw = readRawAiConfig();
  const localDoc = aiConfigDocument(normalizeStoredAiConfig(localRaw));
  if (!isPrivateCloudConfigured() || !user) return localDoc;

  try {
    const { db, fsMod } = await ensureFirebase();
    const ref = fsMod.doc(db, 'users', user.uid, 'learnkata_progress', 'ai_config');
    const snap = await fsMod.getDoc(ref);
    const remoteExists = Boolean(snap.exists());
    const decision = resolveAiConfigSync(localRaw, remoteExists ? (snap.data() || {}) : null, remoteExists);
    if (remoteExists || decision.push) {
      localStorage.setItem(STORAGE_AI_CONFIG_KEY, JSON.stringify(decision.config));
    }
    if (decision.push) await fsMod.setDoc(ref, decision.config);
    return decision.config;
  } catch (err) {
    console.warn('AI config cloud sync skipped:', err);
  }
  return localDoc;
}

export async function saveAiConfig(user, fields = {}) {
  const current = normalizeStoredAiConfig(readRawAiConfig());
  const apiKey = fields.apiKey === undefined ? current.apiKey : String(fields.apiKey || '').trim();
  const model = fields.model === undefined
    ? current.model
    : (String(fields.model || '').trim() || DEFAULT_AI_MODEL);
  const ttsVoice = fields.ttsVoice === undefined ? current.ttsVoice : fields.ttsVoice;
  const payload = aiConfigDocument(normalizeStoredAiConfig({
    apiKey,
    model,
    ttsVoice,
    updatedAt: new Date().toISOString()
  }));
  localStorage.setItem(STORAGE_AI_CONFIG_KEY, JSON.stringify(payload));
  if (!isPrivateCloudConfigured() || !user) return payload;
  const { db, fsMod } = await ensureFirebase();
  const ref = fsMod.doc(db, 'users', user.uid, 'learnkata_progress', 'ai_config');
  await fsMod.setDoc(ref, payload);
  return payload;
}

const STORAGE_ANKI_DECK_KEY = 'ssco-learnkata-anki-deck-v1';
const STORAGE_ANKI_SCHED_KEY = 'ssco-learnkata-anki-schedule-v1';

function readStored(key, normalize, empty) {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return empty();
    return normalize(JSON.parse(raw));
  } catch (_) {
    return empty();
  }
}

function writeStored(key, value) {
  localStorage.setItem(key, JSON.stringify(value));
}

async function ankiDoc(user, collection, id) {
  const { db, fsMod } = await ensureFirebase();
  return {
    fsMod,
    ref: fsMod.doc(db, 'users', user.uid, collection, id)
  };
}

export async function loadAnkiDeck(user) {
  const local = readStored(STORAGE_ANKI_DECK_KEY, normalizeAnkiDeck, emptyAnkiDeck);
  if (!isPrivateCloudConfigured()) {
    return { deck: local, source: local.cards.length || local.updatedAt ? 'local' : 'empty-local' };
  }
  if (!user) return { deck: local, source: 'auth-required' };
  try {
    const { fsMod, ref } = await ankiDoc(user, 'learnkata_packs', 'anki');
    const snap = await fsMod.getDoc(ref);
    if (snap.exists()) {
      const remote = normalizeAnkiDeck(snap.data());
      const localNewer = Boolean(local.updatedAt && (!remote.updatedAt || local.updatedAt > remote.updatedAt));
      const merged = localNewer ? mergeAnkiDecks(remote, local) : mergeAnkiDecks(local, remote);
      if (ankiDeckSignature(merged) !== ankiDeckSignature(remote)) {
        merged.updatedAt = new Date().toISOString();
        try {
          await fsMod.setDoc(ref, merged);
        } catch (err) {
          console.warn('Anki deck cloud merge skipped', err);
        }
      } else {
        merged.updatedAt = remote.updatedAt || merged.updatedAt;
      }
      writeStored(STORAGE_ANKI_DECK_KEY, merged);
      return { deck: merged, source: 'firestore' };
    }
    if (local.cards.length || local.updatedAt) {
      try {
        await fsMod.setDoc(ref, local);
      } catch (err) {
        console.warn('Anki deck upload skipped', err);
      }
      return { deck: local, source: 'offline-cache' };
    }
  } catch (err) {
    console.warn('Anki deck fetch failed', err);
    return { deck: local, source: local.cards.length ? 'offline-cache' : 'empty-cloud' };
  }
  return { deck: local, source: 'empty-cloud' };
}

export async function saveAnkiDeck(user, deck) {
  const clean = normalizeAnkiDeck(deck);
  if (!clean.updatedAt) clean.updatedAt = new Date().toISOString();
  writeStored(STORAGE_ANKI_DECK_KEY, clean);
  if (!isPrivateCloudConfigured() || !user) return { deck: clean, cloud: 'skipped' };
  try {
    const { fsMod, ref } = await ankiDoc(user, 'learnkata_packs', 'anki');
    await fsMod.setDoc(ref, clean);
    return { deck: clean, cloud: 'saved' };
  } catch (err) {
    console.warn('Anki deck cloud save failed', err);
    return { deck: clean, cloud: 'failed' };
  }
}

export async function loadAnkiSchedule(user) {
  const local = readStored(STORAGE_ANKI_SCHED_KEY, normalizeAnkiSchedule, emptyAnkiSchedule);
  if (!isPrivateCloudConfigured()) {
    return { schedule: local, source: local.entries.length || local.updatedAt ? 'local' : 'empty-local' };
  }
  if (!user) return { schedule: local, source: 'auth-required' };
  try {
    const { fsMod, ref } = await ankiDoc(user, 'learnkata_progress', 'anki');
    const snap = await fsMod.getDoc(ref);
    if (snap.exists()) {
      const remote = normalizeAnkiSchedule(snap.data());
      const merged = mergeAnkiSchedules(local, remote);
      if (ankiScheduleSignature(merged) !== ankiScheduleSignature(remote)) {
        merged.updatedAt = new Date().toISOString();
        try {
          await fsMod.setDoc(ref, merged);
        } catch (err) {
          console.warn('Anki schedule cloud merge skipped', err);
        }
      } else {
        merged.updatedAt = remote.updatedAt || merged.updatedAt;
      }
      writeStored(STORAGE_ANKI_SCHED_KEY, merged);
      return { schedule: merged, source: 'firestore' };
    }
    if (local.entries.length || local.updatedAt) {
      try {
        await fsMod.setDoc(ref, local);
      } catch (err) {
        console.warn('Anki schedule upload skipped', err);
      }
      return { schedule: local, source: 'offline-cache' };
    }
  } catch (err) {
    console.warn('Anki schedule fetch failed', err);
    return { schedule: local, source: local.entries.length ? 'offline-cache' : 'empty-cloud' };
  }
  return { schedule: local, source: 'empty-cloud' };
}

export async function saveAnkiSchedule(user, schedule) {
  const clean = normalizeAnkiSchedule(schedule);
  if (!clean.updatedAt) clean.updatedAt = new Date().toISOString();
  writeStored(STORAGE_ANKI_SCHED_KEY, clean);
  if (!isPrivateCloudConfigured() || !user) return { schedule: clean, cloud: 'skipped' };
  try {
    const { fsMod, ref } = await ankiDoc(user, 'learnkata_progress', 'anki');
    await fsMod.setDoc(ref, clean);
    return { schedule: clean, cloud: 'saved' };
  } catch (err) {
    console.warn('Anki schedule cloud save failed', err);
    return { schedule: clean, cloud: 'failed' };
  }
}
