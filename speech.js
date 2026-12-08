// speech.js
// Shared read-aloud for 生字熱身 and 背句打字.
// Uses the browser Web Speech API only (speechSynthesis). No network TTS,
// no pre-recorded audio. Voice quality still depends on what the device exposes.
//
// UX: one control. The first tap speaks. Tapping again while speech is
// in progress stops it and does not restart. Changing card / chunk / tab
// stops playback. Nothing autoplays — speak() runs only from the click.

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
}

export function stopSpeak() {
  generation += 1;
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

export function toggleSpeak(text) {
  if (!isSpeechSupported()) {
    return { ok: false, speaking: false, reason: 'unsupported' };
  }
  if (speakTapAction(speaking) === 'stop') {
    stopSpeak();
    return { ok: true, speaking: false, reason: 'stopped' };
  }

  const clean = normalizeSpeakText(text);
  if (!clean) return { ok: false, speaking: false, reason: 'empty' };

  const Ctor = UtteranceCtor();
  const engine = synth();
  if (!Ctor || !engine) return { ok: false, speaking: false, reason: 'unsupported' };

  let utterance;
  try {
    utterance = new Ctor(clean);
  } catch (_) {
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

  generation += 1;
  const myGen = generation;
  speaking = true;
  activeText = clean;

  const finish = (errName) => {
    if (myGen !== generation) return;
    speaking = false;
    activeText = '';
    if (errName && errName !== 'interrupted' && errName !== 'canceled' && errName !== 'cancelled') {
      showNote('讀音未能播出。請再撳一次，或檢查個瀏覽器有冇靜音。');
    }
    paint();
  };
  utterance.onend = () => finish('');
  utterance.onerror = (ev) => finish(ev && ev.error);

  try {
    engine.speak(utterance);
  } catch (_) {
    speaking = false;
    activeText = '';
    generation += 1;
    return { ok: false, speaking: false, reason: 'error' };
  }
  paint();
  return { ok: true, speaking: true, reason: 'started' };
}

export function speakControlHtml({ buttonId, noteId }) {
  const btn = String(buttonId || 'btnSpeak').replace(/[^A-Za-z0-9_-]/g, '') || 'btnSpeak';
  const note = String(noteId || 'speakNote').replace(/[^A-Za-z0-9_-]/g, '') || 'speakNote';
  return `
    <div class="speak-row">
      <button type="button" class="btn btn-speak" id="${btn}" aria-pressed="false" aria-label="讀出呢句英文">🔊 讀音</button>
      <p class="speak-note" id="${note}" hidden></p>
    </div>
  `;
}

export function mountSpeakButton(button, { getText, noteEl } = {}) {
  mountedBtn = button || null;
  mountedGetText = typeof getText === 'function' ? getText : (() => '');
  mountedNote = noteEl || null;
  if (!button) return;

  if (!isSpeechSupported()) {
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
