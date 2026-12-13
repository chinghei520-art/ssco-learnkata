import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import {
  GEMINI_TTS_MODEL,
  GEMINI_TTS_PREVIEW_TEXT,
  GEMINI_TTS_VOICE,
  GEMINI_TTS_VOICES,
  applyTtsVoiceChoice,
  preparePracticeSpeech,
  previewSelectedVoice,
  readSavedGeminiApiKey,
  readSavedTtsVoice,
  saveTtsVoice,
  speakControlHtml,
  stopSpeak,
  toggleSpeak
} from './speech.js';
import fs from 'node:fs';

const SECRET = 'gemini-test-key-do-not-log';
const STORAGE_KEY = 'ssco-learnkata-ai-cfg-v1';

function silentWavBytes() {
  const sampleRate = 24000;
  const data = new Uint8Array(2);
  const header = new ArrayBuffer(44);
  const view = new DataView(header);
  const setStr = (offset, value) => {
    for (let i = 0; i < value.length; i++) view.setUint8(offset + i, value.charCodeAt(i));
  };
  setStr(0, 'RIFF');
  view.setUint32(4, 36 + data.length, true);
  setStr(8, 'WAVE');
  setStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  setStr(36, 'data');
  view.setUint32(40, data.length, true);
  const out = new Uint8Array(44 + data.length);
  out.set(new Uint8Array(header), 0);
  out.set(data, 44);
  return out;
}

function toBase64(bytes) {
  return Buffer.from(bytes).toString('base64');
}

function installSynth() {
  const spoken = [];
  const state = { cancels: 0, speaking: false, pending: false };
  globalThis.SpeechSynthesisUtterance = class {
    constructor(text) {
      this.text = text;
      this.lang = '';
      this.rate = 1;
      this.pitch = 1;
      this.volume = 1;
    }
  };
  const engine = {
    get speaking() { return state.speaking; },
    get pending() { return state.pending; },
    getVoices() {
      return [{ name: 'Samantha', lang: 'en-US', localService: true }];
    },
    speak(utterance) {
      spoken.push(utterance);
      state.speaking = true;
    },
    cancel() {
      state.cancels += 1;
      state.speaking = false;
      state.pending = false;
    },
    addEventListener() {}
  };
  return { spoken, state, engine };
}

function installWindow({ engine, apiKey, withContext = true, withElement = true } = {}) {
  const store = new Map();
  if (apiKey) {
    store.set(STORAGE_KEY, JSON.stringify({
      apiKey,
      model: 'gemini-3.5-flash-lite',
      updatedAt: '2026-12-13T00:00:00.000Z'
    }));
  }
  const blobs = [];
  const originalCreate = URL.createObjectURL;
  const originalRevoke = URL.revokeObjectURL;
  URL.createObjectURL = (blob) => {
    blobs.push(blob);
    return `blob:test/${blobs.length}`;
  };
  URL.revokeObjectURL = () => {};

  class FakeAudio {
    constructor(src) {
      this.src = src;
      this.paused = true;
      this.currentTime = 0;
      FakeAudio.latest = this;
    }
    play() {
      this.paused = false;
      FakeAudio.plays += 1;
      return Promise.resolve();
    }
    pause() {
      this.paused = true;
      FakeAudio.pauses += 1;
    }
  }
  FakeAudio.plays = 0;
  FakeAudio.pauses = 0;
  FakeAudio.latest = null;

  class FakeCtx {
    constructor() {
      this.state = 'suspended';
      this.destination = {};
      FakeCtx.created += 1;
    }
    resume() {
      this.state = 'running';
      FakeCtx.resumes += 1;
      return Promise.resolve();
    }
    decodeAudioData(buffer) {
      FakeCtx.decoded.push(buffer);
      return Promise.resolve({ duration: 0.5 });
    }
    createBufferSource() {
      const source = {
        buffer: null,
        started: false,
        stopped: false,
        onended: null,
        connect() {},
        disconnect() {},
        start() {
          source.started = true;
          FakeCtx.starts += 1;
        },
        stop() {
          source.stopped = true;
          FakeCtx.stops += 1;
        }
      };
      FakeCtx.latestSource = source;
      return source;
    }
  }
  FakeCtx.created = 0;
  FakeCtx.resumes = 0;
  FakeCtx.starts = 0;
  FakeCtx.stops = 0;
  FakeCtx.decoded = [];
  FakeCtx.latestSource = null;

  globalThis.window = {
    speechSynthesis: engine,
    localStorage: {
      getItem: (key) => (store.has(key) ? store.get(key) : null),
      setItem: (key, value) => store.set(key, value),
      removeItem: (key) => store.delete(key)
    },
    AudioContext: withContext ? FakeCtx : undefined,
    Audio: withElement ? FakeAudio : undefined
  };

  return {
    blobs,
    FakeAudio,
    FakeCtx,
    restoreUrl() {
      URL.createObjectURL = originalCreate;
      URL.revokeObjectURL = originalRevoke;
    }
  };
}

