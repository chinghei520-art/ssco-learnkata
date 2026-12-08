import assert from 'node:assert/strict';
import test from 'node:test';
import {
  SPEAK_RATE,
  buildFilledSentence,
  normalizeSpeakText,
  pickEnglishVoice,
  preparePracticeSpeech,
  rankEnglishVoice,
  speakTapAction,
  stopSpeak,
  toggleSpeak
} from './speech.js';

test('speak tap stops while speaking and does not restart', () => {
  assert.equal(speakTapAction(false), 'start');
  assert.equal(speakTapAction(true), 'stop');
});

test('filled vocab sentence uses the canonical answer and glues punctuation', () => {
  const sentence = buildFilledSentence({
    words: [
      { en: 'The' },
      { en: 'PEP' },
      { en: 'was' },
      { en: null },
      { en: 'after' },
      { en: 'the' },
      { en: 'incident' },
      { en: '.' }
    ],
    blankIndex: 3,
    answers: ['reset', 'resets']
  });
  assert.equal(sentence, 'The PEP was reset after the incident.');
});

test('multi-word blank stays in the spoken sentence', () => {
  const sentence = buildFilledSentence({
    words: [
      { en: 'He reported' },
      { en: null },
      { en: ',' },
      { en: 'then left' },
      { en: '.' }
    ],
    blankIndex: 1,
    answers: ['passenger accident']
  });
  assert.equal(sentence, 'He reported passenger accident, then left.');
});

test('normalize collapses whitespace', () => {
  assert.equal(normalizeSpeakText('  The   train \n stopped. '), 'The train stopped.');
});

test('non-English voices are not selectable', () => {
  assert.equal(rankEnglishVoice(null), -1);
  assert.equal(rankEnglishVoice({ lang: 'zh-HK', name: 'Ting-Ting', localService: true }), -1);
  assert.equal(rankEnglishVoice({ lang: '', name: 'Google US English' }), -1);
  assert.equal(pickEnglishVoice([{ lang: 'zh-HK', name: 'Ting-Ting' }]), null);
  assert.equal(pickEnglishVoice([]), null);
  assert.equal(pickEnglishVoice(null), null);
});

test('remote Google en-US beats flat local voices (localService is not a bonus)', () => {
  const daniel = { name: 'Daniel', lang: 'en-GB', localService: true };
  const google = { name: 'Google US English', lang: 'en-US', localService: false };
  const samantha = { name: 'Samantha', lang: 'en-US', localService: true };
  const david = {
    name: 'Microsoft David - English (United States)',
    lang: 'en-US',
    localService: true
  };
  const picked = pickEnglishVoice([
    daniel,
    google,
    samantha,
    david,
    { name: 'Ting-Ting', lang: 'zh-HK', localService: true }
  ]);
  assert.equal(picked.name, 'Google US English');
  assert.ok(rankEnglishVoice(google) > rankEnglishVoice(david));
  assert.ok(rankEnglishVoice(david) > rankEnglishVoice(samantha));
  assert.ok(rankEnglishVoice(samantha) > rankEnglishVoice(daniel));
});

test('neural and premium voices outrank Google and compact locals', () => {
  const aria = {
    name: 'Microsoft Aria Online (Natural) - English (United States)',
    lang: 'en-US',
    localService: false
  };
  const ava = {
    name: 'Ava',
    lang: 'en-US',
    localService: true,
    voiceURI: 'com.apple.voice.premium.en-US.Ava'
  };
  const enhanced = { name: 'Samantha (Enhanced)', lang: 'en-US', localService: true };
  const google = { name: 'Google US English', lang: 'en-US', localService: false };
  const compact = {
    name: 'Samantha',
    lang: 'en-US',
    localService: true,
    voiceURI: 'com.apple.voice.compact.en-US.Samantha'
  };
  const wavenet = { name: 'en-US-Wavenet-D', lang: 'en-US', localService: false };
  const siri = { name: 'Siri Voice 1', lang: 'en-US', localService: true };

  assert.equal(pickEnglishVoice([compact, google, ava, aria]).name, aria.name);
  assert.ok(rankEnglishVoice(aria) > rankEnglishVoice(ava));
  assert.ok(rankEnglishVoice(ava) > rankEnglishVoice(google));
  assert.ok(rankEnglishVoice(enhanced) > rankEnglishVoice(google));
  assert.ok(rankEnglishVoice(enhanced) > rankEnglishVoice(compact));
  assert.ok(rankEnglishVoice(wavenet) > rankEnglishVoice(google));
  assert.ok(rankEnglishVoice(siri) > rankEnglishVoice(google));
});

