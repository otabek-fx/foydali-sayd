(function (global) {
  'use strict';

  // ---------------------------------------------------------------
  // Umumiy regex yordamchilari (o'zbek tilining qo'shimchalarini hisobga oladi)
  // ---------------------------------------------------------------
  const APOS = "['‘’`ʻʼ]?";
  const LETTER = "[\\p{L}'‘’`ʻʼ]";
  const START = '(?<![\\p{L}])';

  // So'z o'zagi + istalgan qo'shimcha (masalan: "yozib oling", "taqdimotni", "imtihonda")
  function stemRegex(alternatives) {
    return new RegExp(`${START}(?:${alternatives.join('|')})${LETTER}*`, 'iu');
  }

  const UZ_MONTHS =
    'yanvar|fevral|mart|aprel|may|iyun|iyul|avgust|sentabr|sentyabr|oktabr|oktyabr|noyabr|dekabr';
  const WEEKDAYS = 'dushanba|seshanba|chorshanba|payshanba|juma|shanba|yakshanba';

  const DEADLINE_PATTERNS = [
    new RegExp(`(?<!\\d)\\d{1,2}\\s*[-.\\s]\\s*(?:${UZ_MONTHS})${LETTER}*`, 'iu'),
    /(?<![\d.])\d{1,2}\.\d{1,2}\.\d{2,4}(?![\d])/u,
    /(?<![\d.])(?:0?[1-9]|[12]\d|3[01])\.(?:0?[1-9]|1[0-2])-?(?:gacha|ga)(?![\p{L}])/iu,
    new RegExp(`${START}(?:keyingi|kelasi)\\s+(?:dars|hafta|${WEEKDAYS})${LETTER}*`, 'iu'),
    new RegExp(`${START}(?:${WEEKDAYS})\\s*kun${LETTER}*`, 'iu'),
    new RegExp(
      `${START}(?:ertaga|indinga|shu\\s+hafta\\s+oxirigacha|hafta\\s+oxirigacha|oy\\s+oxirigacha|\\d+\\s+kun\\s+ichida)${LETTER}*`,
      'iu'
    ),
  ];

  // Vazifa berish fe'llari — "masala/loyiha" kabi umumiy so'zlar faqat shu bilan birga hisobga olinadi
  const TASK_VERB = stemRegex([
    'yech',
    'bajar',
    'ishlab',
    'ishlang',
    'yoz(?:ib|ing|gin)',
    'tayyorla',
    'topshir',
    'kel(?:ing|gin)',
    'chiz(?:ib|ing|gin)',
    'tuz(?:ib|ing|gin)',
    'hal\\s+qil',
    `o${APOS}qib`,
    'himoya',
  ]);
  const HW_CONTEXT = stemRegex(['kel(?:ing|gin)', 'uyda', 'uyga', 'daftarga', 'topshir', 'keyingi\\s+dars', 'kelasi\\s+dars']);

  const HOMEWORK_STRONG = stemRegex([
    'uyga\\s+vazifa',
    'uy\\s+ishi',
    'uyga\\s+topshiriq',
    'vazifa\\s+qilib',
    'vazifa\\s+sifatida',
    'keyingi\\s+darsga',
    'kelasi\\s+darsga',
    'keyingi\\s+darsgacha',
    'kelasi\\s+darsgacha',
    'tayyorlab\\s+kel',
    'yozib\\s+kel',
    `o${APOS}qib\\s+kel`,
    'bajarib\\s+kel',
    'yechib\\s+kel',
    'ishlab\\s+kel',
    'yodlab\\s+kel',
    'topshirib\\s+kel',
    'daftarga\\s+yech',
    'uyda\\s+bajar',
  ]);
  const HOMEWORK_WEAK = stemRegex(['mashq', 'masala', 'misol', 'topshiriq']);

  const INDEPENDENT_STRONG = stemRegex([
    'mustaqil\\s+ish',
    `mustaqil\\s+ta${APOS}lim`,
    'mustaqil\\s+ravishda',
    'referat',
    'taqdimot',
    'prezentatsiya',
    'kurs\\s+ishi',
    'himoya\\s+qil',
  ]);
  const INDEPENDENT_WEAK = stemRegex(['loyiha', 'esse', 'maqola', 'slayd']);

  const IMPORTANT_REGEX = stemRegex([
    'muhim',
    'eslab\\s+qol',
    'yozib\\s+ol',
    'belgilab\\s+ol',
    'esda\\s+tut',
    `e${APOS}tibor\\s+ber`,
    'diqqat\\s+qil',
    'diqqat\\s+bilan',
    'imtihon',
    'oraliq\\s+nazorat',
    'yakuniy\\s+nazorat',
    'nazorat\\s+ish',
    'test(?:da|ga)?\\s+tush',
    'savol\\s+tush',
    'asosiy\\s+qoida',
    `ta${APOS}rif`,
    'formula',
    'xulosa\\s+qilib\\s+aytganda',
    'albatta\\s+bil',
  ]);

  function detectDeadline(sentence) {
    for (const pattern of DEADLINE_PATTERNS) {
      const match = sentence.match(pattern);
      if (match) return match[0].trim();
    }
    return '';
  }

  function detectIndependentType(sentence) {
    const s = sentence.toLowerCase();
    if (s.includes('taqdimot') || s.includes('slayd') || s.includes('prezentatsiya')) return 'Taqdimot';
    if (s.includes('referat')) return 'Referat';
    if (s.includes('kurs ishi')) return 'Kurs ishi';
    if (s.includes('loyiha')) return 'Loyiha';
    if (s.includes('esse')) return 'Esse';
    return 'Mustaqil ish';
  }

  function detectImportantCategory(sentence) {
    const s = sentence.toLowerCase();
    if (/(imtihon|oraliq|yakuniy|nazorat|test)/.test(s)) return 'Imtihon uchun muhim';
    if (/(ta['‘’`ʻʼ]?rif|formula|qoida)/.test(s)) return "Ta'rif / Qoida";
    return 'Muhim eslatma';
  }

  // ---------------------------------------------------------------
  // Gaplarga bo'lish. Nutq tanigich ko'pincha tinish belgisiz matn beradi,
  // shuning uchun uzun matn kalit so'zlar va so'z soni bo'yicha bo'linadi.
  // ---------------------------------------------------------------
  const MAX_SENTENCE_CHARS = 260;
  const BREAK_MARKERS = new RegExp(
    `\\s+(?=(?:endi\\s|shuningdek|bundan\\s+tashqari|keyingi\\s+mavzu|uyga\\s+vazifa|mustaqil\\s+ish|e${APOS}tibor\\s+ber|diqqat\\s+qil|eslab\\s+qol|yozib\\s+ol|xulosa\\s+qilib))`,
    'giu'
  );

  function chunkByWords(text, maxWords = 28) {
    const words = text.split(/\s+/).filter(Boolean);
    const out = [];
    for (let i = 0; i < words.length; i += maxWords) {
      out.push(words.slice(i, i + maxWords).join(' '));
    }
    return out;
  }

  function splitLongSegment(segment) {
    if (segment.length <= MAX_SENTENCE_CHARS) return [segment];
    return segment
      .split(BREAK_MARKERS)
      .map((s) => s.trim())
      .filter(Boolean)
      .flatMap((s) => (s.length > MAX_SENTENCE_CHARS ? chunkByWords(s) : [s]));
  }

  function splitSentences(text) {
    const cleaned = text.replace(/\r\n/g, '\n').trim();
    if (!cleaned) return [];
    const lines = cleaned.split(/\n+/).map((l) => l.trim()).filter(Boolean);
    const sentences = [];
    for (const line of lines) {
      const parts = line
        .split(/(?<=[.!?…])\s+(?=[\p{Lu}0-9"«(])/u)
        .map((p) => p.trim())
        .filter(Boolean);
      const source = parts.length > 0 ? parts : [line];
      for (const part of source) sentences.push(...splitLongSegment(part));
    }
    return sentences;
  }

  // Faqat ro'yxat belgilarini olib tashlaydi ("- ", "• ", "1. ", "2) "); "42-bet" kabi raqamlar saqlanadi
  function normalizeListItem(item) {
    return item.replace(/^(?:[-•*]+\s*|\d{1,2}[.)]\s+)/, '').trim();
  }

  function analyzeLocally(transcriptText) {
    const raw = (transcriptText || '').trim();
    if (!raw) {
      throw new Error('Tahlil qilish uchun matn yoki audio bo‘lishi kerak.');
    }

    const sentences = splitSentences(raw);
    const homework = [];
    const independentWork = [];
    const importantPoints = [];
    const seenTexts = new Set();

    for (const sentence of sentences) {
      const clean = normalizeListItem(sentence);
      if (clean.length < 6) continue;

      const hasVerb = TASK_VERB.test(clean);
      const isIndep = INDEPENDENT_STRONG.test(clean) || (INDEPENDENT_WEAK.test(clean) && hasVerb);
      const isHw =
        HOMEWORK_STRONG.test(clean) || (HOMEWORK_WEAK.test(clean) && hasVerb && HW_CONTEXT.test(clean));
      const isImp = IMPORTANT_REGEX.test(clean);

      if (isIndep) {
        const key = 'ind:' + clean.toLowerCase();
        if (!seenTexts.has(key)) {
          seenTexts.add(key);
          independentWork.push({
            text: clean,
            type: detectIndependentType(clean),
            deadline: detectDeadline(clean),
            sourceQuote: clean,
            done: false,
          });
        }
      }

      if (isHw && !isIndep) {
        const key = 'hw:' + clean.toLowerCase();
        if (!seenTexts.has(key)) {
          seenTexts.add(key);
          homework.push({
            text: clean,
            deadline: detectDeadline(clean),
            sourceQuote: clean,
            done: false,
          });
        }
      }

      // Vazifa/mustaqil ish sifatida ajratilgan gap "muhim" ro'yxatida takrorlanmaydi
      if (isImp && !isIndep && !isHw) {
        const key = 'imp:' + clean.toLowerCase();
        if (!seenTexts.has(key)) {
          seenTexts.add(key);
          importantPoints.push({
            category: detectImportantCategory(clean),
            text: clean,
            sourceQuote: clean,
          });
        }
      }
    }

    const summaryCandidates = [];
    if (sentences.length > 0) summaryCandidates.push(sentences[0]);
    if (sentences.length > 2) summaryCandidates.push(sentences[Math.floor(sentences.length / 2)]);
    if (importantPoints.length > 0 && !summaryCandidates.includes(importantPoints[0].text)) {
      summaryCandidates.push(importantPoints[0].text);
    }
    const summary =
      summaryCandidates.join(' ') ||
      "Ma'ruza matni muvaffaqiyatli yozib olindi va asosiy vazifalar ajratildi.";

    const topics = [];
    const chunkSize = 4;
    for (let i = 0; i < sentences.length; i += chunkSize) {
      const slice = sentences.slice(i, i + chunkSize).filter((s) => s.length > 8);
      if (slice.length === 0) continue;
      topics.push({
        title: `${topics.length + 1}-qism: ${slice[0].slice(0, 56)}${slice[0].length > 56 ? '...' : ''}`,
        bullets: slice,
      });
    }

    return {
      mode: 'local',
      transcript: raw,
      summary,
      homework,
      independentWork,
      importantPoints,
      topics,
    };
  }

  // ---------------------------------------------------------------
  // Gemini: tarmoq yordamchilari
  // ---------------------------------------------------------------
  const API_BASE = 'https://generativelanguage.googleapis.com';
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  function blobToBase64(blob) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onloadend = () => {
        const result = String(reader.result || '');
        const idx = result.indexOf(',');
        resolve(idx >= 0 ? result.slice(idx + 1) : result);
      };
      reader.onerror = () => reject(reader.error || new Error('Audio o‘qilmadi'));
      reader.readAsDataURL(blob);
    });
  }

  // "audio/webm;codecs=opus" -> "audio/webm"; ba'zi nomlar Gemini tanigan nomga almashtiriladi
  function normalizeMime(blob) {
    let type = String((blob && blob.type) || '').split(';')[0].trim().toLowerCase();
    const aliases = {
      'audio/x-m4a': 'audio/mp4',
      'audio/m4a': 'audio/mp4',
      'audio/mp4a-latm': 'audio/mp4',
      'audio/mpeg': 'audio/mp3',
      'audio/x-mpeg-3': 'audio/mp3',
      'audio/x-wav': 'audio/wav',
      'audio/wave': 'audio/wav',
      'audio/vnd.wave': 'audio/wav',
      'audio/x-aac': 'audio/aac',
      'audio/x-flac': 'audio/flac',
      'video/webm': 'audio/webm',
      'video/mp4': 'audio/mp4',
    };
    if (aliases[type]) type = aliases[type];
    if (!type && blob && blob.name) {
      const ext = String(blob.name).split('.').pop().toLowerCase();
      const byExt = {
        mp3: 'audio/mp3',
        wav: 'audio/wav',
        m4a: 'audio/mp4',
        mp4: 'audio/mp4',
        aac: 'audio/aac',
        ogg: 'audio/ogg',
        oga: 'audio/ogg',
        opus: 'audio/ogg',
        flac: 'audio/flac',
        webm: 'audio/webm',
      };
      type = byExt[ext] || '';
    }
    return type || 'audio/webm';
  }

  async function fetchWithRetry(url, options, { timeoutMs = 120000, retries = 2 } = {}) {
    let lastErr = null;
    for (let attempt = 0; attempt <= retries; attempt++) {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), timeoutMs);
      try {
        const res = await fetch(url, { ...options, signal: ctrl.signal });
        clearTimeout(timer);
        if ((res.status === 429 || res.status >= 500) && attempt < retries) {
          await sleep(1500 * 2 ** attempt);
          continue;
        }
        return res;
      } catch (err) {
        clearTimeout(timer);
        lastErr =
          err && err.name === 'AbortError'
            ? new Error('So‘rov vaqti tugadi (internet sekin yoki fayl juda katta).')
            : err;
        if (attempt >= retries) throw lastErr;
        await sleep(1500 * 2 ** attempt);
      }
    }
    throw lastErr || new Error('Tarmoq xatosi');
  }

  async function readApiError(res, prefix) {
    let msg = `${prefix} (${res.status})`;
    try {
      const errJson = await res.json();
      if (errJson && errJson.error && errJson.error.message) msg = errJson.error.message;
    } catch {}
    if (res.status === 429) msg = 'Gemini limiti tugadi (juda ko‘p so‘rov). Bir ozdan keyin urinib ko‘ring.';
    if (res.status === 400 && /api key/i.test(msg)) msg = 'Gemini API kaliti noto‘g‘ri. Sozlamalarni tekshiring.';
    if (res.status === 403) msg = `Gemini ruxsat bermadi (403). API kalitini tekshiring. ${msg}`;
    return msg;
  }

  // Model yaroqsiz bo'lib qolsa (Google eski modelni o'chirgan bo'lishi mumkin), avtomatik "latest" nomiga o'tadi
  const FALLBACK_MODEL = 'gemini-flash-latest';
  const unavailableModels = new Set();

  function isModelUnavailable(status, msg) {
    return status === 404 || /no longer available|not found|not supported for|deprecated|is not available/i.test(msg);
  }

  let preferredFallback = null; // avtomatik topilgan ishlaydigan model

  // Mavjud modellar ichidan eng mosini (yangi, "lite" va maxsus bo'lmagan Flash) tanlaydi
  function pickBestModel(models) {
    const list = Array.isArray(models) ? models : [];
    return (
      list.find((m) => m === 'gemini-flash-latest') ||
      list
        .filter((m) => /flash/i.test(m) && !/(lite|image|tts|live|exp|thinking|embedding|preview)/i.test(m))
        .sort()
        .reverse()[0] ||
      list[0] ||
      ''
    );
  }

  async function generateContent({ apiKey, model, buildBody, timeoutMs, retries, prefix }) {
    const wanted = model || 'gemini-2.5-flash';
    const candidates = [];
    if (!unavailableModels.has(wanted)) candidates.push(wanted);
    if (preferredFallback && !candidates.includes(preferredFallback)) candidates.push(preferredFallback);
    if (!candidates.includes(FALLBACK_MODEL) && !unavailableModels.has(FALLBACK_MODEL)) candidates.push(FALLBACK_MODEL);
    if (!candidates.length) candidates.push(FALLBACK_MODEL);

    let discoveryTried = false;
    let lastMsg = '';
    for (let i = 0; i < candidates.length; i++) {
      const m = candidates[i];
      const endpoint = `${API_BASE}/v1beta/models/${encodeURIComponent(m)}:generateContent?key=${encodeURIComponent(apiKey)}`;
      const res = await fetchWithRetry(
        endpoint,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(buildBody(m)),
        },
        { timeoutMs, retries }
      );
      if (res.ok) {
        if (m !== wanted) preferredFallback = m;
        return res.json();
      }
      const msg = await readApiError(res, prefix);
      lastMsg = msg;
      if (isModelUnavailable(res.status, msg)) {
        unavailableModels.add(m);
        // Oxirgi nomzod ham o'tmasa, Google'dan haqiqiy modellar ro'yxatini olib, eng mosini sinaymiz
        if (i === candidates.length - 1 && !discoveryTried) {
          discoveryTried = true;
          try {
            const found = pickBestModel((await listModels(apiKey)).filter((x) => !unavailableModels.has(x)));
            if (found) candidates.push(found);
          } catch {}
        }
        if (i < candidates.length - 1) continue;
      }
      throw new Error(msg);
    }
    throw new Error(lastMsg || prefix);
  }

  function buildGenerationConfig(model, { json = false, temperature = 0.2, maxOutput = 65536 } = {}) {
    const m = String(model || '');
    const cfg = { temperature };
    if (json) cfg.responseMimeType = 'application/json';
    // gemini-2.0 modellarida chiqish limiti 8192
    cfg.maxOutputTokens = /(^|[^\d])2\.0/.test(m) ? Math.min(maxOutput, 8192) : maxOutput;
    // 2.5-flash'da "o'ylash" tokenlari chiqish limitini yemasligi uchun o'chiriladi
    if (/2\.5-flash/.test(m)) cfg.thinkingConfig = { thinkingBudget: 0 };
    return cfg;
  }

  function extractText(data) {
    const cand = data && data.candidates && data.candidates[0];
    if (!cand) {
      const reason = data && data.promptFeedback && data.promptFeedback.blockReason;
      throw new Error(reason ? `Gemini so‘rovni blokladi (${reason}).` : 'Gemini bo‘sh javob qaytardi.');
    }
    const parts = (cand.content && cand.content.parts) || [];
    const text = parts
      .filter((p) => typeof p.text === 'string' && !p.thought)
      .map((p) => p.text)
      .join('')
      .trim();
    return { text, finishReason: cand.finishReason || '' };
  }

  function parseJsonLoose(raw, finishReason) {
    const s = String(raw || '')
      .trim()
      .replace(/^```(?:json)?\s*/i, '')
      .replace(/```\s*$/i, '')
      .trim();
    try {
      return JSON.parse(s);
    } catch {}
    const a = s.indexOf('{');
    const b = s.lastIndexOf('}');
    if (a >= 0 && b > a) {
      try {
        return JSON.parse(s.slice(a, b + 1));
      } catch {}
    }
    throw new Error(
      finishReason === 'MAX_TOKENS'
        ? 'Ma’ruza juda uzun: AI javobi kesilib qoldi. Audioni qismlarga bo‘lib yuklang.'
        : 'AI javobini o‘qib bo‘lmadi. Qayta urinib ko‘ring.'
    );
  }

  async function waitForFileActive(apiKey, file) {
    if (!file || !file.name) return;
    let fileState = file.state;
    const started = Date.now();
    while (fileState && fileState !== 'ACTIVE') {
      if (fileState === 'FAILED') throw new Error('Gemini audio faylni qayta ishlay olmadi.');
      if (Date.now() - started > 180000) throw new Error('Gemini faylni tayyorlashi juda uzoq cho‘zildi.');
      await sleep(2000);
      const res = await fetchWithRetry(
        `${API_BASE}/v1beta/${file.name}?key=${encodeURIComponent(apiKey)}`,
        { method: 'GET' },
        { timeoutMs: 30000 }
      );
      if (!res.ok) throw new Error(await readApiError(res, 'Fayl holatini olishda xato'));
      const info = await res.json();
      fileState = info.state;
    }
  }

  async function uploadAudioToGeminiFiles(apiKey, audioBlob) {
    const mimeType = normalizeMime(audioBlob);
    const startRes = await fetchWithRetry(
      `${API_BASE}/upload/v1beta/files?key=${encodeURIComponent(apiKey)}`,
      {
        method: 'POST',
        headers: {
          'X-Goog-Upload-Protocol': 'resumable',
          'X-Goog-Upload-Command': 'start',
          'X-Goog-Upload-Header-Content-Length': String(audioBlob.size),
          'X-Goog-Upload-Header-Content-Type': mimeType,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ file: { display_name: `maruza_${Date.now()}` } }),
      },
      { timeoutMs: 60000 }
    );

    if (!startRes.ok) throw new Error(await readApiError(startRes, 'Gemini fayl yuklash xatosi'));

    const uploadUrl = startRes.headers.get('X-Goog-Upload-URL');
    if (!uploadUrl) throw new Error('Gemini upload URL olinmadi');

    const uploadRes = await fetchWithRetry(
      uploadUrl,
      {
        method: 'POST',
        headers: {
          'X-Goog-Upload-Offset': '0',
          'X-Goog-Upload-Command': 'upload, finalize',
        },
        body: audioBlob,
      },
      { timeoutMs: 15 * 60 * 1000, retries: 1 }
    );

    if (!uploadRes.ok) throw new Error(await readApiError(uploadRes, 'Audio yuklashda xatolik'));

    const data = await uploadRes.json();
    if (!data.file || !data.file.uri) throw new Error('Yuklangan fayl URI topilmadi');
    await waitForFileActive(apiKey, data.file);
    return { uri: data.file.uri, mimeType };
  }

  // ---------------------------------------------------------------
  // Promptlar
  // ---------------------------------------------------------------
  const QUIET_AUDIO_NOTE =
    "Audio past ovozda yoki uzoqdan yozilgan bo'lishi mumkin: past, shivirlab aytilgan yoki uzoqdan eshitiladigan nutqni ham diqqat bilan tinglab, tushungan qismini yozing.";

  function buildGeminiPrompt(subject, teacher, lessonType, draftText) {
    return `Siz o'zbek tilidagi universitet va maktab ma'ruzalarini tahlil qiluvchi aqlli talaba yordamchisisiz.
Fan: ${subject || "Noma'lum fan"}
Ustoz: ${teacher || "Ko'rsatilmagan"}
Dars turi: ${lessonType || "Ma'ruza"}
${draftText ? `\nMatn:\n"""${draftText}"""\n` : ''}

Vazifa:
1. Audio yoki matndagi nutqni imkon qadar to'liq, aniq va ravon O'ZBEK TILIDA (ilmiy atamalarni saqlagan holda) matnga o'giring ("transcript"). Muhim: audioda musiqa, shovqin yoki tushunarsiz pauza bo'lsa, random raqamlar yoki so'zlar to'qib chiqarmang — faqat haqiqiy eshitilgan gaplarni yozing. ${QUIET_AUDIO_NOTE}
2. Ma'ruzaning qisqa va tushunarli xulosasini yozing ("summary", 2-4 gap).
3. Ustoz aytgan barcha UYGA VAZIFA ("homework") topshiriqlarini ajrating. Har biri uchun vazifa matni ("text"), muddati agar aytilgan bo'lsa ("deadline", bo'lmasa ""), va matndan aynan olingan qisqa iqtibos ("sourceQuote") bering.
4. Ustoz aytgan barcha MUSTAQIL ISH ("independentWork" — referat, taqdimot, slayd, loyiha, kurs ishi va h.k.) topshiriqlarini ajrating ("text", "type", "deadline", "sourceQuote").
5. Ustoz alohida ta'kidlagan MUHIM JOYLAR ("importantPoints" — imtihonda tushadigan savollar, ta'riflar, qoidalar, eslatmalar) ni ajrating ("category", "text", "sourceQuote").
6. Ma'ruzani o'qishga qulay bo'lishi uchun mavzular bo'yicha konspektga bo'ling ("topics": [{ "title": "...", "bullets": ["..."] }]).

Faqat quyidagi JSON formatida javob bering (boshqa matn yozmang):
{
  "transcript": "To'liq matn...",
  "summary": "Qisqa xulosa...",
  "homework": [
    { "text": "...", "deadline": "...", "sourceQuote": "..." }
  ],
  "independentWork": [
    { "text": "...", "type": "Taqdimot|Referat|Loyiha|Mustaqil ish", "deadline": "...", "sourceQuote": "..." }
  ],
  "importantPoints": [
    { "category": "Imtihon uchun muhim|Ta'rif / Qoida|Muhim eslatma", "text": "...", "sourceQuote": "..." }
  ],
  "topics": [
    { "title": "Mavzu nomi", "bullets": ["Asosiy fikr 1", "Asosiy fikr 2"] }
  ]
}`;
  }

  function sanitizeAiResult(parsed, fallbackText) {
    const src = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
    const safeArr = (v) => (Array.isArray(v) ? v : []);
    return {
      mode: 'gemini',
      transcript: String(src.transcript || fallbackText || '').trim(),
      summary: String(src.summary || '').trim(),
      homework: safeArr(src.homework)
        .filter((item) => item && item.text)
        .map((item) => ({
          text: String(item.text).trim(),
          deadline: String(item.deadline || '').trim(),
          sourceQuote: String(item.sourceQuote || item.text).trim(),
          done: false,
        })),
      independentWork: safeArr(src.independentWork)
        .filter((item) => item && item.text)
        .map((item) => ({
          text: String(item.text).trim(),
          type: String(item.type || 'Mustaqil ish').trim(),
          deadline: String(item.deadline || '').trim(),
          sourceQuote: String(item.sourceQuote || item.text).trim(),
          done: false,
        })),
      importantPoints: safeArr(src.importantPoints)
        .filter((item) => item && item.text)
        .map((item) => ({
          category: String(item.category || 'Muhim eslatma').trim(),
          text: String(item.text).trim(),
          sourceQuote: String(item.sourceQuote || item.text).trim(),
        })),
      topics: safeArr(src.topics)
        .filter((t) => t && t.title)
        .map((t) => ({
          title: String(t.title).trim(),
          bullets: safeArr(t.bullets).map((b) => String(b).trim()).filter(Boolean),
        })),
    };
  }

  // ---------------------------------------------------------------
  // Jonli rejim: qisqa audio parchasini yozib olish
  // ---------------------------------------------------------------
  async function transcribeAudioChunkWithGemini({ apiKey, model, wavBlob, contextTail }) {
    if (!apiKey || !wavBlob) return '';
    const base64 = await blobToBase64(wavBlob);
    const prompt = `Quyidagi qisqa audio parchasida eshitilgan nutqni (asosan o'zbek tilida, kerak bo'lsa rus/ingliz atamalarini saqlab) faqat toza matn sifatida yozib bering.
Qoidalar:
- Faqat eshitilgan so'zlarni yozing, izoh yoki sarlavha qo'shmang.
- ${QUIET_AUDIO_NOTE}
- Agar audioda faqat sukunat, shovqin yoki so'zsiz musiqa bo'lsa, faqat bo'sh javob qaytaring (hech qanday raqam, so'z yoki qavs ichida izoh to'qib yozmang).
${contextTail ? `Oldingi gapning oxiri (davomiylik uchun kontekst): "${contextTail}"` : ''}`;

    const data = await generateContent({
      apiKey,
      model,
      prefix: 'Gemini chunk xatosi',
      timeoutMs: 60000,
      retries: 1,
      buildBody: (m) => ({
        contents: [
          {
            role: 'user',
            parts: [{ text: prompt }, { inline_data: { mime_type: 'audio/wav', data: base64 } }],
          },
        ],
        generationConfig: buildGenerationConfig(m, { temperature: 0.1, maxOutput: 4096 }),
      }),
    });

    let out = '';
    try {
      out = extractText(data).text;
    } catch {
      return '';
    }
    // "(sukunat)", "[musiqa]" kabi izohlarni tashlab yuboramiz
    if (/^[\[(].*[\])]$/s.test(out.trim())) return '';
    return out.trim();
  }

  // ---------------------------------------------------------------
  // To'liq tahlil
  // ---------------------------------------------------------------
  async function buildAudioPart(apiKey, blob) {
    const INLINE_LIMIT_BYTES = 14 * 1024 * 1024;
    if (blob.size <= INLINE_LIMIT_BYTES) {
      const base64 = await blobToBase64(blob);
      return { inline_data: { mime_type: normalizeMime(blob), data: base64 } };
    }
    const uploaded = await uploadAudioToGeminiFiles(apiKey, blob);
    return { file_data: { mime_type: uploaded.mimeType, file_uri: uploaded.uri } };
  }

  function looksLikeAudioFormatError(msg) {
    return /(mime|format|unsupported|not supported|invalid argument|decode|process the (audio|file)|audio)/i.test(
      String(msg || '')
    );
  }

  // Gemini audio formatini rad etsa: audioni 16 kHz mono WAV'ga o'tkazadi (past ovoz ham kuchaytiriladi)
  async function convertAudioToWav(blob) {
    const AudioCtx = global.AudioContext || global.webkitAudioContext;
    if (!AudioCtx) throw new Error('Brauzer audioni o‘zgartira olmaydi. Faylni .mp3 yoki .wav qilib yuklang.');
    if (blob.size > 25 * 1024 * 1024) {
      throw new Error('Audio juda katta, uni avtomatik o‘zgartirib bo‘lmadi. Faylni .mp3 yoki .wav qilib yuklang.');
    }
    const ctx = new AudioCtx();
    try {
      const decoded = await ctx.decodeAudioData(await blob.arrayBuffer());
      const channels = decoded.numberOfChannels;
      const length = decoded.length;
      const mono = new Float32Array(length);
      for (let c = 0; c < channels; c++) {
        const data = decoded.getChannelData(c);
        for (let i = 0; i < length; i++) mono[i] += data[i] / channels;
      }
      const ratio = decoded.sampleRate / 16000;
      const outLength = Math.max(1, Math.floor(length / ratio));
      const pcm = new Float32Array(outLength);
      let peak = 0;
      for (let i = 0; i < outLength; i++) {
        const from = Math.floor(i * ratio);
        const to = Math.min(length, Math.max(from + 1, Math.floor((i + 1) * ratio)));
        let sum = 0;
        for (let j = from; j < to; j++) sum += mono[j];
        pcm[i] = sum / (to - from);
        const abs = Math.abs(pcm[i]);
        if (abs > peak) peak = abs;
      }
      const gain = peak > 0.004 && peak < 0.8 ? Math.min(8, 0.85 / peak) : 1;

      const buffer = new ArrayBuffer(44 + outLength * 2);
      const view = new DataView(buffer);
      const writeStr = (offset, str) => {
        for (let i = 0; i < str.length; i++) view.setUint8(offset + i, str.charCodeAt(i));
      };
      writeStr(0, 'RIFF');
      view.setUint32(4, 36 + outLength * 2, true);
      writeStr(8, 'WAVE');
      writeStr(12, 'fmt ');
      view.setUint32(16, 16, true);
      view.setUint16(20, 1, true);
      view.setUint16(22, 1, true);
      view.setUint32(24, 16000, true);
      view.setUint32(28, 32000, true);
      view.setUint16(32, 2, true);
      view.setUint16(34, 16, true);
      writeStr(36, 'data');
      view.setUint32(40, outLength * 2, true);
      let offset = 44;
      for (let i = 0; i < outLength; i++) {
        const v = Math.max(-1, Math.min(1, pcm[i] * gain));
        view.setInt16(offset, v < 0 ? v * 0x8000 : v * 0x7fff, true);
        offset += 2;
      }
      return new Blob([buffer], { type: 'audio/wav' });
    } finally {
      try {
        ctx.close();
      } catch {}
    }
  }

  async function analyzeWithGemini({ apiKey, model, audioBlob, text, subject, teacher, lessonType }) {
    if (!apiKey) throw new Error('Gemini API kaliti kiritilmagan.');

    const parts = [{ text: buildGeminiPrompt(subject, teacher, lessonType, audioBlob ? '' : text) }];

    if (audioBlob) {
      parts.push(await buildAudioPart(apiKey, audioBlob));
    } else if (text && text.trim()) {
      parts.push({ text: `\nMa'ruza matni:\n"""${text.trim()}"""` });
    } else {
      throw new Error('Tahlil uchun audio yoki matn mavjud emas.');
    }

    const request = () =>
      generateContent({
        apiKey,
        model,
        prefix: 'Gemini API xatosi',
        timeoutMs: 10 * 60 * 1000,
        retries: 1,
        buildBody: (m) => ({
          contents: [{ role: 'user', parts }],
          generationConfig: buildGenerationConfig(m, { json: true, temperature: 0.2 }),
        }),
      });

    let data;
    try {
      data = await request();
    } catch (err) {
      const canRetryAsWav =
        audioBlob && normalizeMime(audioBlob) !== 'audio/wav' && looksLikeAudioFormatError(err && err.message);
      if (!canRetryAsWav) throw err;
      let wav;
      try {
        wav = await convertAudioToWav(audioBlob);
      } catch (convErr) {
        throw new Error(`${err.message} (${convErr.message})`);
      }
      parts[1] = await buildAudioPart(apiKey, wav);
      data = await request();
    }
    const { text: rawText, finishReason } = extractText(data);
    if (!rawText) throw new Error('Gemini bo‘sh javob qaytardi.');

    const parsed = parseJsonLoose(rawText, finishReason);
    return sanitizeAiResult(parsed, text);
  }

  // Kalit to'g'riligini tekshiradi va hozir mavjud modellarni qaytaradi
  async function listModels(apiKey) {
    if (!apiKey) throw new Error('Avval API kalitini kiriting.');
    const res = await fetchWithRetry(
      `${API_BASE}/v1beta/models?pageSize=200&key=${encodeURIComponent(apiKey)}`,
      { method: 'GET' },
      { timeoutMs: 20000, retries: 1 }
    );
    if (!res.ok) throw new Error(await readApiError(res, 'Kalitni tekshirib bo‘lmadi'));
    const data = await res.json();
    return (data.models || [])
      .filter((m) => (m.supportedGenerationMethods || []).includes('generateContent'))
      .map((m) => String(m.name || '').replace(/^models\//, ''))
      .filter((name) => /^gemini/i.test(name));
  }

  function getDemoLectureInput() {
    return {
      subject: "Sun'iy intellekt asoslari",
      teacher: 'Prof. A. Karimov',
      lessonType: "Ma'ruza",
      durationSeconds: 2740,
      text: [
        "Assalomu alaykum, hurmatli talabalar. Bugungi ma'ruzamiz mavzusi — Sun'iy neyron tarmoqlar va chuqur o'qitish (Deep Learning) asoslari.",
        "Avvalo asosiy ta'rifni yozib oling: Sun'iy neyron tarmoq — bu inson miyasidagi neyronlarning ishlash tamoyiliga taqlid qilib yaratilgan matematik modeldir.",
        "Har bir neyron kirish signallarini qabul qiladi, ularni og'irlik koeffitsiyentlariga ko'paytiradi va aktivatsiya funksiyasi orqali chiqish qiymatini hosil qiladi.",
        "E'tibor bering, bu juda muhim: ReLU va Sigmoid aktivatsiya funksiyalarining farqini albatta bilishingiz kerak, chunki bu savol oraliq nazorat va yakuniy imtihonda tushadi.",
        "Tarmoqni o'qitishda Backpropagation, ya'ni xatoni teskari tarqatish algoritmidan foydalaniladi.",
        "Endi uyga vazifa haqida aytib o'taman: Darslikning 42-betidagi 3 ta perceptron masalasini daftarga yechib keling.",
        "Shuningdek, uyga vazifa sifatida keyingi darsgacha Python dasturlash tilida oddiy mantiqiy AND va OR funksiyalarini bajaruvchi neyron kodini yozib keling.",
        "Bundan tashqari, mustaqil ish topshirig'ini ham belgilab oling: har bir talaba 15-dekabrgacha 'Zamonaviy neyron tarmoq arxitekturalari (CNN, RNN yoki Transformer)' mavzusida 10 betlik taqdimot tayyorlab, himoya qilishi kerak.",
        "Xulosa qilib aytganda, ma'lumotlarni to'g'ri normallashtirish model aniqligini keskin oshiradi — buni amaliyot darsida ham eslab qoling.",
      ].join('\n\n'),
    };
  }

  global.MaruzaAnalyzer = {
    analyzeLocally,
    analyzeWithGemini,
    transcribeAudioChunkWithGemini,
    listModels,
    pickBestModel,
    getDemoLectureInput,
  };
})(window);