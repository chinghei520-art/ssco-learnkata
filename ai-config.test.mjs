import assert from 'node:assert/strict';
import test from 'node:test';
import { loadAiConfig, resolveAiConfigSync, saveAiConfig } from './auth-sync.js';

const STORAGE_KEY = 'ssco-learnkata-ai-cfg-v1';

test('a newer cloud copy of ai_config supplies the saved voice', () => {
  const decision = resolveAiConfigSync(
    {
      apiKey: 'local-key',
      model: 'gemini-3.5-flash-lite',
      ttsVoice: 'Kore',
      updatedAt: '2026-12-01T00:00:00.000Z'
    },
    {
      apiKey: 'remote-key',
      model: 'gemini-3.5-flash-lite',
      ttsVoice: 'Sulafat',
      updatedAt: '2026-12-02T00:00:00.000Z'
    },
    true
  );
  assert.equal(decision.push, false);
  assert.equal(decision.config.ttsVoice, 'Sulafat');
  assert.equal(decision.config.apiKey, 'remote-key');
  assert.equal(Object.hasOwn(decision.config, 'ttsVoiceSet'), false);
});

test('a newer local voice is pushed with the existing key', () => {
  const decision = resolveAiConfigSync(
    {
      apiKey: 'local-key',
      model: 'gemini-3.5-flash',
      ttsVoice: 'Kore',
      updatedAt: '2026-12-03T00:00:00.000Z'
    },
    {
      apiKey: 'remote-key',
      model: 'gemini-3.5-flash-lite',
      ttsVoice: 'Iapetus',
      updatedAt: '2026-12-02T00:00:00.000Z'
    },
    true
  );
  assert.equal(decision.push, true);
  assert.equal(decision.config.ttsVoice, 'Kore');
  assert.equal(decision.config.apiKey, 'local-key');
  assert.equal(decision.config.model, 'gemini-3.5-flash');
});

test('a missing or unknown voice stays Iapetus', () => {
  const missing = resolveAiConfigSync(
    { apiKey: '', model: '', updatedAt: '' },
    {
      apiKey: 'remote-key',
      model: 'gemini-3.5-flash-lite',
      updatedAt: '2026-12-02T00:00:00.000Z'
    },
    true
  );
  assert.equal(missing.push, false);
  assert.equal(missing.config.ttsVoice, 'Iapetus');

  const unknown = resolveAiConfigSync(
    { apiKey: 'kept-key', ttsVoice: 'NotAVoice', updatedAt: '2026-12-04T00:00:00.000Z' },
    null,
    false
  );
  assert.equal(unknown.push, true);
  assert.equal(unknown.config.ttsVoice, 'Iapetus');
  assert.equal(unknown.config.apiKey, 'kept-key');
});

test('a saved voice with no key still syncs when the cloud doc is missing', () => {
  const decision = resolveAiConfigSync(
    { apiKey: '', ttsVoice: 'Zephyr', updatedAt: '2026-12-04T00:00:00.000Z' },
    null,
    false
  );
  assert.equal(decision.push, true);
  assert.equal(decision.config.ttsVoice, 'Zephyr');
  assert.equal(decision.config.apiKey, '');
});

test('saving the key keeps the voice, and saving the voice keeps the key', async () => {
  const mem = new Map();
  const storage = {
    getItem: (key) => (mem.has(key) ? mem.get(key) : null),
    setItem: (key, value) => mem.set(key, String(value)),
    removeItem: (key) => mem.delete(key)
  };
  globalThis.localStorage = storage;
  globalThis.window = { localStorage: storage };

  const first = await saveAiConfig(null, {
    apiKey: 'kept-key',
    model: 'gemini-3.5-flash-lite',
    ttsVoice: 'Kore'
  });
  assert.equal(first.ttsVoice, 'Kore');
  assert.equal(first.apiKey, 'kept-key');

  const second = await saveAiConfig(null, { apiKey: 'kept-key', model: 'gemini-3.5-flash' });
  assert.equal(second.ttsVoice, 'Kore');
  assert.equal(second.apiKey, 'kept-key');
  assert.equal(second.model, 'gemini-3.5-flash');

  const cleared = await saveAiConfig(null, { apiKey: '', model: 'gemini-3.5-flash' });
  assert.equal(cleared.apiKey, '');
  assert.equal(cleared.ttsVoice, 'Kore');

  const voiceOnly = await saveAiConfig(null, { ttsVoice: 'Sulafat' });
  assert.equal(voiceOnly.ttsVoice, 'Sulafat');
  assert.equal(voiceOnly.apiKey, '');

  const loaded = await loadAiConfig(null);
  assert.equal(loaded.ttsVoice, 'Sulafat');
  assert.equal(loaded.apiKey, '');
  assert.equal(JSON.parse(storage.getItem(STORAGE_KEY)).ttsVoice, 'Sulafat');
  assert.equal(JSON.stringify(loaded).includes('ttsVoiceSet'), false);
});