test('a neural voice beats a flat en-US local even in another accent', () => {
  const sonia = {
    name: 'Microsoft Sonia Online (Natural) - English (United Kingdom)',
    lang: 'en-GB',
    localService: false
  };
  const alex = { name: 'Alex', lang: 'en-US', localService: true };
  const aria = {
    name: 'Microsoft Aria Online (Natural) - English (United States)',
    lang: 'en-US',
    localService: false
  };
  const premiumAu = {
    name: 'Karen',
    lang: 'en-AU',
    localService: true,
    voiceURI: 'com.apple.voice.premium.en-AU.Karen'
  };
  assert.equal(pickEnglishVoice([alex, sonia]).name, sonia.name);
  assert.equal(pickEnglishVoice([sonia, aria, premiumAu]).name, aria.name);
  assert.ok(rankEnglishVoice(premiumAu) > rankEnglishVoice({ name: 'Google US English', lang: 'en-US' }));
});

test('en-US stays preferred within a quality tier, including plain locals', () => {
  const googleUs = { name: 'Google US English', lang: 'en-US', localService: false };
  const googleUk = { name: 'Google UK English Female', lang: 'en-GB', localService: false };
  const samantha = { name: 'Samantha', lang: 'en-US', localService: true };
  const karen = { name: 'Karen', lang: 'en-AU', localService: true };
  assert.equal(pickEnglishVoice([googleUk, googleUs]).name, 'Google US English');
  assert.ok(rankEnglishVoice(samantha) > rankEnglishVoice(googleUk));
  assert.equal(pickEnglishVoice([
    { name: 'Daniel', lang: 'en-GB', localService: true },
    samantha,
    karen,
    { name: 'Ting-Ting', lang: 'zh-HK', localService: true }
  ]).name, 'Samantha');
  assert.ok(rankEnglishVoice({ name: 'Samantha', lang: 'en_US' }) > rankEnglishVoice(karen));
});

test('basic-only and novelty voices still resolve to an English voice', () => {
  const fred = { name: 'Fred', lang: 'en-US', localService: true, voiceURI: 'com.apple.speech.synthesis.voice.Fred' };
  const compact = {
    name: 'Samantha',
    lang: 'en-US',
    localService: true,
    voiceURI: 'com.apple.voice.compact.en-US.Samantha'
  };
  const tiny = {
    name: 'Samantha',
    lang: 'en-US',
    localService: true,
    voiceURI: 'com.apple.voice.super-compact.en-US.Samantha'
  };
  const espeak = {
    name: 'English (Great Britain)',
    lang: 'en-GB',
    localService: true,
    voiceURI: 'espeak-ng+en-gb'
  };
  assert.equal(pickEnglishVoice([fred, compact]).voiceURI, compact.voiceURI);
  assert.ok(rankEnglishVoice(compact) > rankEnglishVoice(tiny));
  assert.equal(pickEnglishVoice([fred]).name, 'Fred');
  assert.equal(pickEnglishVoice([espeak]).name, espeak.name);
  assert.ok(rankEnglishVoice(espeak) > 0);
  assert.ok(rankEnglishVoice(compact) > rankEnglishVoice(espeak));
});

test('toggle speaks once, second tap cancels, and a new card does not autoplay', () => {
  const spoken = [];
  let cancels = 0;
  globalThis.SpeechSynthesisUtterance = class {
    constructor(text) {
      this.text = text;
      this.lang = '';
      this.rate = 1;
    }
  };
  globalThis.window = {
    speechSynthesis: {
      speaking: false,
      pending: false,
      getVoices() {
        return [{ name: 'Samantha', lang: 'en-US', localService: true }];
      },
      speak(utterance) {
        spoken.push(utterance);
        this.speaking = true;
      },
      cancel() {
        cancels += 1;
        this.speaking = false;
        this.pending = false;
      },
      addEventListener() {}
    }
  };

  stopSpeak();
  const started = toggleSpeak('  The PEP was reset.  ');
  assert.equal(started.reason, 'started');
  assert.equal(spoken.length, 1);
  assert.equal(spoken[0].text, 'The PEP was reset.');
  assert.equal(spoken[0].lang, 'en-US');
  assert.equal(SPEAK_RATE, 0.86);
  assert.equal(spoken[0].rate, SPEAK_RATE);
  assert.equal(spoken[0].pitch, 1);
  assert.equal(spoken[0].volume, 1);

  const stopped = toggleSpeak('The PEP was reset.');
  assert.equal(stopped.reason, 'stopped');
  assert.equal(spoken.length, 1);
  assert.equal(cancels, 1);

  const again = toggleSpeak('Staff were deployed.');
  assert.equal(again.reason, 'started');
  const cancelsBeforeSameCard = cancels;
  preparePracticeSpeech('Staff were deployed.');
  assert.equal(cancels, cancelsBeforeSameCard);
  assert.equal(spoken.length, 2);

  preparePracticeSpeech('A different sentence.');
  assert.equal(cancels, cancelsBeforeSameCard + 1);
  assert.equal(spoken.length, 2);

  toggleSpeak('Keep going.');
  preparePracticeSpeech(null);
  assert.equal(spoken.length, 3);
});
