// sentences.js
// 背句打字館：分拆長段落為易記短句塊，支援四種難度即時切換（睇住打／挖空關鍵詞／首字母提示／全盲打）＋ 全段連打 ＋ 自訂貼段自動執錯字拆句

const FUNCTION_WORDS = new Set([
  'i', 'you', 'we', 'he', 'she', 'it', 'they', 'me', 'him', 'her', 'us', 'them',
  'my', 'your', 'his', 'its', 'our', 'their', 'myself', 'himself', 'herself',
  'a', 'an', 'the', 'this', 'that', 'these', 'those', 'such', 'any', 'some', 'all', 'both', 'each', 'either',
  'to', 'of', 'in', 'on', 'at', 'by', 'for', 'with', 'from', 'into', 'onto', 'upon', 'as', 'under', 'over', 'after', 'before', 'between', 'through', 'during', 'within', 'without', 'via',
  'and', 'or', 'but', 'so', 'if', 'when', 'while', 'until', 'whether', 'where', 'which', 'who', 'whom',
  'is', 'am', 'are', 'was', 'were', 'be', 'been', 'being',
  'would', 'will', 'shall', 'should', 'must', 'may', 'can', 'could', 'have', 'has', 'had', 'do', 'does', 'did',
  'not', 'no', 'there', 'also', 'then', 'than'
]);

// Hei 答題卷常見筆誤自動偵測與修正規則
const COMMON_TYPO_RULES = [
  { re: /\bseeking advice form\b/gi, fix: 'seeking advice from', label: 'form → from' },
  { re: /\breceived password form\b/gi, fix: 'received password from', label: 'form → from' },
  { re: /\blearn form\b/gi, fix: 'learnt from', label: 'learn form → learnt from' },
  { re: /\band inspection the scene\b/gi, fix: 'and inspecting the scene', label: 'inspection → inspecting (平行 -ing)' },
  { re: /\boperation in not affected\b/gi, fix: 'operation is not affected', label: 'in not → is not' },
  { re: /\bfire service department\b/gi, fix: 'Fire Services Department', label: 'Fire Services Department (官方專名)' },
  { re: /\bthe police\b/g, fix: 'the Police', label: 'Police (大寫)' },
  { re: /\bprocess to the scene\b/gi, fix: 'proceed to the scene', label: 'process → proceed' },
  { re: /\bswitching of (\d)/gi, fix: 'switching off $1', label: 'switching of → switching off' },
  { re: /\btemporary ceased\b/gi, fix: 'temporarily ceased', label: 'temporary → temporarily (-ly)' },
  { re: /\bevery 4 hour\b/gi, fix: 'every 4 hours', label: 'every 4 hour → every 4 hours' },
  { re: /\bmore than 4 hour\b/gi, fix: 'after 4 hours', label: 'more than 4 hour → after 4 hours' },
  { re: /\bpolice was summoned\b/gi, fix: 'Police were summoned', label: 'Police were summoned (複數)' },
  { re: /\bwill not summoned to ambulance\b/gi, fix: 'will not summon an ambulance', label: 'will not summon an ambulance' },
  { re: /\breuired\b/gi, fix: 'required', label: 'reuired → required' },
  { re: /\bstaton\b/gi, fix: 'station', label: 'staton → station' },
  { re: /\bwether\b/gi, fix: 'whether', label: 'wether → whether' },
  { re: /\btarin\b/gi, fix: 'train', label: 'tarin → train' },
  { re: /\babstraction\b/gi, fix: 'obstruction', label: 'abstraction → obstruction' },
  { re: /\bCompeted person\b/gi, fix: 'Competent Person', label: 'Competed → Competent Person' },
  { re: /\bfunctioning normal\b/gi, fix: 'operating normally', label: 'functioning normal → operating normally' }
];

export const DRILL_MODES = [
  { id: 'shadow', label: '👁️ 睇住打', desc: '顯示原句，打出肌肉記憶' },
  { id: 'cloze', label: '🧩 挖空詞', desc: '遮住核心動詞與專有名詞' },
  { id: 'initial', label: '🔤 首字母', desc: '每字只留首字母＋字長提示' },
  { id: 'blind', label: '🙈 全盲打', desc: '只睇中文意思，全句默打' }
];

const MODE_RANK = { shadow: 1, cloze: 2, initial: 3, blind: 4 };

export function autoProofreadMtrText(rawText) {
  let cleaned = String(rawText || '').replace(/\s+/g, ' ').trim();
  const applied = [];
  for (const rule of COMMON_TYPO_RULES) {
    if (rule.re.test(cleaned)) {
      cleaned = cleaned.replace(rule.re, rule.fix);
      applied.push(rule.label);
    }
  }
  if (cleaned && !/[.!?]$/.test(cleaned)) {
    cleaned += '.';
  }
  return { cleaned, applied };
}

