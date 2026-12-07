// auth-sync.js
// 雙模式架構：
// 1. 本機 MVP 模式（未設 window.FIREBASE_CONFIG）：直接載入本機 ./data/pack-mvp.json，進度存 localStorage。
// 2. 私有 Google 登入鎖死模式（已設 window.FIREBASE_CONFIG）：
//    - 公開網頁不含任何 MTR 題庫檔！
//    - 必須用允許嘅 Google 帳戶登入先從 Firestore users/{uid}/learnkata_packs/mvp 拉取題庫並快取到本機（離線搭車都玩到）。
//    - 進度同步到 Firestore users/{uid}/learnkata_progress/state。

const STORAGE_PROGRESS_KEY = 'ssco-learnkata-progress-v1';
const STORAGE_CACHED_PACK_KEY = 'ssco-learnkata-pack-cache-v1';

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

let firebaseCtx = null;

async function ensureFirebase() {
  if (firebaseCtx) return firebaseCtx;
  const [{ initializeApp }, authMod, fsMod] = await Promise.all([
    import('https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js'),
    import('https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js'),
    import('https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js')
  ]);
  const app = initializeApp(window.FIREBASE_CONFIG);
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

    // Only push to cloud if local actually has an updatedAt timestamp
    if (localProgress.updatedAt) {
      await fsMod.setDoc(ref, localProgress);
    }
    return localProgress;
  } catch (err) {
    console.warn('Cloud progress sync skipped (offline?):', err);
    return localProgress;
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
