import assert from 'node:assert/strict';
import test from 'node:test';
import {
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

test('voice picker prefers on-device en-US over other English voices', () => {
  const picked = pickEnglishVoice([
    { name: 'Daniel', lang: 'en-GB', localService: true },
    { name: 'Google US English', lang: 'en-US', localService: false },
    { name: 'Samantha', lang: 'en-US', localService: true },
    { name: 'Ting-Ting', lang: 'zh-HK', localService: true }
  ]);
  assert.equal(picked.name, 'Samantha');
  assert.equal(rankEnglishVoice({ lang: 'zh-HK' }), -1);
  assert.equal(pickEnglishVoice([{ lang: 'zh-HK', name: 'Ting-Ting' }]), null);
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
  assert.equal(spoken[0].rate, 0.92);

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