function jsonResponse(body, ok = true, status = 200) {
  return {
    ok,
    status,
    json: async () => body
  };
}

function audioResponse(mime, bytes) {
  return jsonResponse({
    candidates: [{
      content: {
        parts: [{
          inlineData: {
            mimeType: mime,
            data: toBase64(bytes)
          }
        }]
      }
    }]
  });
}

describe('gemini read-aloud', { concurrency: 1 }, () => {
  test('reads the saved Gemini key and does not invent a second field', () => {
    const { engine } = installSynth();
    const env = installWindow({ engine, apiKey: `  ${SECRET}  ` });
    try {
      assert.equal(readSavedGeminiApiKey(), SECRET);
      globalThis.window.localStorage.removeItem(STORAGE_KEY);
      assert.equal(readSavedGeminiApiKey(), '');
    } finally {
      env.restoreUrl();
    }
  });

  test('without a key, speak stays on speechSynthesis and does not call the network', async () => {
    const { spoken, engine } = installSynth();
    const env = installWindow({ engine, apiKey: '' });
    let fetches = 0;
    globalThis.fetch = async () => {
      fetches += 1;
      throw new Error('should not fetch');
    };
    try {
      stopSpeak();
      const started = toggleSpeak('  The train stopped.  ');
      await started.pending;
      assert.equal(started.reason, 'started');
      assert.equal(fetches, 0);
      assert.equal(spoken.length, 1);
      assert.equal(spoken[0].text, 'The train stopped.');
      assert.equal(env.FakeCtx.starts, 0);
    } finally {
      stopSpeak();
      env.restoreUrl();
    }
  });

  test('a saved key requests Gemini TTS once, plays it, and replays from memory', async () => {
    const { spoken, engine } = installSynth();
    const env = installWindow({ engine, apiKey: SECRET });
    const calls = [];
    const logs = [];
    const methods = ['log', 'info', 'warn', 'error', 'debug'];
    const original = {};
    for (const method of methods) {
      original[method] = console[method];
      console[method] = (...args) => {
        logs.push(args.map((item) => String(item)).join(' '));
      };
    }
    globalThis.fetch = async (url, opts) => {
      calls.push({ url: String(url), opts });
      return audioResponse('audio/wav', silentWavBytes());
    };
    try {
      stopSpeak();
      const first = toggleSpeak('Staff were deployed.');
      assert.equal(first.reason, 'started');
      assert.equal(first.speaking, true);
      assert.equal(env.FakeCtx.resumes > 0, true);
      await first.pending;
      assert.equal(calls.length, 1);
      assert.equal(spoken.length, 0);
      assert.equal(env.FakeCtx.starts, 1);
      assert.match(calls[0].url, new RegExp(`models/${GEMINI_TTS_MODEL}:generateContent`));
      assert.equal(calls[0].url.includes('generativelanguage.googleapis.com/v1beta'), true);
      assert.equal(calls[0].url.includes(SECRET), false);
      assert.equal(calls[0].opts.headers['x-goog-api-key'], SECRET);
      const body = JSON.parse(calls[0].opts.body);
      assert.equal(body.contents[0].parts[0].text, 'Staff were deployed.');
      assert.equal(body.contents[0].parts[0].speechMetadata.style, 'clear and steady');
      assert.equal(body.generationConfig.responseModalities[0], 'AUDIO');
      assert.equal(body.generationConfig.speechConfig.languageCode, 'en-US');
      assert.equal(
        body.generationConfig.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName,
        GEMINI_TTS_VOICE
      );
      assert.equal(JSON.stringify(body).includes(SECRET), false);
      assert.equal(logs.some((line) => line.includes(SECRET)), false);

      const stopped = toggleSpeak('Staff were deployed.');
      assert.equal(stopped.reason, 'stopped');
      assert.equal(env.FakeCtx.stops, 1);
      assert.equal(calls.length, 1);

      const again = toggleSpeak('Staff were deployed.');
      await again.pending;
      assert.equal(calls.length, 1);
      assert.equal(env.FakeCtx.starts, 2);
      assert.equal(spoken.length, 0);
    } finally {
      for (const method of methods) console[method] = original[method];
      stopSpeak();
      env.restoreUrl();
    }
  });

  test('a failed TTS request falls back to the browser voice', async () => {
    const { spoken, engine } = installSynth();
    const env = installWindow({ engine, apiKey: SECRET });
    globalThis.fetch = async () => jsonResponse({ error: { message: 'unavailable' } }, false, 503);
    try {
      stopSpeak();
      const started = toggleSpeak('The PEP was reset.');
      await started.pending;
      assert.equal(spoken.length, 1);
      assert.equal(spoken[0].text, 'The PEP was reset.');
      assert.equal(spoken[0].lang, 'en-US');
      assert.equal(env.FakeCtx.starts, 0);
    } finally {
      stopSpeak();
      env.restoreUrl();
    }
  });

  test('stopping during the request aborts it and does not fall back', async () => {
    const { spoken, engine } = installSynth();
    const env = installWindow({ engine, apiKey: SECRET });
    let signal;
    globalThis.fetch = (_url, opts) => new Promise((resolve, reject) => {
      signal = opts.signal;
      const fail = () => {
        const err = new Error('The operation was aborted.');
        err.name = 'AbortError';
        reject(err);
      };
      if (opts.signal.aborted) fail();
      else opts.signal.addEventListener('abort', fail, { once: true });
    });
    try {
      stopSpeak();
      const started = toggleSpeak('Hold this sentence.');
      assert.equal(started.speaking, true);
      preparePracticeSpeech('Hold this sentence.');
      assert.equal(signal.aborted, false);
      preparePracticeSpeech('A different sentence.');
      assert.equal(signal.aborted, true);
      await started.pending;
      assert.equal(spoken.length, 0);
      assert.equal(env.FakeCtx.starts, 0);

      let signal2;
      globalThis.fetch = (_url, opts) => new Promise((resolve, reject) => {
        signal2 = opts.signal;
        opts.signal.addEventListener('abort', () => {
          const err = new Error('aborted');
          err.name = 'AbortError';
          reject(err);
        }, { once: true });
      });
      const again = toggleSpeak('Keep waiting.');
      const stopped = toggleSpeak('Keep waiting.');
      assert.equal(stopped.reason, 'stopped');
      assert.equal(signal2.aborted, true);
      await again.pending;
      assert.equal(spoken.length, 0);
    } finally {
      stopSpeak();
      env.restoreUrl();
    }
  });

  test('raw PCM is wrapped as WAV before the audio element plays it', async () => {
    const { spoken, engine } = installSynth();
    const env = installWindow({ engine, apiKey: SECRET, withContext: false, withElement: true });
    const pcm = new Uint8Array([0, 0, 1, 0]);
    globalThis.fetch = async () => audioResponse('audio/L16;rate=24000', pcm);
    try {
      stopSpeak();
      const started = toggleSpeak('Platform screen doors closed.');
      await started.pending;
      assert.equal(spoken.length, 0);
      assert.equal(env.FakeAudio.plays, 1);
      assert.equal(env.blobs.length, 1);
      assert.equal(env.blobs[0].type, 'audio/wav');
      const played = new Uint8Array(await env.blobs[0].arrayBuffer());
      assert.equal(String.fromCharCode(...played.slice(0, 4)), 'RIFF');
      assert.equal(played.length, 44 + pcm.length);

      const stopped = toggleSpeak('Platform screen doors closed.');
      assert.equal(stopped.reason, 'stopped');
      assert.equal(env.FakeAudio.pauses, 1);
    } finally {
      stopSpeak();
      env.restoreUrl();
    }
  });

  test('the picker offers the official prebuilt voices and defaults to Iapetus', () => {
    const { engine } = installSynth();
    const env = installWindow({ engine, apiKey: '' });
    try {
      const official = [
        'Achernar', 'Achird', 'Algenib', 'Algieba', 'Alnilam', 'Aoede', 'Autonoe',
        'Callirrhoe', 'Charon', 'Despina', 'Enceladus', 'Erinome', 'Fenrir', 'Gacrux',
        'Iapetus', 'Kore', 'Laomedeia', 'Leda', 'Orus', 'Puck', 'Pulcherrima',
        'Rasalgethi', 'Sadachbia', 'Sadaltager', 'Schedar', 'Sulafat', 'Umbriel',
        'Vindemiatrix', 'Zephyr', 'Zubenelgenubi'
      ];
      assert.deepEqual(GEMINI_TTS_VOICES.map((voice) => voice.name), official);
      assert.equal(GEMINI_TTS_VOICES.find((voice) => voice.name === 'Iapetus').trait, 'Clear');
      assert.equal(readSavedTtsVoice(), GEMINI_TTS_VOICE);
      const html = speakControlHtml({ buttonId: 'btnVocabSpeak', noteId: 'vocabSpeakNote' });
      assert.equal(html.match(/<option /g).length, official.length);
      for (const voice of GEMINI_TTS_VOICES) {
        assert.match(html, new RegExp(`value="${voice.name}"`));
        assert.match(html, new RegExp(`${voice.name} · ${voice.trait.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
      }
      assert.match(html, /value="Iapetus" selected/);
      assert.equal((html.match(/ selected/g) || []).length, 1);
      assert.match(html, /聲線/);
      assert.match(html, /試聽所選聲線/);
      assert.doesNotMatch(html, /inpGeminiKey|AIza|apiKey|type="password"/);
      const vocab = fs.readFileSync(new URL('./vocab-tab.js', import.meta.url), 'utf8');
      const sentences = fs.readFileSync(new URL('./app.js', import.meta.url), 'utf8');
      assert.ok(vocab.indexOf('speakControlHtml') < vocab.indexOf('vocab-sentence'));
      assert.ok(sentences.indexOf("speakControlHtml({ buttonId: 'btnSentenceSpeak'") < sentences.indexOf('id="cueBoxEl"'));
    } finally {
      env.restoreUrl();
    }
  });

  test('a chosen voice is what Gemini receives, and a new voice does not replay the old clip', async () => {
    const { spoken, engine } = installSynth();
    const env = installWindow({ engine, apiKey: SECRET });
    const calls = [];
    const logs = [];
    const methods = ['log', 'info', 'warn', 'error', 'debug'];
    const original = {};
    for (const method of methods) {
      original[method] = console[method];
      console[method] = (...args) => {
        logs.push(args.map((item) => String(item)).join(' '));
      };
    }
    let round = 0;
    globalThis.fetch = async (url, opts) => {
      calls.push({ url: String(url), opts });
      round += 1;
      const pcm = round === 1 ? new Uint8Array([1, 0]) : new Uint8Array([2, 0, 3, 0, 4, 0]);
      return audioResponse('audio/wav', pcmToWav(pcm));
    };
    try {
      stopSpeak();
      const sentence = 'Voice choice stays on the next read.';
      const first = toggleSpeak(sentence);
      await first.pending;
      assert.equal(calls.length, 1);
      const firstBody = JSON.parse(calls[0].opts.body);
      assert.equal(
        firstBody.generationConfig.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName,
        'Iapetus'
      );
      const firstBytes = env.FakeCtx.decoded[0].byteLength;
      assert.equal(env.FakeCtx.starts, 1);

      const chosen = applyTtsVoiceChoice('Kore');
      assert.equal(chosen, 'Kore');
      assert.equal(calls.length, 1);
      assert.equal(readSavedTtsVoice(), 'Kore');
      const stored = JSON.parse(globalThis.window.localStorage.getItem(STORAGE_KEY));
      assert.equal(stored.ttsVoice, 'Kore');
      assert.equal(stored.apiKey, SECRET);
      assert.equal(stored.model, 'gemini-3.5-flash-lite');

      const html = speakControlHtml({ buttonId: 'btnSentenceSpeak', noteId: 'sentenceSpeakNote' });
      assert.match(html, /value="Kore" selected/);
      assert.doesNotMatch(html, /value="Iapetus" selected/);

      const second = toggleSpeak(sentence);
      await second.pending;
      assert.equal(calls.length, 2);
      const secondBody = JSON.parse(calls[1].opts.body);
      assert.equal(
        secondBody.generationConfig.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName,
        'Kore'
      );
      assert.equal(secondBody.generationConfig.speechConfig.languageCode, 'en-US');
      assert.equal(secondBody.contents[0].parts[0].text, sentence);
      assert.notEqual(env.FakeCtx.decoded[1].byteLength, firstBytes);
      assert.equal(env.FakeCtx.starts, 2);
      assert.equal(spoken.length, 0);
      assert.equal(logs.some((line) => line.includes(SECRET)), false);
      assert.equal(calls.every((call) => call.opts.headers['x-goog-api-key'] === SECRET), true);
      assert.equal(calls.every((call) => !String(call.url).includes(SECRET)), true);

      const ignored = applyTtsVoiceChoice('Not a real voice');
      assert.equal(ignored, 'Iapetus');
      assert.equal(calls.length, 2);
      const again = toggleSpeak('A different line for the default voice.');
      await again.pending;
      assert.equal(calls.length, 3);
      const thirdBody = JSON.parse(calls[2].opts.body);
      assert.equal(
        thirdBody.generationConfig.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName,
        'Iapetus'
      );
    } finally {
      for (const method of methods) console[method] = original[method];
      stopSpeak();
      env.restoreUrl();
    }
  });

  test('試聲 speaks only when asked, using the selected voice', async () => {
    const { engine } = installSynth();
    const env = installWindow({ engine, apiKey: SECRET });
    const calls = [];
    globalThis.fetch = async (_url, opts) => {
      calls.push(JSON.parse(opts.body));
      return audioResponse('audio/wav', silentWavBytes());
    };
    try {
      stopSpeak();
      saveTtsVoice('Zephyr');
      assert.equal(calls.length, 0);
      const started = previewSelectedVoice();
      assert.equal(started.reason, 'started');
      await started.pending;
      assert.equal(calls.length, 1);
      assert.equal(calls[0].contents[0].parts[0].text, GEMINI_TTS_PREVIEW_TEXT);
      assert.equal(
        calls[0].generationConfig.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName,
        'Zephyr'
      );
      const stopped = previewSelectedVoice();
      assert.equal(stopped.reason, 'stopped');
      await Promise.resolve();
      assert.equal(calls.length, 1);
    } finally {
      stopSpeak();
      env.restoreUrl();
    }
  });
});

function pcmToWav(pcm) {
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
  view.setUint32(24, 24000, true);
  view.setUint32(28, 48000, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  setStr(36, 'data');
  view.setUint32(40, bytes.length, true);
  const out = new Uint8Array(44 + bytes.length);
  out.set(new Uint8Array(header), 0);
  out.set(bytes, 44);
  return out;
}
