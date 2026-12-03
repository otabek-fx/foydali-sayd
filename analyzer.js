(function (global) {
  'use strict';

  const UZ_MONTHS =
    'yanvar|fevral|mart|aprel|may|iyun|iyul|avgust|sentabr|sentyabr|oktabr|oktyabr|noyabr|dekabr';

  const DEADLINE_PATTERNS = [
    new RegExp(`\\b\\d{1,2}[-.\\s]+(?:${UZ_MONTHS})(?:gacha|ga)?\\b`, 'i'),
    /\b\d{1,2}\.\d{1,2}(?:\.\d{2,4})?(?:gacha|ga)?\b/i,
    /\b(?:keyingi|kelasi)\s+(?:dars|hafta|dushanba|seshanba|chorshanba|payshanba|juma|shanba)(?:gacha|ga)?\b/i,
    /\b(?:dushanba|seshanba|chorshanba|payshanba|juma|shanba)\s*kun(?:i|igacha|iga)\b/i,
    /\b(?:ertaga|indinga|shu\s+hafta\s+oxirigacha|oy\s+oxirigacha|\d+\s+kun\s+ichida)\b/i,
  ];

  const HOMEWORK_REGEX =
    /\b(uyga\s+vazifa|uy\s+ishi|vazifa\s+qilib|keyingi\s+darsga|kelasi\s+darsga|tayyorlab\s+kel|yozib\s+kel|o['‘’`]?qib\s+kel|bajarib\s+kel|yechib\s+kel|ishlab\s+kel|yodlab\s+kel|mashq(?:ni|lar)?|masala(?:ni|lar)?|misol(?:ni|lar)?)\b/i;

  const INDEPENDENT_REGEX =
    /\b(mustaqil\s+ish|mustaqil\s+ta['‘’`]?lim|referat|taqdimot|slayd|prezentatsiya|kurs\s+ishi|loyiha|esse|maqola|himoya\s+qil|mustaqil\s+ravishda)\b/i;

  const IMPORTANT_REGEX =
    /\b(muhim|eslab\s+qol|yozib\s+ol|belgilab\s+ol|e['‘’`]?tibor\s+ber|diqqat\s+qil|imtihon|oraliq\s+nazorat|yakuniy\s+nazorat|nazorat\s+ishi|test(?:da|ga)?\s+tush|asosiy\s+qoida|ta['‘’`]?rif|formula|xulosa\s+qilib\s+aytganda|albatta\s+bilish)\b/i;

  function detectDeadline(sentence) {
    for (const pattern of DEADLINE_PATTERNS) {
      const match = sentence.match(pattern);
      if (match) {
        return match[0].trim();
      }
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
    if (/(ta['‘’`]?rif|formula|qoida)/.test(s)) return "Ta'rif / Qoida";
    return 'Muhim eslatma';
  }

  function splitSentences(text) {
    const cleaned = text.replace(/\r\n/g, '\n').trim();
    if (!cleaned) return [];
    const lines = cleaned.split(/\n+/).map((l) => l.trim()).filter(Boolean);
    const sentences = [];
    for (const line of lines) {
      const parts = line
        .split(/(?<=[.!?])\s+(?=[A-ZА-ЯЁЎҚҒҲO‘G‘0-9"«(])/u)
        .map((p) => p.trim())
        .filter(Boolean);
      if (parts.length > 0) {
        sentences.push(...parts);
      } else {
        sentences.push(line);
      }
    }
    return sentences;
  }

  function normalizeListItem(item) {
    return item.replace(/^[-•*\d.)\s]+/, '').trim();
  }

  function analyzeLocally(transcriptText) {
    const raw = (transcriptText || '').trim();
    if (!raw) {
      throw new Error("Tahlil qilish uchun matn yoki audio bo‘lishi kerak.");
    }

    const sentences = splitSentences(raw);
    const homework = [];
    const independentWork = [];
    const importantPoints = [];
    const seenTexts = new Set();

    for (const sentence of sentences) {
      const clean = normalizeListItem(sentence);
      if (clean.length < 6) continue;

      const isIndep = INDEPENDENT_REGEX.test(clean);
      const isHw = HOMEWORK_REGEX.test(clean);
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

      if (isImp) {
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

    // Build concise summary from opening + key sentences
    const summaryCandidates = [];
    if (sentences.length > 0) summaryCandidates.push(sentences[0]);
    if (sentences.length > 2) summaryCandidates.push(sentences[Math.floor(sentences.length / 2)]);
    if (importantPoints.length > 0 && !summaryCandidates.includes(importantPoints[0].text)) {
      summaryCandidates.push(importantPoints[0].text);
    }
    const summary =
      summaryCandidates.join(' ') ||
      "Ma'ruza matni muvaffaqiyatli yozib olindi va asosiy vazifalar ajratildi.";

    // Group remaining informational sentences into structured topic blocks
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

  async function uploadAudioToGeminiFiles(apiKey, audioBlob) {
    const mimeType = audioBlob.type || 'audio/webm';
    const startRes = await fetch(
      `https://generativelanguage.googleapis.com/upload/v1beta/files?key=${encodeURIComponent(apiKey)}`,
      {
        method: 'POST',
        headers: {
          'X-Goog-Upload-Protocol': 'resumable',
          'X-Goog-Upload-Command': 'start',
          'X-Goog-Upload-Header-Content-Length': String(audioBlob.size),
          'X-Goog-Upload-Header-Content-Type': mimeType,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          file: { display_name: `maruza_${Date.now()}` },
        }),
      }
    );

    if (!startRes.ok) {
      throw new Error(`Gemini fayl yuklash xatosi (${startRes.status})`);
    }

    const uploadUrl = startRes.headers.get('X-Goog-Upload-URL');
    if (!uploadUrl) {
      throw new Error('Gemini upload URL olinmadi');
    }

    const uploadRes = await fetch(uploadUrl, {
      method: 'POST',
      headers: {
        'X-Goog-Upload-Offset': '0',
        'X-Goog-Upload-Command': 'upload, finalize',
      },
      body: audioBlob,
    });

    if (!uploadRes.ok) {
      throw new Error(`Audio yuklashda xatolik (${uploadRes.status})`);
    }

    const data = await uploadRes.json();
    if (!data.file || !data.file.uri) {
      throw new Error('Yuklangan fayl URI topilmadi');
    }
    return { uri: data.file.uri, mimeType };
  }

  function buildGeminiPrompt(subject, teacher, lessonType, draftText) {
    return `Siz o'zbek tilidagi universitet va maktab ma'ruzalarini tahlil qiluvchi aqlli talaba yordamchisisiz.
Fan: ${subject || "Noma'lum fan"}
Ustoz: ${teacher || "Ko'rsatilmagan"}
Dars turi: ${lessonType || "Ma'ruza"}
${draftText ? `\nMatn:\n"""${draftText}"""\n` : ''}

Vazifa:
1. Audio yoki matndagi nutqni imkon qadar to'liq, aniq va ravon O'ZBEK TILIDA (ilmiy atamalarni saqlagan holda) matnga o'giring ("transcript"). Muhim: audioda musiqa, shovqin yoki tushunarsiz pauza bo'lsa, random raqamlar yoki so'zlar to'qib chiqarmang — faqat haqiqiy eshitilgan gaplarni yozing.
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
    const safeArr = (v) => (Array.isArray(v) ? v : []);
    return {
      mode: 'gemini',
      transcript: String(parsed.transcript || fallbackText || '').trim(),
      summary: String(parsed.summary || '').trim(),
      homework: safeArr(parsed.homework)
        .filter((item) => item && item.text)
        .map((item) => ({
          text: String(item.text).trim(),
          deadline: String(item.deadline || '').trim(),
          sourceQuote: String(item.sourceQuote || item.text).trim(),
          done: false,
        })),
      independentWork: safeArr(parsed.independentWork)
        .filter((item) => item && item.text)
        .map((item) => ({
          text: String(item.text).trim(),
          type: String(item.type || 'Mustaqil ish').trim(),
          deadline: String(item.deadline || '').trim(),
          sourceQuote: String(item.sourceQuote || item.text).trim(),
          done: false,
        })),
      importantPoints: safeArr(parsed.importantPoints)
        .filter((item) => item && item.text)
        .map((item) => ({
          category: String(item.category || 'Muhim eslatma').trim(),
          text: String(item.text).trim(),
          sourceQuote: String(item.sourceQuote || item.text).trim(),
        })),
      topics: safeArr(parsed.topics)
        .filter((t) => t && t.title)
        .map((t) => ({
          title: String(t.title).trim(),
          bullets: safeArr(t.bullets).map((b) => String(b).trim()).filter(Boolean),
        })),
    };
  }

  async function transcribeAudioChunkWithGemini({ apiKey, model, wavBlob, contextTail }) {
    if (!apiKey || !wavBlob) return '';
    const base64 = await blobToBase64(wavBlob);
    const prompt = `Quyidagi qisqa audio parchasida eshitilgan nutqni (asosan o'zbek tilida, kerak bo'lsa rus/ingliz atamalarini saqlab) faqat toza matn sifatida yozib bering.
Qoidalar:
- Faqat aniq eshitilgan so'zlarni yozing, izoh yoki sarlavha qo'shmang.
- Agar audioda faqat sukunat, shovqin yoki so'zsiz musiqa bo'lsa, faqat bo'sh javob qaytaring (hech qanday raqam yoki so'z to'qib yozmang).
${contextTail ? `Oldingi gapning oxiri (davomiylik uchun kontekst): "${contextTail}"` : ''}`;

    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
      model || 'gemini-2.5-flash'
    )}:generateContent?key=${encodeURIComponent(apiKey)}`;

    const res = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [
          {
            role: 'user',
            parts: [
              { text: prompt },
              {
                inline_data: {
                  mime_type: wavBlob.type || 'audio/wav',
                  data: base64,
                },
              },
            ],
          },
        ],
        generationConfig: {
          temperature: 0.1,
        },
      }),
    });

    if (!res.ok) {
      let msg = `Gemini chunk xatosi (${res.status})`;
      try {
        const errJson = await res.json();
        if (errJson?.error?.message) msg = errJson.error.message;
      } catch {}
      throw new Error(msg);
    }

    const data = await res.json();
    const out = (data?.candidates?.[0]?.content?.parts?.[0]?.text || '').trim();
    return out;
  }

  async function analyzeWithGemini({ apiKey, model, audioBlob, text, subject, teacher, lessonType }) {
    if (!apiKey) {
      throw new Error('Gemini API kaliti kiritilmagan.');
    }

    const parts = [{ text: buildGeminiPrompt(subject, teacher, lessonType, audioBlob ? '' : text) }];

    if (audioBlob) {
      const mimeType = audioBlob.type || 'audio/webm';
      const INLINE_LIMIT_BYTES = 14 * 1024 * 1024;
      if (audioBlob.size <= INLINE_LIMIT_BYTES) {
        const base64 = await blobToBase64(audioBlob);
        parts.push({
          inline_data: {
            mime_type: mimeType,
            data: base64,
          },
        });
      } else {
        const uploaded = await uploadAudioToGeminiFiles(apiKey, audioBlob);
        parts.push({
          file_data: {
            mime_type: uploaded.mimeType,
            file_uri: uploaded.uri,
          },
        });
      }
    } else if (text && text.trim()) {
      parts.push({ text: `\nMa'ruza matni:\n"""${text.trim()}"""` });
    } else {
      throw new Error("Tahlil uchun audio yoki matn mavjud emas.");
    }

    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
      model || 'gemini-2.5-flash'
    )}:generateContent?key=${encodeURIComponent(apiKey)}`;

    const res = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{ role: 'user', parts }],
        generationConfig: {
          temperature: 0.2,
          responseMimeType: 'application/json',
        },
      }),
    });

    if (!res.ok) {
      let msg = `Gemini API xatosi (${res.status})`;
      try {
        const errJson = await res.json();
        if (errJson?.error?.message) msg = errJson.error.message;
      } catch {}
      throw new Error(msg);
    }

    const data = await res.json();
    const rawText = data?.candidates?.[0]?.content?.parts?.[0]?.text || '';
    if (!rawText) {
      throw new Error("Gemini bo‘sh javob qaytardi.");
    }

    const jsonText = rawText.replace(/^```json\s*/i, '').replace(/```$/i, '').trim();
    const parsed = JSON.parse(jsonText);
    return sanitizeAiResult(parsed, text);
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
    getDemoLectureInput,
  };
})(window);