export function splitParagraphIntoChunks(paragraph) {
  const normalized = String(paragraph || '')
    .replace(/\r\n/g, '\n')
    .trim();
  if (!normalized) return [];

  // If user already manually put multiple lines, respect lines first
  const manualLines = normalized.split('\n').map((l) => l.trim()).filter(Boolean);
  if (manualLines.length > 1) {
    return manualLines.map((en, i) => ({ zh: `第 ${i + 1} 句塊`, en }));
  }

  // Otherwise split by sentence boundaries first (. ! ? ;)
  const sentences = normalized
    .split(/(?<=[.!?;])\s+(?=[A-Z0-9"'(])/)
    .map((s) => s.trim())
    .filter(Boolean);

  const chunks = [];
  for (const sent of sentences) {
    const words = sent.split(/\s+/);
    if (words.length <= 16) {
      chunks.push(sent);
      continue;
    }
    // Split long sentences (>16 words) at natural comma + clause markers
    const parts = sent.split(/(?<=,)\s+(?=(?:and|or|but|while|until|upon|if|when|as|to|by|seeking|inspecting|implementing|communicating|summoning|disseminating|monitoring|checking|obtaining|informing|refusing|recording|confirming|whether)\b)/i);
    if (parts.length > 1) {
      // Merge tiny <5 word fragments with neighbour
      let buf = '';
      for (const p of parts) {
        const candidate = buf ? `${buf} ${p}` : p;
        if (candidate.split(/\s+/).length < 6) {
          buf = candidate;
        } else {
          chunks.push(candidate.trim());
          buf = '';
        }
      }
      if (buf) {
        if (chunks.length) chunks[chunks.length - 1] += ' ' + buf.trim();
        else chunks.push(buf.trim());
      }
    } else {
      chunks.push(sent);
    }
  }

  return chunks.map((en, i) => ({
    zh: `句塊 ${i + 1}（共 ${en.split(/\s+/).filter(Boolean).length} 字）`,
    en
  }));
}

function cleanWordCore(token) {
  return String(token || '')
    .replace(/[’‘]/g, "'")
    .replace(/^[^A-Za-z0-9%]+|[^A-Za-z0-9%]+$/g, '');
}

export function tokenizeSentence(text) {
  return String(text || '')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map((raw) => {
      const m = raw.match(/^([^A-Za-z0-9%]*)([A-Za-z0-9%'-]+(?:\/[A-Za-z0-9%'-]+)*)([^A-Za-z0-9%]*)$/);
      if (!m) {
        return { raw, lead: '', core: cleanWordCore(raw), trail: '' };
      }
      return { raw, lead: m[1], core: m[2], trail: m[3] };
    });
}

function maskWordInitial(core) {
  if (!core) return '';
  if (/^\d/.test(core)) return core; // keep numbers / clause codes like 2M3.3.2 / 25% / 4 visible or clear
  if (core.length <= 1) return core;
  const rest = core.slice(1).replace(/[A-Za-z]/g, '_');
  return core[0] + rest;
}

export function renderCueHtml(targetEn, mode, escapeHtml, peekActive = false) {
  const tokens = tokenizeSentence(targetEn);
  if (peekActive || mode === 'shadow') {
    return tokens.map((t) => {
      const isKey = t.core && !FUNCTION_WORDS.has(t.core.toLowerCase());
      return isKey
        ? `<span class="cue-key">${escapeHtml(t.raw)}</span>`
        : `<span class="cue-fn">${escapeHtml(t.raw)}</span>`;
    }).join(' ');
  }

  if (mode === 'cloze') {
    return tokens.map((t) => {
      const lower = t.core.toLowerCase();
      if (!t.core || FUNCTION_WORDS.has(lower)) {
        return `<span class="cue-fn">${escapeHtml(t.raw)}</span>`;
      }
      const masked = maskWordInitial(t.core);
      return `<span class="cue-mask">${escapeHtml(t.lead + masked + t.trail)}</span>`;
    }).join(' ');
  }

  if (mode === 'initial') {
    return tokens.map((t) => {
      if (!t.core) return escapeHtml(t.raw);
      const masked = maskWordInitial(t.core);
      return `<span class="cue-mask">${escapeHtml(t.lead + masked + t.trail)}</span>`;
    }).join(' ');
  }

  // blind
  return `<span class="cue-blind-note">🙈 英文已隱藏（共 <strong>${tokens.length}</strong> 個英文字）— 靠記憶打出嚟，卡住可撳「💡 提示下一字」或「👀 偷睇 2 秒」</span>`;
}

export function gradeTypedSentence(targetEn, userTyped) {
  const targetTokens = tokenizeSentence(targetEn);
  const userTokens = tokenizeSentence(userTyped);

  // Simple LCS / alignment so 1 missing word doesn't shift the whole rest of sentence red!
  const n = targetTokens.length;
  const m = userTokens.length;
  const dp = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0));

  const norm = (s) => cleanWordCore(s).toLowerCase();

  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      if (norm(targetTokens[i].core) === norm(userTokens[j].core)) {
        dp[i][j] = 1 + dp[i + 1][j + 1];
      } else {
        dp[i][j] = Math.max(dp[i + 1][j], dp[i][j + 1]);
      }
    }
  }

  const diff = [];
  let i = 0;
  let j = 0;
  let exactWordCount = 0;

  while (i < n && j < m) {
    const tNorm = norm(targetTokens[i].core);
    const uNorm = norm(userTokens[j].core);
    if (tNorm === uNorm) {
      const exactCase = cleanWordCore(targetTokens[i].core) === cleanWordCore(userTokens[j].core);
      exactWordCount += 1;
      diff.push({
        type: exactCase ? 'ok' : 'case',
        target: targetTokens[i].raw,
        typed: userTokens[j].raw
      });
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      diff.push({
        type: 'missing',
        target: targetTokens[i].raw
      });
      i++;
    } else {
      diff.push({
        type: 'extra',
        typed: userTokens[j].raw
      });
      j++;
    }
  }
  while (i < n) {
    diff.push({ type: 'missing', target: targetTokens[i].raw });
    i++;
  }
  while (j < m) {
    diff.push({ type: 'extra', typed: userTokens[j].raw });
    j++;
  }

  const hasExtra = diff.some((d) => d.type === 'extra');
  const accuracy = n ? Math.round((exactWordCount / n) * 100) : 0;
  const passed = exactWordCount === n && !hasExtra;

  return {
    passed,
    accuracy,
    matchedWords: exactWordCount,
    totalWords: n,
    diff
  };
}

