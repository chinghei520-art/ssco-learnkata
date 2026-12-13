// speech.js
// Shared read-aloud for 生字熱身 and 背句打字.
//
// If the Gemini API key already saved on 戰報/雲 is present, speak with
// Gemini TTS. That key lives in localStorage `ssco-learnkata-ai-cfg-v1`
// (and is synced privately to Firestore by auth-sync.js). The chosen
// prebuilt voice is stored in the same object as `ttsVoice` and synced
// the same way. There is no second key field. If the key is missing, or
// the TTS request fails, fall back to the browser Web Speech voice.
//
// Generated audio is cached in memory for this page session only, keyed by
// model, voice, and text. A new voice never replays the previous clip.
// Nothing is written to disk and nothing is uploaded.
//
// UX: one control. The first tap speaks. Tapping again while speech is
// in progress — including while a TTS request is still in flight — stops
// it and does not restart. Changing card / chunk / tab stops playback.
// Nothing autoplays — speak() runs only from the click.

const GLUE_PUNCT = /^[.,;:!?…'"“”‘’]+$/;
const UNAVAILABLE_NOTE = '呢部瀏覽器未支援讀音（Speech）。請改用 Safari 或 Chrome。';

/**
 * Slightly under the browser default of 1 so short operational words
 * stay distinct. 0.86 is a step slower than the previous 0.92 (less clipped)
 * and still above ~0.8, where these voices start to drag.
 * Pitch and volume stay at 1 — shifting either makes browser voices hollow
 * or cartoonish.
 */
export const SPEAK_RATE = 0.86;

/**
 * Gemini 3.8 Flash-Lite TTS on generativelanguage.googleapis.com v1beta.
 * Confirmed in the Gemini speech guide (Dec 2026): this is the model
 * recommended for read-aloud, and it accepts a Gemini API key.
 * `gemini-3.8-flash-tts` is the higher-fidelity sibling; same request shape.
 */
export const GEMINI_TTS_MODEL = 'gemini-3.8-flash-lite-tts';

/**
 * Prebuilt voices gemini-3.8-flash-lite-tts accepts.
 * Names and traits are the official list in Google Cloud
 * "Generate speech with Gemini TTS" (Gemini 3.8 Flash-Lite TTS,
 * updated 2026-12-11) and the Gemini API speech-generation guide.
 * Iapetus ("Clear") stays the default until a choice is saved.
 */
export const GEMINI_TTS_VOICES = Object.freeze([
  Object.freeze({ name: 'Achernar', trait: 'Soft' }),
  Object.freeze({ name: 'Achird', trait: 'Friendly' }),
  Object.freeze({ name: 'Algenib', trait: 'Gravelly' }),
  Object.freeze({ name: 'Algieba', trait: 'Smooth' }),
  Object.freeze({ name: 'Alnilam', trait: 'Firm' }),
  Object.freeze({ name: 'Aoede', trait: 'Breezy' }),
  Object.freeze({ name: 'Autonoe', trait: 'Bright' }),
  Object.freeze({ name: 'Callirrhoe', trait: 'Easy-going' }),
  Object.freeze({ name: 'Charon', trait: 'Informative' }),
  Object.freeze({ name: 'Despina', trait: 'Smooth' }),
  Object.freeze({ name: 'Enceladus', trait: 'Breathy' }),
  Object.freeze({ name: 'Erinome', trait: 'Clear' }),
  Object.freeze({ name: 'Fenrir', trait: 'Excitable' }),
  Object.freeze({ name: 'Gacrux', trait: 'Mature' }),
  Object.freeze({ name: 'Iapetus', trait: 'Clear' }),
  Object.freeze({ name: 'Kore', trait: 'Firm' }),
  Object.freeze({ name: 'Laomedeia', trait: 'Upbeat' }),
  Object.freeze({ name: 'Leda', trait: 'Youthful' }),
  Object.freeze({ name: 'Orus', trait: 'Firm' }),
  Object.freeze({ name: 'Puck', trait: 'Upbeat' }),
  Object.freeze({ name: 'Pulcherrima', trait: 'Forward' }),
  Object.freeze({ name: 'Rasalgethi', trait: 'Informative' }),
  Object.freeze({ name: 'Sadachbia', trait: 'Lively' }),
  Object.freeze({ name: 'Sadaltager', trait: 'Knowledgeable' }),
  Object.freeze({ name: 'Schedar', trait: 'Even' }),
  Object.freeze({ name: 'Sulafat', trait: 'Warm' }),
  Object.freeze({ name: 'Umbriel', trait: 'Easy-going' }),
  Object.freeze({ name: 'Vindemiatrix', trait: 'Gentle' }),
  Object.freeze({ name: 'Zephyr', trait: 'Bright' }),
  Object.freeze({ name: 'Zubenelgenubi', trait: 'Casual' })
]);

/** Default prebuilt voice. languageCode stays en-US. */
export const GEMINI_TTS_VOICE = 'Iapetus';

/** Short English sample for the explicit 試聲 tap. Not a practice sentence. */
export const GEMINI_TTS_PREVIEW_TEXT = 'This is the read-aloud voice.';

const GEMINI_TTS_VOICE_NAMES = new Set(GEMINI_TTS_VOICES.map((voice) => voice.name));
const GEMINI_TTS_STYLE = 'clear and steady';
const AI_CONFIG_STORAGE_KEY = 'ssco-learnkata-ai-cfg-v1';
const AUDIO_CACHE_LIMIT = 40;

/** Highest quality tier. Beats Premium in every English accent. */
const NEURAL_MARK = /neural|natural|wave[\s-]?net|\bstudio\b|\bsiri\b/;
/** Apple high-quality downloads. Beats a plain "Google …" voice in every accent. */
const PREMIUM_MARK = /premium|enhanced/;
/**
 * Mac novelty voices. They are en-US, so without a penalty they tie with
 * Samantha and win whenever the OS lists them first.
 */
const NOVELTY_NAMES = [
  'albert', 'bad news', 'bahh', 'bells', 'boing', 'bubbles', 'cellos',
  'deranged', 'fred', 'good news', 'grandma', 'grandpa', 'hysterical',
  'jester', 'junior', 'kathy', 'organ', 'pipe organ', 'princess', 'ralph',
  'superstar', 'trinoids', 'whisper', 'wobble', 'zarvox'
];

let generation = 0;
let speaking = false;
let activeText = '';
let mountedBtn = null;
let mountedGetText = null;
let mountedNote = null;
let typingEl = null;
let activeAbort = null;
let activeAudio = null;
let activeSource = null;
let activeObjectUrl = '';
let sharedAudioCtx = null;
let sharedAudioCtxCtor = null;
/** @type {Map<string, {bytes: Uint8Array, mime: string}>} */
const audioCache = new Map();

function pageWindow() {
  if (typeof window !== 'undefined') return window;
  if (typeof globalThis !== 'undefined') return globalThis.window;
  return undefined;
}

function UtteranceCtor() {
  if (typeof SpeechSynthesisUtterance === 'function') return SpeechSynthesisUtterance;
  if (typeof globalThis !== 'undefined' && typeof globalThis.SpeechSynthesisUtterance === 'function') {
    return globalThis.SpeechSynthesisUtterance;
  }
  return null;
}

export function isSpeechSupported() {
  const win = pageWindow();
  return !!win
    && win.speechSynthesis != null
    && UtteranceCtor() != null;
}

/** First tap speaks; a tap while speaking stops and does not restart. */
export function speakTapAction(isSpeaking) {
  return isSpeaking ? 'stop' : 'start';
}

export function normalizeSpeakText(text) {
  return String(text ?? '').replace(/\s+/g, ' ').trim();
}

/**
 * Full English sentence for a vocab cloze card.
 * The blank is filled with answers[0] (the form shown in the letter cells),
 * and standalone punctuation tokens stay glued to the previous word.
 */
export function buildFilledSentence(item) {
  const words = item && Array.isArray(item.words) ? item.words : [];
  const blankIndex = item && Number.isInteger(item.blankIndex) ? item.blankIndex : -1;
  const answer = item && Array.isArray(item.answers) && item.answers[0] != null
    ? String(item.answers[0])
    : '';
  let out = '';
  for (let i = 0; i < words.length; i++) {
    const raw = i === blankIndex
      ? answer
      : (words[i] && typeof words[i].en === 'string' ? words[i].en : '');
    const token = String(raw).replace(/\s+/g, ' ').trim();
    if (!token) continue;
    if (!out) {
      out = token;
      continue;
    }
    out += GLUE_PUNCT.test(token) ? token : ` ${token}`;
  }
  return normalizeSpeakText(out);
}

function voiceHaystack(voice) {
  return `${voice.name || ''} ${voice.voiceURI || ''}`.toLowerCase();
}

function isNoveltyVoice(voice) {
  const name = String(voice.name || '').trim().toLowerCase();
  if (name) {
    return NOVELTY_NAMES.some((token) => name === token || name.startsWith(`${token} (`));
  }
  const tail = String(voice.voiceURI || '').toLowerCase().split(/[./]/).filter(Boolean).pop() || '';
  return NOVELTY_NAMES.includes(tail);
}

/**
 * Higher is better. Non-English voices score -1.
 *
 * Language, when quality is similar: en-US +50, bare "en" +20, en-GB +15,
 * any other English +0, on a base of 10.
 *
 * Quality comes from the voice name and voiceURI (highest match only):
 *   Neural / Natural / WaveNet / Studio / Siri   +160
 *   Premium / Enhanced                            +100
 *   Google                                        +24
 *   Microsoft                                     +16
 *
 * localService is not scored. It used to add +8, which ranked every local
 * en-US voice (Samantha, Alex, Microsoft David — often the flat ones)
 * above remote "Google US English" (68 vs 60). On Chrome that remote voice
 * is the more natural one. Apple Premium/Enhanced voices are local too;
 * they win here because "premium" / "enhanced" is in the name or voiceURI
 * (com.apple.voice.premium…), not because they are on-device.
 *
 * The tier gaps are wider than the accent gap (50), so a neural voice in
 * any English accent beats a premium voice, and a premium voice beats Google.
 * Google's +24 is under the en-US vs en-GB gap (35), so "Google UK English"
 * does not replace a plain en-US voice such as Samantha.
 *
 * Penalties (super-compact, Eloquence, eSpeak / Pico / SVOX, Mac novelty
 * names) never drop an English voice below 1. A device that only has basic
 * or robotic voices still gets one, instead of falling through to the OS
 * default (often Cantonese on these machines).
 */
export function rankEnglishVoice(voice) {
  if (!voice) return -1;
  const lang = String(voice.lang || '').toLowerCase().replace(/_/g, '-');
  if (!lang.startsWith('en')) return -1;

  let score = 10;
  if (lang.startsWith('en-us')) score += 50;
  else if (lang === 'en') score += 20;
  else if (lang.startsWith('en-gb')) score += 15;

  const label = voiceHaystack(voice);
  if (NEURAL_MARK.test(label)) score += 160;
  else if (PREMIUM_MARK.test(label)) score += 100;
  else if (label.includes('google')) score += 24;
  else if (label.includes('microsoft')) score += 16;

  if (label.includes('super-compact') || label.includes('supercompact')) score -= 20;
  if (label.includes('eloquence')) score -= 20;
  if (label.includes('espeak') || label.includes('festival') || label.includes('pico') || label.includes('svox')) {
    score -= 40;
  }
  if (isNoveltyVoice(voice)) score -= 40;

  return score > 0 ? score : 1;
}

export function pickEnglishVoice(voices) {
  const list = Array.isArray(voices) ? voices : [];
  let best = null;
  let bestScore = -1;
  for (const voice of list) {
    const score = rankEnglishVoice(voice);
    if (score > bestScore) {
      best = voice;
      bestScore = score;
    }
  }
  return bestScore > 0 ? best : null;
}

function synth() {
  const win = pageWindow();
  return win && win.speechSynthesis ? win.speechSynthesis : null;
}

function safeVoices() {
  const engine = synth();
  if (!engine) return [];
  try {
    const list = engine.getVoices();
    return Array.isArray(list) ? list : [];
  } catch (_) {
    return [];
  }
}

function showNote(message) {
  if (!mountedNote || !mountedNote.isConnected) return;
  if (!message) {
    mountedNote.hidden = true;
    mountedNote.textContent = '';
    return;
  }
  mountedNote.hidden = false;
  mountedNote.textContent = message;
}

function paint() {
  const button = mountedBtn;
  if (!button || !button.isConnected) return;
  const on = speaking;
  button.classList.toggle('is-speaking', on);
  button.setAttribute('aria-pressed', on ? 'true' : 'false');
  button.setAttribute('aria-label', on ? '停止讀音' : '讀出呢句英文');
  button.textContent = on ? '停止' : '🔊 讀音';
  const row = typeof button.closest === 'function' ? button.closest('.speak-row') : null;
  const preview = row ? row.querySelector('[data-voice-preview]') : null;
  if (preview) {
    const previewing = on && normalizeSpeakText(activeText) === GEMINI_TTS_PREVIEW_TEXT;
    preview.classList.toggle('is-speaking', previewing);
    preview.setAttribute('aria-pressed', previewing ? 'true' : 'false');
    preview.textContent = previewing ? '停止' : '試聲';
  }
}

function bindVoicePicker(button) {
  if (!button || typeof button.closest !== 'function') return;
  const row = button.closest('.speak-row');
  if (!row || row.dataset.voiceBound === '1') return;
  row.dataset.voiceBound = '1';
  const select = row.querySelector('select.voice-select');
  if (select) {
    select.addEventListener('change', () => {
      const voice = applyTtsVoiceChoice(select.value);
      if (select.value !== voice) select.value = voice;
    });
  }
  const preview = row.querySelector('[data-voice-preview]');
  if (preview) {
    preview.addEventListener('click', () => {
      const result = previewSelectedVoice();
      if (!result.ok && result.reason === 'unsupported') showNote(UNAVAILABLE_NOTE);
      else if (!result.ok && result.reason === 'error') showNote('讀音未能播出。請再撳一次。');
      else if (!readSavedGeminiApiKey() && result.ok && result.reason === 'started') {
        showNote('未有 Gemini 金鑰，試聲用瀏覽器讀音。揀咗嘅聲線會喺有金鑰之後用。');
      } else showNote('');
      paint();
    });
  }
}

function storageCandidates() {
  const stores = [];
  const win = pageWindow();
  if (win && win.localStorage) stores.push(win.localStorage);
  try {
    if (typeof localStorage !== 'undefined' && localStorage && !stores.includes(localStorage)) {
      stores.push(localStorage);
    }
  } catch (_) {}
  try {
    if (typeof globalThis !== 'undefined' && globalThis.localStorage && !stores.includes(globalThis.localStorage)) {
      stores.push(globalThis.localStorage);
    }
  } catch (_) {}
  return stores;
}

function readAiConfigFromStore(store) {
  try {
    const raw = store.getItem(AI_CONFIG_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return null;
    return parsed;
  } catch (_) {
    return null;
  }
}

function readAiConfigRecord() {
  for (const store of storageCandidates()) {
    const parsed = readAiConfigFromStore(store);
    if (parsed) return { store, parsed };
  }
  const stores = storageCandidates();
  return { store: stores[0] || null, parsed: null };
}

/** A saved name this model accepts, otherwise the default Iapetus. */
export function normalizeGeminiTtsVoice(name) {
  const raw = String(name || '').trim();
  return GEMINI_TTS_VOICE_NAMES.has(raw) ? raw : GEMINI_TTS_VOICE;
}

/** Gemini API key already saved for 戰報/雲. Empty string when unset. Never logged. */
export function readSavedGeminiApiKey() {
  const { parsed } = readAiConfigRecord();
  const key = parsed && typeof parsed.apiKey === 'string' ? parsed.apiKey.trim() : '';
  return key;
}

/** Voice used for the next Gemini read-aloud. Default Iapetus. */
export function readSavedTtsVoice() {
  const { parsed } = readAiConfigRecord();
  if (!parsed || typeof parsed.ttsVoice !== 'string') return GEMINI_TTS_VOICE;
  return normalizeGeminiTtsVoice(parsed.ttsVoice);
}

function notifyTtsVoice(voice) {
  const win = pageWindow();
  if (!win || typeof win.dispatchEvent !== 'function' || typeof CustomEvent !== 'function') return;
  try {
    win.dispatchEvent(new CustomEvent('learnkata-tts-voice', { detail: { ttsVoice: voice } }));
  } catch (_) {}
}

/**
 * Remember the voice on this device inside the existing AI config object.
 * Keeps the saved API key and model. Does not speak.
 */
export function saveTtsVoice(name) {
  const voice = normalizeGeminiTtsVoice(name);
  const { store, parsed } = readAiConfigRecord();
  if (!store) return voice;
  const next = {
    ...(parsed || {}),
    apiKey: parsed && typeof parsed.apiKey === 'string' ? parsed.apiKey : '',
    model: parsed && typeof parsed.model === 'string' && parsed.model.trim()
      ? parsed.model
      : 'gemini-3.5-flash-lite',
    ttsVoice: voice,
    updatedAt: new Date().toISOString()
  };
  try {
    store.setItem(AI_CONFIG_STORAGE_KEY, JSON.stringify(next));
  } catch (_) {
    return voice;
  }
  notifyTtsVoice(voice);
  return voice;
}

/**
 * Save a voice and stop anything already playing.
 * Does not start playback, so changing voice never replays the previous clip.
 */
export function applyTtsVoiceChoice(name) {
  const voice = saveTtsVoice(name);
  if (speaking) stopSpeak();
  return voice;
}

function cacheKey(text, voice) {
  return `${GEMINI_TTS_MODEL}\n${voice}\n${text}`;
}

function rememberAudio(key, entry) {
  if (audioCache.has(key)) audioCache.delete(key);
  audioCache.set(key, entry);
  while (audioCache.size > AUDIO_CACHE_LIMIT) {
    const oldest = audioCache.keys().next().value;
    audioCache.delete(oldest);
  }
}

function decodeBase64(b64) {
  let clean = String(b64 || '').trim();
  const comma = clean.indexOf(',');
  if (clean.startsWith('data:') && comma !== -1) clean = clean.slice(comma + 1);
  clean = clean.replace(/\s+/g, '');
  if (!clean || typeof atob !== 'function') return new Uint8Array();
  const binary = atob(clean);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function isWav(bytes) {
  return bytes.length >= 12
    && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46
    && bytes[8] === 0x57 && bytes[9] === 0x41 && bytes[10] === 0x56 && bytes[11] === 0x45;
}

function pcm16leToWav(pcm, sampleRate) {
  const rate = Number.isFinite(sampleRate) && sampleRate > 0 ? sampleRate : 24000;
  const bytes = pcm instanceof Uint8Array ? pcm : new Uint8Array(0);
  const header = new ArrayBuffer(44);
  const view = new DataView(header);
  const setStr = (offset, value) => {
    for (let i = 0; i < value.length; i++) view.setUint8(offset + i, value.charCodeAt(i));
  };
  setStr(0, 'RIFF');
  view.setUint32(4, 36 + bytes.length, true);
  setStr(8, 'WAVE');
  setStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, rate, true);
  view.setUint32(28, rate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  setStr(36, 'data');
  view.setUint32(40, bytes.length, true);
  const out = new Uint8Array(44 + bytes.length);
  out.set(new Uint8Array(header), 0);
  out.set(bytes, 44);
  return out;
}

function toPlayableWav(bytes, mime) {
  const label = String(mime || '').toLowerCase();
  if (label.includes('wav') || isWav(bytes)) return { bytes, mime: 'audio/wav' };
  if (label.includes('l16') || label.includes('pcm') || label.includes('raw') || label.includes('linear16')) {
    const rate = /rate=(\d+)/.exec(label);
    const sampleRate = rate ? Number(rate[1]) : 24000;
    return { bytes: pcm16leToWav(bytes, sampleRate), mime: 'audio/wav' };
  }
  return { bytes, mime: label.includes('/') ? label : 'audio/wav' };
}

function extractInlineAudio(data) {
  const parts = data
    && data.candidates
    && data.candidates[0]
    && data.candidates[0].content
    && data.candidates[0].content.parts;
  if (!Array.isArray(parts)) return null;
  for (const part of parts) {
    const inline = part && (part.inlineData || part.inline_data);
    if (inline && inline.data) {
      return {
        base64: inline.data,
        mime: inline.mimeType || inline.mime_type || ''
      };
    }
  }
  return null;
}

function buildTtsRequest(text, voice) {
  return {
    contents: [{
      role: 'user',
      parts: [{
        text,
        speechMetadata: { style: GEMINI_TTS_STYLE }
      }]
    }],
    generationConfig: {
      responseModalities: ['AUDIO'],
      speechConfig: {
        languageCode: 'en-US',
        voiceConfig: {
          prebuiltVoiceConfig: { voiceName: voice }
        }
      }
    }
  };
}

function abortGeminiRequest() {
  const ctrl = activeAbort;
  activeAbort = null;
  if (!ctrl) return;
  try { ctrl.abort(); } catch (_) {}
}

function revokeActiveObjectUrl() {
  if (!activeObjectUrl) return;
  const url = activeObjectUrl;
  activeObjectUrl = '';
  try { URL.revokeObjectURL(url); } catch (_) {}
}

function stopAudioElement() {
  const audio = activeAudio;
  activeAudio = null;
  if (!audio) return;
  try { audio.pause(); } catch (_) {}
  try { audio.currentTime = 0; } catch (_) {}
  revokeActiveObjectUrl();
}

function stopAudioSource() {
  const source = activeSource;
  activeSource = null;
  if (!source) return;
  try { source.stop(); } catch (_) {}
  try { source.disconnect(); } catch (_) {}
}

function audioContextCtor() {
  const win = pageWindow();
  if (win && typeof win.AudioContext === 'function') return win.AudioContext;
  if (win && typeof win.webkitAudioContext === 'function') return win.webkitAudioContext;
  if (typeof AudioContext === 'function') return AudioContext;
  if (typeof globalThis !== 'undefined' && typeof globalThis.AudioContext === 'function') return globalThis.AudioContext;
  if (typeof globalThis !== 'undefined' && typeof globalThis.webkitAudioContext === 'function') return globalThis.webkitAudioContext;
  return null;
}

/**
 * Create or resume an AudioContext during the tap, before any await.
 * iOS Safari will not start audio that is first requested after the
 * network round-trip; resuming here keeps the gesture.
 */
function ensureAudioContext() {
  const Ctor = audioContextCtor();
  if (!Ctor) return null;
  if (!sharedAudioCtx || sharedAudioCtxCtor !== Ctor || sharedAudioCtx.state === 'closed') {
    try {
      sharedAudioCtx = new Ctor();
      sharedAudioCtxCtor = Ctor;
    } catch (_) {
      sharedAudioCtx = null;
      sharedAudioCtxCtor = null;
      return null;
    }
  }
  if (sharedAudioCtx.state === 'suspended' && typeof sharedAudioCtx.resume === 'function') {
    try {
      const pending = sharedAudioCtx.resume();
      if (pending && typeof pending.catch === 'function') pending.catch(() => {});
    } catch (_) {}
  }
  return sharedAudioCtx;
}

function audioElementCtor() {
  const win = pageWindow();
  if (win && typeof win.Audio === 'function') return win.Audio;
  if (typeof Audio === 'function') return Audio;
  if (typeof globalThis !== 'undefined' && typeof globalThis.Audio === 'function') return globalThis.Audio;
  return null;
}

function isAbortError(err) {
  if (!err) return false;
  if (err.name === 'AbortError') return true;
  return /aborted/i.test(String(err.message || ''));
}

function finishPlayback(myGen, errName) {
  if (myGen !== generation) return;
  speaking = false;
  activeText = '';
  if (errName && errName !== 'interrupted' && errName !== 'canceled' && errName !== 'cancelled') {
    showNote('讀音未能播出。請再撳一次，或檢查個瀏覽器有冇靜音。');
  }
  paint();
}

function failPlayback(myGen, reason) {
  if (myGen !== generation) return;
  speaking = false;
  activeText = '';
  if (reason === 'unsupported') showNote(UNAVAILABLE_NOTE);
  else showNote('讀音未能播出。請再撳一次。');
  paint();
}

function queueUtterance(clean, myGen) {
  if (myGen !== generation) return { ok: false, speaking: false, reason: 'stopped' };
  const Ctor = UtteranceCtor();
  const engine = synth();
  if (!Ctor || !engine) {
    failPlayback(myGen, 'unsupported');
    return { ok: false, speaking: false, reason: 'unsupported' };
  }

  let utterance;
  try {
    utterance = new Ctor(clean);
  } catch (_) {
    failPlayback(myGen, 'error');
    return { ok: false, speaking: false, reason: 'error' };
  }

  const voice = pickEnglishVoice(safeVoices());
  if (voice) {
    utterance.voice = voice;
    utterance.lang = /^en/i.test(voice.lang || '') ? voice.lang : 'en-US';
  } else {
    utterance.lang = 'en-US';
  }
  utterance.rate = SPEAK_RATE;
  utterance.pitch = 1;
  utterance.volume = 1;

  speaking = true;
  activeText = clean;
  utterance.onend = () => finishPlayback(myGen, '');
  utterance.onerror = (ev) => finishPlayback(myGen, ev && ev.error);

  try {
    engine.speak(utterance);
  } catch (_) {
    speaking = false;
    activeText = '';
    generation += 1;
    showNote('讀音未能播出。請再撳一次。');
    return { ok: false, speaking: false, reason: 'error' };
  }
  paint();
  return { ok: true, speaking: true, reason: 'started' };
}

async function requestGeminiAudio(clean, apiKey, myGen, voice) {
  const ctrl = new AbortController();
  activeAbort = ctrl;
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(GEMINI_TTS_MODEL)}:generateContent`;
  try {
    const doFetch = globalThis.fetch;
    const resp = await doFetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey
      },
      body: JSON.stringify(buildTtsRequest(clean, voice)),
      signal: ctrl.signal
    });
    if (myGen !== generation) return null;
    const data = await resp.json().catch(() => ({}));
    if (myGen !== generation || !resp.ok) return null;
    const inline = extractInlineAudio(data);
    if (!inline || !inline.base64) return null;
    const raw = decodeBase64(inline.base64);
    if (!raw.length) return null;
    return toPlayableWav(raw, inline.mime);
  } finally {
    if (activeAbort === ctrl) activeAbort = null;
  }
}

async function playWithAudioContext(ctx, entry, myGen) {
  if (ctx.state === 'suspended' && typeof ctx.resume === 'function') {
    try { await ctx.resume(); } catch (_) {}
  }
  if (myGen !== generation) return;
  const copy = entry.bytes.buffer.slice(
    entry.bytes.byteOffset,
    entry.bytes.byteOffset + entry.bytes.byteLength
  );
  const decoded = ctx.decodeAudioData(copy);
  if (!decoded || typeof decoded.then !== 'function') throw new Error('decode-unsupported');
  const audioBuffer = await decoded;
  if (myGen !== generation) return;
  const source = ctx.createBufferSource();
  source.buffer = audioBuffer;
  source.connect(ctx.destination);
  source.onended = () => {
    if (activeSource === source) activeSource = null;
    finishPlayback(myGen, '');
  };
  activeSource = source;
  source.start(0);
  if (myGen !== generation) {
    stopAudioSource();
  }
}

async function playWithAudioElement(entry, myGen, clean, voice) {
  const AudioCtor = audioElementCtor();
  if (!AudioCtor || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
    throw new Error('no-audio-element');
  }
  if (myGen !== generation) return;
  revokeActiveObjectUrl();
  const blob = new Blob([entry.bytes], { type: entry.mime || 'audio/wav' });
  const url = URL.createObjectURL(blob);
  activeObjectUrl = url;
  const audio = new AudioCtor(url);
  activeAudio = audio;
  let playSettled = false;
  audio.onended = () => {
    if (myGen !== generation) return;
    if (activeAudio === audio) activeAudio = null;
    revokeActiveObjectUrl();
    finishPlayback(myGen, '');
  };
  audio.onerror = () => {
    if (!playSettled || myGen !== generation) return;
    if (activeAudio === audio) activeAudio = null;
    revokeActiveObjectUrl();
    audioCache.delete(cacheKey(clean, voice));
    queueUtterance(clean, myGen);
  };
  try {
    const played = audio.play();
    if (played && typeof played.then === 'function') await played;
  } catch (err) {
    if (activeAudio === audio) activeAudio = null;
    revokeActiveObjectUrl();
    throw err;
  }
  playSettled = true;
  if (myGen !== generation) stopAudioElement();
}

async function playGeminiAudio(entry, myGen, clean, voice) {
  const ctx = audioContextCtor() ? ensureAudioContext() : null;
  if (ctx && typeof ctx.decodeAudioData === 'function') {
    try {
      await playWithAudioContext(ctx, entry, myGen);
      return;
    } catch (err) {
      if (myGen !== generation || isAbortError(err)) return;
    }
  }
  await playWithAudioElement(entry, myGen, clean, voice);
}

async function speakWithGemini(clean, apiKey, myGen) {
  const voice = readSavedTtsVoice();
  const key = cacheKey(clean, voice);
  try {
    let entry = audioCache.get(key) || null;
    if (!entry) {
      entry = await requestGeminiAudio(clean, apiKey, myGen, voice);
      if (myGen !== generation) return;
      if (entry) rememberAudio(key, entry);
    }
    if (myGen !== generation) return;
    if (!entry) {
      queueUtterance(clean, myGen);
      return;
    }
    await playGeminiAudio(entry, myGen, clean, voice);
  } catch (err) {
    if (myGen !== generation || isAbortError(err)) return;
    audioCache.delete(key);
    queueUtterance(clean, myGen);
  }
}

export function stopSpeak() {
  generation += 1;
  abortGeminiRequest();
  stopAudioSource();
  stopAudioElement();
  const engine = synth();
  const synthBusy = !!(engine && (engine.speaking || engine.pending));
  const shouldCancel = speaking || synthBusy;
  speaking = false;
  activeText = '';
  if (shouldCancel && engine) {
    try { engine.cancel(); } catch (_) {}
  }
  paint();
}

/**
 * Call with the sentence now on screen. Stops playback when the sentence
 * changes. Pass null when leaving a practice card so audio does not continue.
 * Never starts speech.
 */
export function preparePracticeSpeech(text) {
  if (text == null) {
    const engine = synth();
    if (speaking || (engine && (engine.speaking || engine.pending))) stopSpeak();
    return;
  }
  const next = normalizeSpeakText(text);
  if (speaking && next !== activeText) stopSpeak();
}

function settled(result) {
  return { pending: Promise.resolve(), ...result };
}

/**
 * Hear the selected Gemini voice once. A second tap while that sample
 * is still playing stops it. Never runs unless something calls it.
 */
export function previewSelectedVoice() {
  const sample = GEMINI_TTS_PREVIEW_TEXT;
  if (speaking && normalizeSpeakText(activeText) === sample) {
    stopSpeak();
    return settled({ ok: true, speaking: false, reason: 'stopped' });
  }
  if (speaking) stopSpeak();
  return toggleSpeak(sample);
}

export function toggleSpeak(text) {
  if (speakTapAction(speaking) === 'stop') {
    stopSpeak();
    return settled({ ok: true, speaking: false, reason: 'stopped' });
  }

  const apiKey = readSavedGeminiApiKey();
  if (!apiKey && !isSpeechSupported()) {
    return settled({ ok: false, speaking: false, reason: 'unsupported' });
  }

  const clean = normalizeSpeakText(text);
  if (!clean) return settled({ ok: false, speaking: false, reason: 'empty' });

  if (!apiKey) {
    const Ctor = UtteranceCtor();
    const engine = synth();
    if (!Ctor || !engine) return settled({ ok: false, speaking: false, reason: 'unsupported' });
    let utterance;
    try {
      utterance = new Ctor(clean);
    } catch (_) {
      return settled({ ok: false, speaking: false, reason: 'error' });
    }
    const voice = pickEnglishVoice(safeVoices());
    if (voice) {
      utterance.voice = voice;
      utterance.lang = /^en/i.test(voice.lang || '') ? voice.lang : 'en-US';
    } else {
      utterance.lang = 'en-US';
    }
    utterance.rate = SPEAK_RATE;
    utterance.pitch = 1;
    utterance.volume = 1;

    generation += 1;
    const myGen = generation;
    speaking = true;
    activeText = clean;
    utterance.onend = () => finishPlayback(myGen, '');
    utterance.onerror = (ev) => finishPlayback(myGen, ev && ev.error);
    try {
      engine.speak(utterance);
    } catch (_) {
      speaking = false;
      activeText = '';
      generation += 1;
      return settled({ ok: false, speaking: false, reason: 'error' });
    }
    paint();
    return settled({ ok: true, speaking: true, reason: 'started' });
  }

  generation += 1;
  const myGen = generation;
  speaking = true;
  activeText = clean;
  ensureAudioContext();
  paint();
  const pending = speakWithGemini(clean, apiKey, myGen);
  return { ok: true, speaking: true, reason: 'started', pending };
}

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function speakControlHtml({ buttonId, noteId }) {
  const btn = String(buttonId || 'btnSpeak').replace(/[^A-Za-z0-9_-]/g, '') || 'btnSpeak';
  const note = String(noteId || 'speakNote').replace(/[^A-Za-z0-9_-]/g, '') || 'speakNote';
  const selected = readSavedTtsVoice();
  const options = GEMINI_TTS_VOICES.map((voice) => {
    const picked = voice.name === selected ? ' selected' : '';
    return `<option value="${escapeHtml(voice.name)}"${picked}>${escapeHtml(voice.name)} · ${escapeHtml(voice.trait)}</option>`;
  }).join('');
  return `
    <div class="speak-row">
      <button type="button" class="btn btn-speak" id="${btn}" aria-pressed="false" aria-label="讀出呢句英文">🔊 讀音</button>
      <div class="speak-voice-row">
        <span class="voice-pick-kicker" id="${btn}VoiceLabel">聲線</span>
        <select class="voice-select" id="${btn}Voice" aria-labelledby="${btn}VoiceLabel">${options}</select>
        <button type="button" class="btn btn-voice-preview" data-voice-preview="1" aria-pressed="false" aria-label="試聽所選聲線">試聲</button>
      </div>
      <p class="speak-note" id="${note}" hidden></p>
    </div>
  `;
}

export function mountSpeakButton(button, { getText, noteEl } = {}) {
  mountedBtn = button || null;
  mountedGetText = typeof getText === 'function' ? getText : (() => '');
  mountedNote = noteEl || null;
  if (!button) return;
  bindVoicePicker(button);

  if (!isSpeechSupported() && !readSavedGeminiApiKey()) {
    button.disabled = true;
    button.setAttribute('aria-disabled', 'true');
    button.textContent = '🔊 讀音';
    showNote(UNAVAILABLE_NOTE);
    return;
  }

  button.disabled = false;
  button.removeAttribute('aria-disabled');
  showNote('');
  paint();

  if (button.dataset.speakBound === '1') return;
  button.dataset.speakBound = '1';

  button.addEventListener('pointerdown', () => {
    const el = document.activeElement;
    typingEl = el && el !== button && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') ? el : null;
  });

  button.addEventListener('click', () => {
    const text = mountedGetText ? mountedGetText() : '';
    const result = toggleSpeak(text);
    if (!result.ok && result.reason === 'unsupported') showNote(UNAVAILABLE_NOTE);
    else if (!result.ok && result.reason === 'empty') showNote('呢句未有英文可讀。');
    else if (!result.ok && result.reason === 'error') showNote('讀音未能播出。請再撳一次。');
    else showNote('');
    paint();
    if (typingEl && typingEl.isConnected) {
      try { typingEl.focus(); } catch (_) {}
    }
  });
}

function warmVoices() {
  if (!isSpeechSupported()) return;
  const engine = synth();
  if (!engine) return;
  try { engine.getVoices(); } catch (_) {}
  try {
    engine.addEventListener('voiceschanged', () => {
      try { engine.getVoices(); } catch (_) {}
    });
  } catch (_) {}
}

if (typeof window !== 'undefined') warmVoices();
