// gemini-ai.js
// 直接從瀏覽器呼叫 Google Gemini REST API（Key 只存於 chinghei02@gmail.com 專屬鎖死 Firestore 及本機，絕不入 GitHub 源碼）

export const DEFAULT_GEMINI_MODEL = 'gemini-3.5-flash-lite';

// 舊設定（gemini-2.5-*、gemini-2.0-*、gemini-1.5-*）對新用戶已停用，自動轉用預設模型
export function normalizeModel(model) {
  const m = String(model || '').trim();
  if (!m || /^gemini-(1\.5|2\.0|2\.5)/.test(m)) return DEFAULT_GEMINI_MODEL;
  return m;
}

async function callGeminiJson({ apiKey, model = DEFAULT_GEMINI_MODEL, systemInstruction, userPrompt }) {
  const key = String(apiKey || '').trim();
  if (!key) {
    throw new Error('請先去「📋 戰報/雲」貼入你嘅 Gemini API Key');
  }
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(key)}`;

  const body = {
    systemInstruction: {
      parts: [{ text: systemInstruction }]
    },
    contents: [
      {
        role: 'user',
        parts: [{ text: userPrompt }]
      }
    ],
    generationConfig: {
      responseMimeType: 'application/json'
    }
  };
  // Gemini 3.x 會忽略／可能拒絕自訂取樣參數，只喺舊模型才傳 temperature
  if (!/^gemini-3/.test(model)) {
    body.generationConfig.temperature = 0.2;
  }

  const resp = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  });

  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) {
    const msg = (data && data.error && data.error.message) || `HTTP ${resp.status}`;
    const hint = /no longer available|not found|404/i.test(msg)
      ? '（呢個模型已停用或唔存在，請喺「📋 戰報/雲」改用其他模型名稱）'
      : '';
    throw new Error(`Gemini API 錯誤：${msg}${hint}`);
  }

  const text =
    data &&
    data.candidates &&
    data.candidates[0] &&
    data.candidates[0].content &&
    data.candidates[0].content.parts &&
    data.candidates[0].content.parts[0] &&
    data.candidates[0].content.parts[0].text;

  if (!text) throw new Error('Gemini 未有回傳內容');
  return JSON.parse(text);
}

export async function testGeminiConnection(apiKey, model = DEFAULT_GEMINI_MODEL) {
  const res = await callGeminiJson({
    apiKey,
    model,
    systemInstruction: 'Return JSON {"ok": true, "greeting": "short Cantonese confirmation"}.',
    userPrompt: 'Ping test for SSCO learning app.'
  });
  return res;
}

export async function aiSplitAndPolishParagraph({ apiKey, model = DEFAULT_GEMINI_MODEL, rawText }) {
  const systemInstruction = `You are an expert MTR Senior Station Control Officer (SSCO) English writing coach.
Strict rules:
1. NEVER invent or add any MTR procedures, numbers, roles, or facts not present in the user's input.
2. Fix only English spelling, grammar, parallel structure, prepositions, passive voice (e.g. "Police were summoned"), and official railway capitalization (e.g. Station Controller, Traffic Controller, Police, Fire Services Department). If the user typed minor Cantonese words inside an English draft, translate only those words into natural formal MTR operational English.
3. Split the polished English paragraph into bite-sized, natural memorization chunks of roughly 7 to 16 words each (at sentence boundaries or natural clause commas). Joining all chunks' "en" with spaces MUST reconstruct the complete polished paragraph.
4. For each chunk, write a concise, accurate Hong Kong Cantonese meaning cue ("zh") so the user can blind-type the English chunk from the Cantonese cue.
5. List any grammar/spelling fixes made in concise Cantonese strings inside "appliedFixes" (e.g. "form → from", "inspection → inspecting (平行 -ing)"). If no fixes were needed, return [].

Return strictly JSON matching:
{
  "polishedFull": "string",
  "suggestedTitle": "short Cantonese title (<= 16 chars)",
  "appliedFixes": ["string"],
  "chunks": [
    { "zh": "香港廣東話意思提示", "en": "English chunk text" }
  ]
}`;

  return callGeminiJson({
    apiKey,
    model,
    systemInstruction,
    userPrompt: `Please proofread (without adding unstated facts) and split this paragraph for memorization:\n\n${rawText}`
  });
}

export async function aiEvaluateSentenceAttempt({ apiKey, model = DEFAULT_GEMINI_MODEL, targetEn, targetZh, studentTyped }) {
  const systemInstruction = `You are an MTR SSCO promotion exam English assessor.
Compare the student's typed English answer against the official reference sentence/paragraph ONLY.
Grading rules:
1. First evaluate whether all key operational actions, roles, sequence, and trigger conditions in the reference are accurately expressed (paraphrasing with equivalent formal operational English IS allowed and should NOT fail!).
2. Score out of 10 (integer 0-10). If all key actions, roles, and conditions are present and accurate, score >= 7 (7-8 if minor grammar/spelling flaws, 9-10 if clean formal English) and set "passed": true. If a critical action, role, or condition from the reference is missing or reversed, score <= 6 and set "passed": false.
3. Give "verdictZh" in 1-2 concise Hong Kong Cantonese sentences (conclusion first).
4. List up to 4 specific English grammar/wording improvements in "grammarFixes" as strings formatted like "你寫：xxx → 建議：yyy（簡短原因）".

Return strictly JSON matching:
{
  "score": 8,
  "passed": true,
  "verdictZh": "香港廣東話簡評",
  "grammarFixes": ["string"]
}`;

  return callGeminiJson({
    apiKey,
    model,
    systemInstruction,
    userPrompt: `中文提示：${targetZh}\n官方參考英文：${targetEn}\n學員作答：${studentTyped}`
  });
}