export function getNextHintWord(targetEn, currentTyped) {
  const targetTokens = tokenizeSentence(targetEn);
  const userTokens = tokenizeSentence(currentTyped);
  const norm = (s) => cleanWordCore(s).toLowerCase();

  let matchIdx = 0;
  while (
    matchIdx < targetTokens.length &&
    matchIdx < userTokens.length &&
    norm(targetTokens[matchIdx].core) === norm(userTokens[matchIdx].core)
  ) {
    matchIdx++;
  }

  if (matchIdx >= targetTokens.length) return null;
  const goodPrefix = targetTokens.slice(0, matchIdx + 1).map((t) => t.raw).join(' ') + ' ';
  return {
    word: targetTokens[matchIdx].raw,
    updatedText: goodPrefix
  };
}

export function getPassageMasterySummary(passage, sentenceProg) {
  const rec = (sentenceProg.passages && sentenceProg.passages[passage.id]) || {};
  const masteredMap = rec.masteredChunks || {};
  const total = passage.chunks.length;
  let practicedCount = 0;
  let blindCount = 0;
  for (let i = 0; i < total; i++) {
    const best = masteredMap[i];
    if (best) practicedCount++;
    if (best === 'blind' || best === 'initial') blindCount++;
  }
  if (rec.fullBlindPassed || (total > 0 && blindCount === total)) {
    return { key: 'mastered', label: `已背熟 (${total}/${total})` };
  }
  if (practicedCount > 0) {
    return { key: 'in-progress', label: `練習中 ${practicedCount}/${total}` };
  }
  return { key: 'todo', label: '未練' };
}

export function recordChunkPass(sentenceProg, passageId, chunkIndex, mode, isFullParagraph = false, totalChunks = 1) {
  if (!sentenceProg.passages) sentenceProg.passages = {};
  const prev = sentenceProg.passages[passageId] || {
    masteredChunks: {},
    fullBlindPassed: false,
    attempts: 0,
    lastAt: ''
  };

  prev.attempts = (prev.attempts || 0) + 1;
  prev.lastAt = new Date().toISOString();

  if (isFullParagraph) {
    for (let i = 0; i < totalChunks; i++) {
      const oldBest = prev.masteredChunks[i];
      if (!oldBest || (MODE_RANK[mode] || 0) > (MODE_RANK[oldBest] || 0)) {
        prev.masteredChunks[i] = mode;
      }
    }
    if (mode === 'blind' || mode === 'initial') {
      prev.fullBlindPassed = true;
    }
  } else {
    const oldBest = prev.masteredChunks[chunkIndex];
    if (!oldBest || (MODE_RANK[mode] || 0) > (MODE_RANK[oldBest] || 0)) {
      prev.masteredChunks[chunkIndex] = mode;
    }
  }

  sentenceProg.passages[passageId] = prev;
  sentenceProg.totalChunksTyped = (sentenceProg.totalChunksTyped || 0) + 1;
  if (mode === 'blind') {
    sentenceProg.totalBlindExact = (sentenceProg.totalBlindExact || 0) + 1;
  }
}
