(function () {
  'use strict';

  const Store = window.MaruzaStorage;
  const Analyzer = window.MaruzaAnalyzer;

  const $ = (id) => document.getElementById(id);

  const state = {
    settings: Store.loadSettings(),
    lectures: Store.loadLectures(),
    activeLectureId: null,
    activeAudioUrl: null,
    uploadedAudioFile: null,

    // Recording state
    isRecording: false,
    isPaused: false,
    mediaRecorder: null,
    mediaStream: null,
    audioChunks: [],
    recordedBlob: null,
    timerInterval: null,
    elapsedSeconds: 0,
    recStartTs: 0,
    pausedTotalMs: 0,
    pauseStartTs: 0,

    // Audio visualizer & sensitivity boost
    audioCtx: null,
    analyser: null,
    gainNode: null,
    processedNode: null,
    destNode: null,
    wakeLock: null,
    lastAiError: '',
    liveMode: 'speech',
    recSessionId: null,
    recChunkIdx: 0,
    recoveredSessionId: null,
    recoveredFile: null,
    rafId: null,

    // Web Speech API
    recognition: null,
    speechSessionId: 0,
    speechRestartTimer: null,
    speechFatalError: false,
    committedTranscript: '',
    sessionFinalTranscript: '',
    interimTranscript: '',

    // Gemini Live PCM->WAV chunking
    pcmProcessor: null,
    pcmSilentGain: null,
    pcmChunks: [],
    pcmSampleCount: 0,
    pcmRmsSum: 0,
    pcmBlocks: 0,
    liveAiQueue: Promise.resolve(),
    liveAiRunId: 0,
  };

  // --- Initialization ---
  function init() {
    applyTheme(state.settings.theme);
    updateModeBadge();
    syncSettingsForm();
    syncMicGainUi();
    renderHistory();
    bindEvents();
    bindExtraEvents();
    if (Store.requestPersistence) Store.requestPersistence();
    checkRecoverableRecording();
    checkSpeechSupport();
    updateWordCount();
    drawIdleWaveform();
  }

  const MIC_GAIN_MIN = 1;
  const MIC_GAIN_MAX = 8;
  const MIC_GAIN_DEFAULT = 3.5;

  function getMicGain() {
    const num = Number(state.settings.micGain);
    if (!Number.isFinite(num) || num <= 0) return MIC_GAIN_DEFAULT;
    return Math.min(MIC_GAIN_MAX, Math.max(MIC_GAIN_MIN, num));
  }

  function formatGainLabel(val) {
    const num = Number(val) || MIC_GAIN_DEFAULT;
    if (num <= 1.5) return `${num.toFixed(1)}x • Yaqin`;
    if (num >= 5) return `${num.toFixed(1)}x • Juda past ovoz`;
    return `${num.toFixed(1)}x • Auditoriya`;
  }

  function syncMicGainUi() {
    const val = getMicGain();
    const slider = $('micGainSlider');
    const label = $('micGainValue');
    if (slider) slider.value = String(val);
    if (label) label.textContent = formatGainLabel(val);
  }

  // Yozuv davomida slayder surilsa, kuchaytirish darhol o'zgaradi
  function applyMicGainLive(val) {
    if (!state.gainNode || !state.audioCtx) return;
    try {
      state.gainNode.gain.setTargetAtTime(val, state.audioCtx.currentTime, 0.05);
    } catch {
      state.gainNode.gain.value = val;
    }
  }

  // --- Theme & Mode ---
  function applyTheme(theme) {
    document.documentElement.setAttribute('data-theme', theme === 'dark' ? 'dark' : 'light');
    $('sunIcon').classList.toggle('hidden', theme === 'dark');
    $('moonIcon').classList.toggle('hidden', theme !== 'dark');
  }

  function updateModeBadge() {
    const hasKey = Boolean(state.settings.geminiApiKey && state.settings.geminiApiKey.trim());
    const pill = $('modeBadgeBtn');
    pill.classList.toggle('is-ai', hasKey);
    $('modeBadgeText').textContent = hasKey
      ? `Gemini AI (${state.settings.geminiModel})`
      : 'Lokal rejim (Kalitsiz)';

    const langMap = {
      'uz-UZ': 'O‘zbekcha (uz-UZ)',
      'ru-RU': 'Ruscha (ru-RU)',
      'en-US': 'Inglizcha (en-US)',
    };
    $('speechLangBadge').textContent = langMap[state.settings.speechLang] || state.settings.speechLang;
  }

  // Kalitga tasodifan qo'shilgan bo'shliq, qo'shtirnoq yoki "key=" ni olib tashlaydi
  function cleanApiKey(raw) {
    return String(raw || '')
      .trim()
      .replace(/^key\s*=\s*/i, '')
      .replace(/^["'`“”‘’\s]+|["'`“”‘’\s]+$/g, '')
      .replace(/\s+/g, '');
  }

  function syncSettingsForm() {
    const originNote = $('keyOriginNote');
    if (originNote) {
      originNote.textContent = `Kalit faqat shu manzil uchun saqlanadi: ${location.origin}. Ilovani boshqa manzil (port) orqali ochsangiz, kalitni qayta kiritish kerak.`;
    }
    const testResult = $('keyTestResult');
    if (testResult) testResult.textContent = '';
    const autoBox = $('autoSaveFileCheckbox');
    if (autoBox) autoBox.checked = state.settings.autoSaveFile !== false;
    refreshSaveFolderUi();
    $('geminiKeyInput').value = state.settings.geminiApiKey || '';
    $('geminiModelSelect').value = state.settings.geminiModel || 'gemini-flash-latest';
    $('speechLangSelect').value = state.settings.speechLang || 'uz-UZ';
  }

  function showToast(message) {
    const toast = $('toast');
    toast.textContent = message;
    toast.classList.remove('hidden');
    clearTimeout(showToast._timer);
    const duration = Math.min(12000, Math.max(3200, String(message).length * 70));
    showToast._timer = setTimeout(() => {
      toast.classList.add('hidden');
    }, duration);
  }

  // --- View Switching ---
  function showView(viewName) {
    $('studioView').classList.toggle('hidden', viewName !== 'studio');
    $('processingView').classList.toggle('hidden', viewName !== 'processing');
    $('resultView').classList.toggle('hidden', viewName !== 'result');
  }

  function closeMobileSidebar() {
    $('sidebar').classList.remove('open');
    $('sidebarBackdrop').classList.add('hidden');
  }

  // --- SpeechRecognition Setup ---
  function getSpeechRecognitionCtor() {
    return window.SpeechRecognition || window.webkitSpeechRecognition || null;
  }

  function hasGeminiKey() {
    return Boolean(state.settings.geminiApiKey && state.settings.geminiApiKey.trim());
  }

  function checkSpeechSupport() {
    const note = $('speechSupportNote');
    const hasSpeech = Boolean(getSpeechRecognitionCtor());
    const isSecure = window.isSecureContext || location.hostname === 'localhost' || location.hostname === '127.0.0.1';

    if (!isSecure) {
      note.textContent =
        "Eslatma: Mikrofon ishlashi uchun saytni localhost yoki HTTPS orqali ochish tavsiya etiladi.";
      note.classList.remove('hidden');
      return;
    }

    if (hasGeminiKey()) {
      note.textContent =
        "✨ Gemini AI jonli rejimi faol: nutq jimlik oraliqlarida (har ~8–14 soniyada) AI orqali toza yoziladi va dars tugagach to‘liq audio qayta tahlil qilinadi.";
      note.classList.remove('hidden');
      return;
    }

    if (!hasSpeech) {
      note.textContent =
        "Sizning brauzeringizda jonli nutqni matnga o‘girish (Web Speech API) qo‘llab-quvvatlanmaydi. Audio baribir yozib olinadi — Sozlamalarda Gemini API kalitini kiritsangiz, AI matnga aylantiradi.";
      note.classList.remove('hidden');
    } else {
      note.textContent =
        "ℹ️ Lokal rejim (kalitsiz): Brauzerning o‘rnatilgan nutq tanigichi faqat toza nutq uchun ishlaydi — musiqa yoki shovqinda xato so‘z/raqamlar chiqishi mumkin. Past ovozli nutq uchun sezgirlik slayderi faqat audio yozuvga ta’sir qiladi (brauzer tanigichini kuchaytirib bo‘lmaydi), shuning uchun eng aniq natija uchun ⚙ Sozlamalarda Gemini API kalitini kiriting.";
      note.classList.remove('hidden');
    }
  }

  function cleanSpeechText(raw) {
    let text = String(raw || '').trim();
    if (!text) return '';
    // Separate letters and glued long numbers (e.g. "dan30224030224" -> "dan 30224030224")
    text = text.replace(/([a-zA-Zа-яА-ЯёЁўқғҳЎҚҒҲ‘’'])(\d{4,})/g, '$1 $2');
    text = text.replace(/(\d{4,})([a-zA-Zа-яА-ЯёЁўқғҳЎҚҒҲ‘’'])/g, '$1 $2');
    // Brauzer nutq tanigichi shovqin/jimlikda "30224030 224 030224 030" kabi raqam yig'indisini to'qib chiqaradi.
    // 1) bitta juda uzun raqam; 2) faqat raqamlardan iborat so'zlar qatori (kamida bittasi 6+ xonali yoki jami 10+ xona)
    text = text.replace(/\b\d{8,}\b/g, ' ');
    text = text.replace(/(?<!\S)\d+(?:\s+\d+)+(?!\S)/g, (run) => {
      const tokens = run.trim().split(/\s+/);
      const totalDigits = tokens.join('').length;
      return tokens.some((t) => t.length >= 6) || totalDigits >= 10 ? ' ' : run;
    });
    return text.replace(/\s{2,}/g, ' ').trim();
  }

  function joinTranscriptParts(...parts) {
    return parts
      .map((p) => String(p || '').trim())
      .filter(Boolean)
      .join(' ');
  }

  function setSpeechStatusBadge(text, visible = true) {
    const badge = $('speechStatusBadge');
    if (!badge) return;
    badge.textContent = text;
    badge.classList.toggle('hidden', !visible);
  }

  function flushSpeechSessionToCommitted() {
    const combined = joinTranscriptParts(
      state.committedTranscript,
      state.sessionFinalTranscript,
      state.interimTranscript
    );
    state.committedTranscript = combined;
    state.sessionFinalTranscript = '';
    state.interimTranscript = '';
    const box = $('liveTranscriptInput');
    if (box && combined) {
      box.value = combined;
      box.scrollTop = box.scrollHeight;
      updateWordCount();
    }
  }

  function startSpeechRecognition() {
    const Ctor = getSpeechRecognitionCtor();
    if (!Ctor) return;

    clearTimeout(state.speechRestartTimer);
    state.speechRestartTimer = null;
    state.speechFatalError = false;

    const currentBoxVal = $('liveTranscriptInput').value.trim();
    state.committedTranscript = currentBoxVal;
    state.sessionFinalTranscript = '';
    state.interimTranscript = '';

    spawnSpeechSession();
  }

  function spawnSpeechSession() {
    const Ctor = getSpeechRecognitionCtor();
    if (!Ctor || !state.isRecording || state.isPaused || state.speechFatalError) return;

    const sessionId = ++state.speechSessionId;
    const sessionBase = state.committedTranscript;
    state.sessionFinalTranscript = '';
    state.interimTranscript = '';

    const recognition = new Ctor();
    recognition.lang = state.settings.speechLang || 'uz-UZ';
    recognition.continuous = true;
    recognition.interimResults = true;
    recognition.maxAlternatives = 1;

    recognition.onstart = () => {
      if (sessionId !== state.speechSessionId) return;
      setSpeechStatusBadge('🟢 Nutq matnga yozilmoqda', true);
    };

    recognition.onresult = (event) => {
      if (sessionId !== state.speechSessionId) return;
      let finals = '';
      let interim = '';
      for (let i = 0; i < event.results.length; i++) {
        const res = event.results[i];
        const alt = res[0];
        if (!alt || !alt.transcript) continue;
        // Skip only extremely low-confidence noise guesses so distant quiet words still come through
        if (typeof alt.confidence === 'number' && alt.confidence > 0 && alt.confidence < 0.05) {
          continue;
        }
        const text = cleanSpeechText(alt.transcript);
        if (!text) continue;
        if (res.isFinal) {
          finals = finals ? `${finals} ${text}` : text;
        } else {
          interim = interim ? `${interim} ${text}` : text;
        }
      }
      state.sessionFinalTranscript = finals;
      state.interimTranscript = interim;

      const fullText = joinTranscriptParts(sessionBase, finals, interim);
      const box = $('liveTranscriptInput');
      box.value = fullText;
      box.scrollTop = box.scrollHeight;
      updateWordCount();
    };

    recognition.onerror = (ev) => {
      if (sessionId !== state.speechSessionId) return;
      const err = ev.error;
      const note = $('speechSupportNote');

      if (err === 'no-speech' || err === 'aborted') {
        return;
      }

      if (err === 'language-not-supported') {
        state.speechFatalError = true;
        setSpeechStatusBadge('⚠️ Til qo‘llanmadi', true);
        note.textContent =
          "Brauzer jonli o‘zbekcha nutqni qo‘llamadi. Audio yozib olinmoqda — Gemini API bilan dars tugagach to‘liq matn olinadi.";
        note.classList.remove('hidden');
        return;
      }

      if (err === 'not-allowed' || err === 'service-not-allowed') {
        state.speechFatalError = true;
        setSpeechStatusBadge('⚠️ Ruxsat berilmadi', true);
        note.textContent =
          "Brauzerda nutqni tanish xizmatiga ruxsat berilmadi. Audio baribir yozib olinmoqda.";
        note.classList.remove('hidden');
        return;
      }

      if (err === 'network') {
        setSpeechStatusBadge('⚠️ Tarmoq xatosi', true);
        note.textContent =
          "Brauzerning jonli nutq xizmati tarmoqqa ulana olmadi (ba'zi brauzerlarda bloklanadi). Audio yozib olinmoqda — Gemini API bilan dars tugagach to‘liq matnga o‘giriladi.";
        note.classList.remove('hidden');
      }
    };

    recognition.onend = () => {
      if (sessionId !== state.speechSessionId) return;
      state.recognition = null;

      // Flush both finalized and any remaining interim words so nothing is lost on pause
      state.committedTranscript = joinTranscriptParts(
        sessionBase,
        state.sessionFinalTranscript,
        state.interimTranscript
      );
      state.sessionFinalTranscript = '';
      state.interimTranscript = '';

      if (state.isRecording && !state.isPaused && !state.speechFatalError) {
        setSpeechStatusBadge('🟡 Tinglash davom etmoqda...', true);
        clearTimeout(state.speechRestartTimer);
        state.speechRestartTimer = setTimeout(() => {
          if (state.isRecording && !state.isPaused && !state.speechFatalError) {
            spawnSpeechSession();
          }
        }, 80);
      } else {
        setSpeechStatusBadge('', false);
      }
    };

    try {
      state.recognition = recognition;
      recognition.start();
    } catch {
      state.recognition = null;
    }
  }

  function stopSpeechRecognition() {
    clearTimeout(state.speechRestartTimer);
    state.speechRestartTimer = null;
    state.speechSessionId += 1;
    flushSpeechSessionToCommitted();
    setSpeechStatusBadge('', false);

    if (state.recognition) {
      const rec = state.recognition;
      state.recognition = null;
      try {
        rec.onresult = null;
        rec.onerror = null;
        rec.onend = null;
        rec.stop();
      } catch {}
    }
  }

  // --- Gemini Live PCM -> WAV Chunk Transcriber ---
  // 16 kHz gacha o'tkazish: har bir chiqish namunasi kirish oynasining o'rtachasi (aliasing kamayadi).
  // Har doim NUSXA qaytaradi (brauzer kirish buferini qayta ishlatadi).
  function downsampleTo16k(float32Array, inputSampleRate) {
    if (inputSampleRate === 16000) return float32Array.slice();
    const ratio = inputSampleRate / 16000;
    const newLength = Math.floor(float32Array.length / ratio);
    const result = new Float32Array(newLength);
    for (let i = 0; i < newLength; i++) {
      const from = Math.floor(i * ratio);
      const to = Math.min(float32Array.length, Math.max(from + 1, Math.floor((i + 1) * ratio)));
      let sum = 0;
      for (let j = from; j < to; j++) sum += float32Array[j];
      result[i] = sum / (to - from);
    }
    return result;
  }

  function encodeWav16k(chunks, totalSamples) {
    // Past ovozli nutq tiniq eshitilishi uchun cho'qqi bo'yicha normalizatsiya
    let peak = 0;
    for (const chunk of chunks) {
      for (let i = 0; i < chunk.length; i++) {
        const a = Math.abs(chunk[i]);
        if (a > peak) peak = a;
      }
    }
    const normScale = peak > 0.004 && peak < 0.72 ? Math.min(6, 0.78 / peak) : 1;

    const buffer = new ArrayBuffer(44 + totalSamples * 2);
    const view = new DataView(buffer);
    const writeStr = (offset, str) => {
      for (let i = 0; i < str.length; i++) view.setUint8(offset + i, str.charCodeAt(i));
    };

    writeStr(0, 'RIFF');
    view.setUint32(4, 36 + totalSamples * 2, true);
    writeStr(8, 'WAVE');
    writeStr(12, 'fmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true); // PCM
    view.setUint16(22, 1, true); // Mono
    view.setUint32(24, 16000, true);
    view.setUint32(28, 32000, true);
    view.setUint16(32, 2, true);
    view.setUint16(34, 16, true);
    writeStr(36, 'data');
    view.setUint32(40, totalSamples * 2, true);

    let offset = 44;
    for (const chunk of chunks) {
      for (let i = 0; i < chunk.length; i++) {
        const s = Math.max(-1, Math.min(1, chunk[i] * normScale));
        view.setInt16(offset, s < 0 ? s * 0x8000 : s * 0x7fff, true);
        offset += 2;
      }
    }
    return new Blob([buffer], { type: 'audio/wav' });
  }

  function computeRms(chunks) {
    let sumSq = 0;
    let count = 0;
    for (const c of chunks) {
      for (let i = 0; i < c.length; i += 4) {
        sumSq += c[i] * c[i];
        count += 1;
      }
    }
    return count ? Math.sqrt(sumSq / count) : 0;
  }

  function resetPcmBuffer() {
    state.pcmChunks = [];
    state.pcmSampleCount = 0;
    state.pcmRmsSum = 0;
    state.pcmBlocks = 0;
  }

  // Parcha so'z o'rtasida kesilmasligi uchun: kamida 7 soniya yig'ilgach jimlikda,
  // eng ko'pi bilan 14 soniyada kesiladi.
  function startLiveAiChunker() {
    if (!state.audioCtx || !state.mediaStream || !hasGeminiKey()) return;

    resetPcmBuffer();
    state.liveAiRunId += 1;
    const runId = state.liveAiRunId;
    const MIN_SAMPLES = 16000 * 7;
    const MAX_SAMPLES = 16000 * 14;

    const inputNode = state.processedNode || state.audioCtx.createMediaStreamSource(state.mediaStream);
    const processor = state.audioCtx.createScriptProcessor(4096, 1, 1);
    const silentGain = state.audioCtx.createGain();
    silentGain.gain.value = 0;

    processor.onaudioprocess = (ev) => {
      if (!state.isRecording || state.isPaused || runId !== state.liveAiRunId) return;
      const input = ev.inputBuffer.getChannelData(0);
      const down = downsampleTo16k(input, state.audioCtx.sampleRate);
      state.pcmChunks.push(down);
      state.pcmSampleCount += down.length;

      const blockRms = computeRms([down]);
      state.pcmRmsSum += blockRms;
      state.pcmBlocks += 1;
      const avgRms = state.pcmRmsSum / state.pcmBlocks;
      const atGap = blockRms < Math.max(0.002, avgRms * 0.35);

      if (state.pcmSampleCount >= MAX_SAMPLES || (state.pcmSampleCount >= MIN_SAMPLES && atGap)) {
        const drainedChunks = state.pcmChunks;
        const drainedSamples = state.pcmSampleCount;
        resetPcmBuffer();
        enqueueLiveAiChunk(drainedChunks, drainedSamples, runId);
      }
    };

    inputNode.connect(processor);
    processor.connect(silentGain);
    silentGain.connect(state.audioCtx.destination);
    state.pcmProcessor = processor;
    state.pcmSilentGain = silentGain;
    setSpeechStatusBadge('✨ Gemini AI jonli yozmoqda', true);
  }

  // Yig'ilgan qoldiqni (pauza yoki yozuv tugashida) yuboradi
  function flushLiveChunk(minSamples = 16000 * 1.2) {
    if (state.liveMode !== 'gemini' || state.pcmSampleCount < minSamples) return;
    const chunks = state.pcmChunks;
    const samples = state.pcmSampleCount;
    resetPcmBuffer();
    enqueueLiveAiChunk(chunks, samples, state.liveAiRunId);
  }

  function enqueueLiveAiChunk(chunks, sampleCount, runId) {
    // Boshqa tomondan kuchaytirilgan signal uchun juda past chegara: past ovozli nutq tashlab yuborilmaydi
    if (computeRms(chunks) < 0.0012) return;
    const wavBlob = encodeWav16k(chunks, sampleCount);

    state.liveAiQueue = state.liveAiQueue.then(async () => {
      if (runId !== state.liveAiRunId) return;
      try {
        const box = $('liveTranscriptInput');
        const tail = box.value.trim().slice(-120);
        const text = await Analyzer.transcribeAudioChunkWithGemini({
          apiKey: state.settings.geminiApiKey.trim(),
          model: state.settings.geminiModel,
          wavBlob,
          contextTail: tail,
        });
        if (runId !== state.liveAiRunId || !text) return;
        const cleaned = text.trim();
        if (!cleaned) return;
        box.value = box.value.trim() ? `${box.value.trim()} ${cleaned}` : cleaned;
        box.scrollTop = box.scrollHeight;
        state.committedTranscript = box.value;
        updateWordCount();
      } catch (err) {
        if (runId === state.liveAiRunId) {
          console.error('Gemini chunk xatosi:', err);
          const fullMsg = String((err && err.message) || err);
          if (state.lastAiError !== fullMsg) {
            state.lastAiError = fullMsg;
            showToast(`Gemini xatosi: ${fullMsg}`);
          }
          setSpeechStatusBadge(`⚠️ AI xatosi: ${String(err.message || err).slice(0, 70)}`, true);
        }
      }
    });
  }

  // flush=true: qoldiq yuboriladi va navbatdagi parchalar bekor qilinmaydi (dars tugashi)
  // flush=false: hammasi bekor qilinadi (yozuv tashlab yuborilganda)
  function stopLiveAiChunker({ flush = false } = {}) {
    if (flush) {
      flushLiveChunk();
    } else {
      state.liveAiRunId += 1;
    }
    resetPcmBuffer();
    if (state.pcmProcessor) {
      try {
        state.pcmProcessor.onaudioprocess = null;
        state.pcmProcessor.disconnect();
      } catch {}
      state.pcmProcessor = null;
    }
    if (state.pcmSilentGain) {
      try {
        state.pcmSilentGain.disconnect();
      } catch {}
      state.pcmSilentGain = null;
    }
    setSpeechStatusBadge('', false);
  }

  // --- Audio Recording & Waveform ---
  function formatTime(totalSec) {
    const hrs = Math.floor(totalSec / 3600);
    const mins = Math.floor((totalSec % 3600) / 60);
    const secs = totalSec % 60;
    return [hrs, mins, secs].map((n) => String(n).padStart(2, '0')).join(':');
  }

  function drawIdleWaveform() {
    const canvas = $('waveformCanvas');
    const ctx = canvas.getContext('2d');
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.strokeStyle = 'rgba(120, 130, 155, 0.25)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(0, canvas.height / 2);
    ctx.lineTo(canvas.width, canvas.height / 2);
    ctx.stroke();
  }

  // Mikrofon zanjiri:
  //   mikrofon -> yuqori chastota filtri (shovqin/dukillashni kesadi)
  //            -> kuchaytirgich (slayder) -> kompressor (baland ovoz buzilmasligi uchun)
  //            -> [analizator | yozuv oqimi | AI uchun PCM]
  // Yozuv ham kuchaytirilgan oqimdan olinadi, shuning uchun past ovoz audio faylga ham baland yoziladi.
  function buildAudioGraph(stream) {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return null;
    try {
      const ctx = new AudioCtx();
      if (ctx.state === 'suspended') ctx.resume().catch(() => {});

      const source = ctx.createMediaStreamSource(stream);

      const highpass = ctx.createBiquadFilter();
      highpass.type = 'highpass';
      highpass.frequency.value = 70;
      highpass.Q.value = 0.7;

      const gain = ctx.createGain();
      gain.gain.value = getMicGain();

      const compressor = ctx.createDynamicsCompressor();
      compressor.threshold.value = -34;
      compressor.knee.value = 24;
      compressor.ratio.value = 8;
      compressor.attack.value = 0.004;
      compressor.release.value = 0.2;

      const analyser = ctx.createAnalyser();
      analyser.fftSize = 128;

      const dest = ctx.createMediaStreamDestination();

      source.connect(highpass);
      highpass.connect(gain);
      gain.connect(compressor);
      compressor.connect(analyser);
      compressor.connect(dest);

      state.audioCtx = ctx;
      state.analyser = analyser;
      state.gainNode = gain;
      state.processedNode = compressor;
      state.destNode = dest;
      return dest.stream;
    } catch {
      teardownAudioGraph();
      return null;
    }
  }

  function teardownAudioGraph() {
    if (state.audioCtx) {
      state.audioCtx.close().catch(() => {});
    }
    state.audioCtx = null;
    state.analyser = null;
    state.gainNode = null;
    state.processedNode = null;
    state.destNode = null;
  }

  function startWaveformLoop() {
    const analyser = state.analyser;
    if (!analyser) return;

    const canvas = $('waveformCanvas');
    const ctx = canvas.getContext('2d');
    const bufferLength = analyser.frequencyBinCount;
    const dataArray = new Uint8Array(bufferLength);

    $('waveformPlaceholder').classList.add('hidden');

    const render = () => {
      state.rafId = requestAnimationFrame(render);
      analyser.getByteFrequencyData(dataArray);
      ctx.clearRect(0, 0, canvas.width, canvas.height);

      let sum = 0;
      for (let i = 0; i < bufferLength; i++) sum += dataArray[i];
      const avgLevel = state.isPaused ? 0 : Math.min(1, sum / (bufferLength * 110));
      const halo = $('micHalo');
      if (halo) halo.style.setProperty('--mic-level', avgLevel.toFixed(3));

      const grad = ctx.createLinearGradient(0, 0, canvas.width, 0);
      grad.addColorStop(0, '#6366f1');
      grad.addColorStop(0.5, '#22d3ee');
      grad.addColorStop(1, '#c084fc');

      const barWidth = (canvas.width / bufferLength) * 1.4;
      let x = 4;
      for (let i = 0; i < bufferLength; i++) {
        const val = state.isPaused ? 4 : dataArray[i];
        const barHeight = Math.max(4, (val / 255) * (canvas.height - 14));
        const y = (canvas.height - barHeight) / 2;
        ctx.fillStyle = state.isPaused ? '#f59e0b' : grad;
        ctx.beginPath();
        if (typeof ctx.roundRect === 'function') {
          ctx.roundRect(x, y, Math.max(3, barWidth - 3), barHeight, 3);
        } else {
          ctx.rect(x, y, Math.max(3, barWidth - 3), barHeight);
        }
        ctx.fill();
        x += barWidth + 2;
        if (x > canvas.width) break;
      }
    };
    render();
  }

  function stopWaveform() {
    if (state.rafId) {
      cancelAnimationFrame(state.rafId);
      state.rafId = null;
    }
    teardownAudioGraph();
    const halo = $('micHalo');
    if (halo) halo.style.setProperty('--mic-level', '0');
    $('waveformPlaceholder').classList.remove('hidden');
    drawIdleWaveform();
  }

  function pickSupportedMimeType() {
    const candidates = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus', 'audio/ogg'];
    for (const type of candidates) {
      if (window.MediaRecorder && MediaRecorder.isTypeSupported(type)) {
        return type;
      }
    }
    return '';
  }

  function audioExtFromMime(mime, name) {
    const t = String(mime || '').toLowerCase();
    if (t.includes('mp4') || t.includes('m4a') || t.includes('aac')) return 'm4a';
    if (t.includes('mpeg') || t.includes('mp3')) return 'mp3';
    if (t.includes('wav') || t.includes('wave')) return 'wav';
    if (t.includes('webm')) return 'webm';
    if (t.includes('ogg') || t.includes('opus')) return 'ogg';
    if (t.includes('flac')) return 'flac';
    const m = String(name || '').match(/\.([a-z0-9]{2,5})$/i);
    return m ? m[1].toLowerCase() : 'webm';
  }

  // --- Taymer (Date.now asosida: fon rejimida ham aniq) ---
  function currentElapsedSeconds() {
    if (!state.recStartTs) return state.elapsedSeconds;
    const now = Date.now();
    const pausedNow = state.isPaused && state.pauseStartTs ? now - state.pauseStartTs : 0;
    return Math.max(0, Math.floor((now - state.recStartTs - state.pausedTotalMs - pausedNow) / 1000));
  }

  // --- Ekran o'chib qolmasligi uchun ---
  async function requestWakeLock() {
    try {
      if ('wakeLock' in navigator && !state.wakeLock) {
        state.wakeLock = await navigator.wakeLock.request('screen');
        state.wakeLock.addEventListener('release', () => {
          state.wakeLock = null;
        });
      }
    } catch {
      state.wakeLock = null;
    }
  }

  function releaseWakeLock() {
    try {
      if (state.wakeLock) state.wakeLock.release();
    } catch {}
    state.wakeLock = null;
  }

  function cleanupRecordingResources() {
    clearInterval(state.timerInterval);
    state.timerInterval = null;
    stopLiveAiChunker();
    stopSpeechRecognition();
    releaseWakeLock();
    if (state.mediaStream) {
      state.mediaStream.getTracks().forEach((t) => t.stop());
    }
    state.mediaStream = null;
    state.mediaRecorder = null;
    state.isRecording = false;
    state.isPaused = false;
    state.recStartTs = 0;
    state.pausedTotalMs = 0;
    state.pauseStartTs = 0;
    stopWaveform();
    updateRecorderUi();
  }

  // Yozuv boshlanganda kalit va modelni tekshiradi:
  //  - model nomi eskirgan bo'lsa, mavjud modellardan eng mosini o'zi tanlaydi;
  //  - kalit yaroqsiz bo'lsa, matn yo'qolib qolmasligi uchun brauzer nutq tanigichiga o'tadi.
  async function preflightGemini() {
    const key = (state.settings.geminiApiKey || '').trim();
    if (!key) return;
    const session = state.recSessionId;
    try {
      const models = await Analyzer.listModels(key);
      if (!models.length) return;
      const current = (state.settings.geminiModel || '').trim();
      if (!models.includes(current)) {
        const best = Analyzer.pickBestModel(models);
        if (best && best !== current) {
          state.settings = Store.saveSettings({ ...state.settings, geminiModel: best });
          showToast(`Model avtomatik almashtirildi: ${best}`);
        }
      }
    } catch (err) {
      const msg = String((err && err.message) || '');
      const authProblem = /kaliti noto|ruxsat bermadi|\(403\)|api key/i.test(msg);
      if (authProblem && state.isRecording && state.recSessionId === session) {
        state.liveMode = 'speech';
        stopLiveAiChunker();
        if (!state.isPaused) startSpeechRecognition();
        showToast(`Gemini kaliti ishlamadi: ${msg} Brauzer nutq tanigichiga o‘tildi.`);
      }
    }
  }

  async function startRecording() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      showToast('Bu brauzerda mikrofon yozish qo‘llab-quvvatlanmaydi.');
      return;
    }

    try {
      // Avtomatik kuchaytirish (AGC) yoqilgan, shovqin pasaytirgich o'chirilgan:
      // u past va uzoqdan kelgan nutqni "shovqin" deb kesib tashlashi mumkin.
      let stream;
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: {
            channelCount: 1,
            echoCancellation: false,
            noiseSuppression: false,
            autoGainControl: true,
          },
        });
      } catch (constraintErr) {
        if (constraintErr && (constraintErr.name === 'NotAllowedError' || constraintErr.name === 'NotFoundError')) {
          throw constraintErr;
        }
        stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      }

      state.mediaStream = stream;
      state.audioChunks = [];
      state.recordedBlob = null;
      state.lastAiError = '';
      state.elapsedSeconds = 0;
      state.isPaused = false;

      // Kuchaytirilgan oqimdan yozamiz; zanjir yaratilmasa, oddiy oqimdan
      let processedStream = buildAudioGraph(stream);
      if (state.audioCtx) {
        // Brauzer audio kontekstini to'xtatib qo'ygan bo'lsa, yozuv jim chiqmasligi uchun oddiy oqimga qaytamiz
        try {
          await Promise.race([state.audioCtx.resume(), new Promise((r) => setTimeout(r, 1000))]);
        } catch {}
        if (!state.audioCtx || state.audioCtx.state !== 'running') {
          teardownAudioGraph();
          processedStream = null;
        }
      }
      const mimeType = pickSupportedMimeType();
      const makeRecorder = (src) => {
        const opts = mimeType ? { mimeType, audioBitsPerSecond: 64000 } : { audioBitsPerSecond: 64000 };
        try {
          return new MediaRecorder(src, opts);
        } catch {
          return mimeType ? new MediaRecorder(src, { mimeType }) : new MediaRecorder(src);
        }
      };

      let recorder;
      try {
        recorder = makeRecorder(processedStream || stream);
      } catch {
        recorder = makeRecorder(stream);
      }

      // Har bir bo'lak IndexedDB'ga ham yoziladi: brauzer qulasa ham yozuv tiklanadi
      const recSession = `rec_${Date.now()}`;
      state.recSessionId = recSession;
      state.recChunkIdx = 0;
      Store.startRecSession(recSession, {
        mime: recorder.mimeType || mimeType || 'audio/webm',
        subject: $('subjectInput').value.trim(),
        teacher: $('teacherInput').value.trim(),
        lessonType: $('lessonTypeSelect').value,
      }).catch(() => {});

      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) {
          state.audioChunks.push(ev.data);
          Store.saveRecChunk(recSession, state.recChunkIdx++, ev.data).catch(() => {});
        }
      };

      recorder.start(1000);
      state.mediaRecorder = recorder;
      state.isRecording = true;

      startWaveformLoop();
      // Gemini jonli rejimi uchun audio zanjiri kerak; bo'lmasa brauzer nutq tanigichi ishlatiladi
      state.liveMode = hasGeminiKey() && state.audioCtx ? 'gemini' : 'speech';
      if (state.liveMode === 'gemini') {
        startLiveAiChunker();
        preflightGemini();
      } else {
        startSpeechRecognition();
      }

      state.recStartTs = Date.now();
      state.pausedTotalMs = 0;
      state.pauseStartTs = 0;
      $('recTimer').textContent = '00:00:00';
      state.timerInterval = setInterval(() => {
        state.elapsedSeconds = currentElapsedSeconds();
        $('recTimer').textContent = formatTime(state.elapsedSeconds);
      }, 500);

      requestWakeLock();
      updateRecorderUi();
      showToast("Ma'ruza tinglanmoqda...");
    } catch (err) {
      cleanupRecordingResources();
      const name = err && err.name;
      if (name === 'NotAllowedError' || name === 'SecurityError') {
        showToast('Mikrofonga ruxsat berilmadi. Brauzer sozlamalaridan ruxsat bering.');
      } else if (name === 'NotFoundError') {
        showToast('Mikrofon topilmadi. Qurilmani ulang va qayta urinib ko‘ring.');
      } else if (name === 'NotReadableError') {
        showToast('Mikrofon boshqa dastur tomonidan band.');
      } else {
        showToast(`Yozishni boshlab bo‘lmadi: ${(err && err.message) || name || 'noma’lum xato'}`);
      }
    }
  }

  function togglePauseRecording() {
    if (!state.isRecording || !state.mediaRecorder) return;

    if (!state.isPaused) {
      state.isPaused = true;
      state.pauseStartTs = Date.now();
      if (state.mediaRecorder.state === 'recording') {
        state.mediaRecorder.pause();
      }
      if (state.liveMode === 'gemini') {
        flushLiveChunk();
        setSpeechStatusBadge('⏸ Pauzada', true);
      } else {
        stopSpeechRecognition();
      }
    } else {
      if (state.pauseStartTs) {
        state.pausedTotalMs += Date.now() - state.pauseStartTs;
        state.pauseStartTs = 0;
      }
      state.isPaused = false;
      if (state.mediaRecorder.state === 'paused') {
        state.mediaRecorder.resume();
      }
      if (state.liveMode === 'gemini') {
        setSpeechStatusBadge('✨ Gemini AI jonli yozmoqda', true);
      } else {
        startSpeechRecognition();
      }
    }
    updateRecorderUi();
  }

  function stopRecordingAndGetBlob({ flushLive = false } = {}) {
    return new Promise((resolve) => {
      clearInterval(state.timerInterval);
      state.timerInterval = null;
      state.elapsedSeconds = currentElapsedSeconds();
      state.recStartTs = 0;
      state.pausedTotalMs = 0;
      state.pauseStartTs = 0;

      stopLiveAiChunker({ flush: flushLive });
      stopSpeechRecognition();
      releaseWakeLock();

      const recorder = state.mediaRecorder;
      const stream = state.mediaStream;
      state.isRecording = false;
      state.isPaused = false;
      state.mediaRecorder = null;
      state.mediaStream = null;
      updateRecorderUi();

      // Audio zanjiri yozuv to'liq to'xtagandan KEYIN yopiladi (oxirgi bo'lak yo'qolmasligi uchun)
      const finish = (blob) => {
        stopWaveform();
        if (stream) stream.getTracks().forEach((t) => t.stop());
        resolve(blob);
      };

      if (!recorder || recorder.state === 'inactive') {
        const blob = state.audioChunks.length
          ? new Blob(state.audioChunks, { type: (recorder && recorder.mimeType) || 'audio/webm' })
          : null;
        state.recordedBlob = blob;
        finish(blob);
        return;
      }

      recorder.onstop = () => {
        const mimeType = recorder.mimeType || 'audio/webm';
        const blob = state.audioChunks.length ? new Blob(state.audioChunks, { type: mimeType }) : null;
        state.recordedBlob = blob;
        finish(blob);
      };

      try {
        recorder.stop();
      } catch {
        finish(null);
      }
    });
  }

  function updateRecorderUi() {
    const ind = $('recIndicator');
    const halo = $('micHalo');
    ind.classList.remove('recording', 'paused');
    if (halo) halo.classList.toggle('is-recording', state.isRecording && !state.isPaused);

    if (state.isRecording) {
      ind.classList.add(state.isPaused ? 'paused' : 'recording');
      $('recStateText').textContent = state.isPaused ? 'Pauzada' : 'Jonli tinglanmoqda...';
      $('pauseBtnText').textContent = state.isPaused ? 'Davom ettirish' : 'Pauza';
      $('startRecBtn').classList.add('hidden');
      $('pauseRecBtn').classList.remove('hidden');
      $('finishRecBtn').classList.remove('hidden');
    } else {
      $('recStateText').textContent = 'Tinglashga tayyor';
      $('startRecBtn').classList.remove('hidden');
      $('pauseRecBtn').classList.add('hidden');
      $('finishRecBtn').classList.add('hidden');
    }
  }

  // --- Analysis Pipeline ---
  const DEMO_LECTURE_ID = 'lec_demo';

  function mergeDoneFlags(newItems, oldItems) {
    const norm = (x) => String((x && x.text) || '').trim().toLowerCase();
    const doneTexts = new Set((oldItems || []).filter((x) => x && x.done).map(norm));
    return (newItems || []).map((x) => ({ ...x, done: Boolean(x.done) || doneTexts.has(norm(x)) }));
  }

  function persistLecture(lecture) {
    const result = Store.upsertLecture(lecture);
    scheduleFolderSync(lecture);
    if (!result.ok) {
      showToast('⚠️ Brauzer xotirasi to‘lgan, o‘zgarish saqlanmadi. Eski darslarni o‘chiring yoki .md yuklab oling.');
    }
    return result;
  }

  // Muvaffaqiyatli tahlildan keyin studiya maydonlarini tozalaydi (eski audio yangi matnga yopishib qolmasligi uchun)
  function resetStudioInputs() {
    state.recordedBlob = null;
    state.audioChunks = [];
    state.elapsedSeconds = 0;
    state.uploadedAudioFile = null;
    state.committedTranscript = '';
    state.sessionFinalTranscript = '';
    state.interimTranscript = '';
    const box = $('liveTranscriptInput');
    if (box) box.value = '';
    const fileInput = $('audioFileInput');
    if (fileInput) fileInput.value = '';
    const info = $('uploadedFileInfo');
    if (info) info.classList.add('hidden');
    const timer = $('recTimer');
    if (timer) timer.textContent = '00:00:00';
    updateWordCount();
  }

  function getAudioDuration(file) {
    return new Promise((resolve) => {
      try {
        const url = URL.createObjectURL(file);
        const audio = new Audio();
        let settled = false;
        const done = (val) => {
          if (settled) return;
          settled = true;
          URL.revokeObjectURL(url);
          resolve(val);
        };
        audio.preload = 'metadata';
        audio.onloadedmetadata = () => done(Number.isFinite(audio.duration) ? Math.round(audio.duration) : 0);
        audio.onerror = () => done(0);
        setTimeout(() => done(0), 5000);
        audio.src = url;
      } catch {
        resolve(0);
      }
    });
  }

  async function finishLessonAndAnalyze() {
    const geminiLive = state.liveMode === 'gemini';
    const audioBlob = await stopRecordingAndGetBlob({ flushLive: true });
    const durationSeconds = state.elapsedSeconds;

    if (geminiLive) {
      // Oxirgi ovoz parchasi ham matnga aylanishini kutamiz (eng ko'pi bilan 20 soniya)
      showView('processing');
      $('processingTitle').textContent = 'Oxirgi ovoz parchalari yozilmoqda...';
      await Promise.race([state.liveAiQueue, new Promise((r) => setTimeout(r, 20000))]);
    }

    const draftText = $('liveTranscriptInput').value.trim();

    if (!audioBlob && !draftText) {
      showView('studio');
      showToast('Hech qanday audio yoki matn yozilmadi.');
      return;
    }

    await runAnalysisPipeline({
      audioBlob,
      text: draftText,
      durationSeconds,
      subject: $('subjectInput').value.trim(),
      teacher: $('teacherInput').value.trim(),
      lessonType: $('lessonTypeSelect').value,
    });
  }

  async function runAnalysisPipeline({
    audioBlob,
    text,
    durationSeconds,
    subject,
    teacher,
    lessonType,
    existingId = null,
    fixedId = null,
    forceLocal = false,
  }) {
    const existing = existingId ? state.lectures.find((l) => l.id === existingId) : null;
    const finalSubject = subject || `Ma'ruza (${new Date().toLocaleDateString('uz-UZ')})`;
    const apiKey = forceLocal ? '' : (state.settings.geminiApiKey || '').trim();

    showView('processing');
    $('processingTitle').textContent = apiKey
      ? 'Gemini AI ma’ruzani tahlil qilmoqda...'
      : 'Ma’ruza matni tahlil qilinmoqda...';

    try {
      let analysis;

      if (apiKey) {
        try {
          analysis = await Analyzer.analyzeWithGemini({
            apiKey,
            model: state.settings.geminiModel,
            audioBlob,
            text,
            subject: finalSubject,
            teacher,
            lessonType,
          });
        } catch (aiErr) {
          if (text && text.trim()) {
            showToast(`Gemini xatosi (${aiErr.message}). Lokal tahlil ishlatildi.`);
            analysis = Analyzer.analyzeLocally(text);
          } else {
            throw aiErr;
          }
        }
      } else {
        if (!text || !text.trim()) {
          throw new Error(
            'Audio yuklandi, lekin Gemini API kaliti kiritilmagan va jonli matn bo‘sh. Sozlamalarda Gemini API kalitini kiriting yoki matn yozing.'
          );
        }
        analysis = Analyzer.analyzeLocally(text);
      }

      const id = existing ? existing.id : fixedId || `lec_${Date.now()}`;

      let hasAudio = existing ? Boolean(existing.hasAudio) : false;
      if (audioBlob && !existing) {
        try {
          await Store.saveAudioBlob(id, audioBlob);
          hasAudio = true;
        } catch {
          hasAudio = false;
          showToast('⚠️ Audio faylni saqlab bo‘lmadi (xotira yetmadi). Matn saqlanadi.');
        }
      }

      const lecture = {
        ...(existing || {}),
        id,
        createdAt: existing ? existing.createdAt : new Date().toISOString(),
        subject: finalSubject,
        teacher: teacher || '',
        lessonType: lessonType || "Ma'ruza",
        durationSeconds: durationSeconds || (existing ? existing.durationSeconds : 0) || 0,
        hasAudio,
        personalNotes: existing ? existing.personalNotes || '' : '',
        ...analysis,
      };

      if (existing) {
        // Qayta tahlilda bajarilgan vazifa belgilari saqlanib qoladi
        lecture.homework = mergeDoneFlags(analysis.homework, existing.homework);
        lecture.independentWork = mergeDoneFlags(analysis.independentWork, existing.independentWork);
      }

      const saved = Store.upsertLecture(lecture);
      state.lectures = saved.ok
        ? saved.lectures
        : [lecture, ...state.lectures.filter((l) => l.id !== lecture.id)];
      state.activeLectureId = lecture.id;

      if (!existing && !fixedId) resetStudioInputs();

      renderHistory();
      await openLecture(lecture.id);

      // Faylga avtomatik saqlash (demo darsda yo'q); xato bo'lsa ham tahlil natijasi saqlanib qoladi
      let fileInfo = null;
      if (!fixedId) {
        try {
          fileInfo = await autoSaveLecture(lecture, existing ? null : audioBlob);
        } catch {
          fileInfo = null;
        }
      }
      let fileNote = '';
      if (fileInfo && fileInfo.mode === 'folder') {
        fileNote = ` 📁 Faylga saqlandi: ${fileInfo.folder}${fileInfo.audio ? ' (audio bilan)' : ''}`;
      } else if (fileInfo && fileInfo.mode === 'download') {
        fileNote = ' 📥 Fayl yuklab olindi.';
      }
      showToast(
        saved.ok
          ? `Ma'ruza muvaffaqiyatli tahlil qilindi!${fileNote}`
          : `⚠️ Tahlil tayyor, lekin brauzer xotirasi to‘lgani uchun saqlanmadi.${fileNote || ' .md yuklab oling yoki eski darslarni o‘chiring.'}`
      );
      // Dars saqlandi (audio ham): zaxira nusxa endi kerak emas
      if (audioBlob && !existing && state.recSessionId && hasAudio) {
        Store.clearRecSession(state.recSessionId).catch(() => {});
        state.recSessionId = null;
      }
      if (audioBlob && state.recoveredFile && audioBlob === state.recoveredFile && hasAudio) {
        Store.clearRecSession(state.recoveredSessionId).catch(() => {});
        state.recoveredSessionId = null;
        state.recoveredFile = null;
      }
      return true;
    } catch (err) {
      if (existing) {
        await openLecture(existing.id);
      } else {
        showView('studio');
      }
      showToast((err && err.message) || 'Tahlil qilishda xatolik yuz berdi');
      return false;
    }
  }

  function updateStudioStats() {
    const totalEl = $('statTotalLectures');
    const pendingEl = $('statPendingTasks');
    if (totalEl) totalEl.textContent = String(state.lectures.length);
    if (pendingEl) {
      let pending = 0;
      for (const lec of state.lectures) {
        for (const h of lec.homework || []) if (!h.done) pending += 1;
        for (const w of lec.independentWork || []) if (!w.done) pending += 1;
      }
      pendingEl.textContent = String(pending);
    }
  }

  // --- Render History Sidebar ---
  function renderHistory() {
    updateStudioStats();
    const list = $('historyList');
    const query = $('historySearchInput').value.trim().toLowerCase();
    const filtered = state.lectures.filter((l) => {
      if (!query) return true;
      return (
        (l.subject || '').toLowerCase().includes(query) ||
        (l.teacher || '').toLowerCase().includes(query) ||
        (l.transcript || '').toLowerCase().includes(query)
      );
    });

    $('historyCount').textContent = String(state.lectures.length);

    if (filtered.length === 0) {
      list.innerHTML = `<div class="history-empty">${
        state.lectures.length === 0
          ? "Hali saqlangan ma'ruzalar yo‘q. Darsni boshlang yoki Demo ma'ruzani sinab ko‘ring."
          : 'Qidiruv bo‘yicha dars topilmadi.'
      }</div>`;
      return;
    }

    list.innerHTML = '';
    for (const lec of filtered) {
      const item = document.createElement('div');
      item.className = `history-item${lec.id === state.activeLectureId ? ' active' : ''}`;

      const dateStr = new Date(lec.createdAt).toLocaleDateString('uz-UZ', {
        day: '2-digit',
        month: 'short',
      });
      const hwCount = (lec.homework || []).length;
      const indCount = (lec.independentWork || []).length;
      const impCount = (lec.importantPoints || []).length;

      item.innerHTML = `
        <div class="history-item-top">
          <div class="history-item-title">${escapeHtml(lec.subject)}</div>
          <button class="history-delete-btn" title="O‘chirish" aria-label="O‘chirish">🗑</button>
        </div>
        <div class="history-item-meta">
          <span>${escapeHtml(dateStr)}</span>
          ${lec.teacher ? `<span>• ${escapeHtml(lec.teacher)}</span>` : ''}
        </div>
        <div class="history-item-pills">
          ${hwCount ? `<span class="mini-pill amber">Uyga: ${hwCount}</span>` : ''}
          ${indCount ? `<span class="mini-pill purple">Mustaqil: ${indCount}</span>` : ''}
          ${impCount ? `<span class="mini-pill emerald">Muhim: ${impCount}</span>` : ''}
        </div>
      `;

      item.addEventListener('click', (e) => {
        if (e.target.closest('.history-delete-btn')) {
          e.stopPropagation();
          deleteLectureById(lec.id);
          return;
        }
        openLecture(lec.id);
        closeMobileSidebar();
      });

      item.tabIndex = 0;
      item.setAttribute('role', 'button');
      item.addEventListener('keydown', (e) => {
        if (e.target !== item) return;
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          openLecture(lec.id);
          closeMobileSidebar();
        }
      });
      list.appendChild(item);
    }
  }

  function deleteLectureById(id) {
    if (!window.confirm('Bu darsni o‘chirasizmi? Audio va matn butunlay o‘chadi.')) return;
    state.lectures = Store.deleteLecture(id);
    if (state.activeLectureId === id) {
      state.activeLectureId = null;
      showView('studio');
    }
    renderHistory();
    showToast("Dars o‘chirildi");
  }

  // --- Render Lecture Results ---
  async function openLecture(id) {
    const lecture = state.lectures.find((l) => l.id === id);
    if (!lecture) return;

    state.activeLectureId = id;
    renderHistory();
    showView('result');

    $('resTypeBadge').textContent = lecture.lessonType || "Ma'ruza";
    $('resModeBadge').textContent = lecture.mode === 'gemini' ? '✨ Gemini AI' : '⚡ Lokal tahlil';
    $('resDateText').textContent = new Date(lecture.createdAt).toLocaleString('uz-UZ', {
      day: '2-digit',
      month: 'long',
      hour: '2-digit',
      minute: '2-digit',
    });
    $('resDurationText').textContent = lecture.durationSeconds
      ? `⏱ ${formatTime(lecture.durationSeconds)}`
      : '';
    $('resSubjectTitle').textContent = lecture.subject;
    $('resTeacherText').textContent = lecture.teacher ? `Ustoz: ${lecture.teacher}` : '';

    // Audio playback
    if (state.activeAudioUrl) {
      URL.revokeObjectURL(state.activeAudioUrl);
      state.activeAudioUrl = null;
    }
    $('audioPlayerBar').classList.add('hidden');
    if (lecture.hasAudio) {
      try {
        const blob = await Store.getAudioBlob(lecture.id);
        if (blob) {
          const url = URL.createObjectURL(blob);
          state.activeAudioUrl = url;
          $('resultAudioPlayer').src = url;
          $('downloadAudioLink').href = url;
          const ext = audioExtFromMime(blob.type, blob.name);
          $('downloadAudioLink').download = `${slugify(lecture.subject)}.${ext}`;
          $('audioPlayerBar').classList.remove('hidden');
        }
      } catch {}
    }

    renderExtractedCards(lecture);
    renderSummaryAndTopics(lecture);
    renderHighlightedTranscript(lecture);
    $('personalNotesInput').value = lecture.personalNotes || '';
  }

  function updateTaskProgress(list, fillId) {
    const fill = $(fillId);
    if (!fill) return;
    if (!list || list.length === 0) {
      fill.style.width = '0%';
      return;
    }
    const done = list.filter((x) => x.done).length;
    fill.style.width = `${Math.round((done / list.length) * 100)}%`;
  }

  function renderExtractedCards(lecture) {
    const hw = lecture.homework || [];
    const ind = lecture.independentWork || [];
    const imp = lecture.importantPoints || [];

    $('homeworkCount').textContent = String(hw.length);
    $('independentCount').textContent = String(ind.length);
    $('importantCount').textContent = String(imp.length);
    updateTaskProgress(hw, 'homeworkProgressFill');
    updateTaskProgress(ind, 'independentProgressFill');

    // Homework list
    const hwContainer = $('homeworkList');
    if (hw.length === 0) {
      hwContainer.innerHTML = `<div class="empty-extract">Bu darsda uyga vazifa aniqlanmadi.</div>`;
    } else {
      hwContainer.innerHTML = '';
      hw.forEach((item, idx) => {
        const row = document.createElement('label');
        row.className = `task-item${item.done ? ' done' : ''}`;
        row.innerHTML = `
          <input type="checkbox" class="task-checkbox" ${item.done ? 'checked' : ''} />
          <div class="task-body">
            <div class="task-title">${escapeHtml(item.text)}</div>
            ${
              item.deadline
                ? `<div class="task-meta"><span class="deadline-tag">⏳ Muddat: ${escapeHtml(item.deadline)}</span></div>`
                : ''
            }
          </div>
        `;
        row.querySelector('input').addEventListener('change', (e) => {
          lecture.homework[idx].done = e.target.checked;
          row.classList.toggle('done', e.target.checked);
          persistLecture(lecture);
          updateTaskProgress(lecture.homework, 'homeworkProgressFill');
          updateStudioStats();
        });
        hwContainer.appendChild(row);
      });
    }

    // Independent work list
    const indContainer = $('independentList');
    if (ind.length === 0) {
      indContainer.innerHTML = `<div class="empty-extract">Mustaqil ish topshirig‘i aniqlanmadi.</div>`;
    } else {
      indContainer.innerHTML = '';
      ind.forEach((item, idx) => {
        const row = document.createElement('label');
        row.className = `task-item${item.done ? ' done' : ''}`;
        row.innerHTML = `
          <input type="checkbox" class="task-checkbox" ${item.done ? 'checked' : ''} />
          <div class="task-body">
            <div class="task-title">${escapeHtml(item.text)}</div>
            <div class="task-meta">
              ${item.type ? `<span class="chip">${escapeHtml(item.type)}</span>` : ''}
              ${item.deadline ? `<span class="deadline-tag">⏳ ${escapeHtml(item.deadline)}</span>` : ''}
            </div>
          </div>
        `;
        row.querySelector('input').addEventListener('change', (e) => {
          lecture.independentWork[idx].done = e.target.checked;
          row.classList.toggle('done', e.target.checked);
          persistLecture(lecture);
          updateTaskProgress(lecture.independentWork, 'independentProgressFill');
          updateStudioStats();
        });
        indContainer.appendChild(row);
      });
    }

    // Important points list
    const impContainer = $('importantList');
    if (imp.length === 0) {
      impContainer.innerHTML = `<div class="empty-extract">Alohida muhim eslatma belgilanmadi.</div>`;
    } else {
      impContainer.innerHTML = '';
      imp.forEach((item) => {
        const box = document.createElement('div');
        box.className = 'important-item';
        box.innerHTML = `
          <span class="important-tag">${escapeHtml(item.category || 'Muhim joy')}</span>
          <div>${escapeHtml(item.text)}</div>
        `;
        impContainer.appendChild(box);
      });
    }
  }

  function renderSummaryAndTopics(lecture) {
    $('resSummaryText').textContent = lecture.summary || 'Xulosa mavjud emas.';
    const topicsEl = $('resTopicsList');
    const topics = lecture.topics || [];

    if (topics.length === 0) {
      topicsEl.innerHTML = `<div class="empty-extract">Mavzular ajratilmadi.</div>`;
      return;
    }

    topicsEl.innerHTML = '';
    topics.forEach((t) => {
      const card = document.createElement('div');
      card.className = 'topic-card';
      const bulletsHtml = (t.bullets || []).map((b) => `<li>${escapeHtml(b)}</li>`).join('');
      card.innerHTML = `
        <h5>${escapeHtml(t.title)}</h5>
        <ul>${bulletsHtml}</ul>
      `;
      topicsEl.appendChild(card);
    });
  }

  function escapeRegExp(str) {
    return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  // Iqtibosni matndan topadi (bo'shliqlar farqiga va katta/kichik harfga chidamli); band joylarni o'tkazib yuboradi
  function findQuoteRange(raw, quote, taken) {
    const q = String(quote || '').trim();
    if (q.length < 6) return null;
    const tryFind = (needle) => {
      const re = new RegExp(escapeRegExp(needle).replace(/\s+/g, '\\s+'), 'gi');
      let m;
      while ((m = re.exec(raw))) {
        if (!m[0].length) {
          re.lastIndex += 1;
          continue;
        }
        if (!taken[m.index]) return { start: m.index, end: m.index + m[0].length };
      }
      return null;
    };
    return tryFind(q) || (q.length > 40 ? tryFind(q.slice(0, 40)) : null);
  }

  function renderHighlightedTranscript(lecture) {
    const container = $('highlightedTranscript');
    const raw = lecture.transcript || '';
    const n = raw.length;
    if (!n) {
      container.innerHTML = '<span class="muted">Matn mavjud emas.</span>';
      return;
    }

    // Har bir belgi uchun: semantik rang (1=vazifa, 2=mustaqil ish, 3=muhim) va qidiruv belgisi
    const sem = new Uint8Array(n);
    const srch = new Uint8Array(n);

    const paint = (items, code) => {
      for (const item of items || []) {
        const range = findQuoteRange(raw, item.sourceQuote || item.text, sem);
        if (!range) continue;
        for (let i = range.start; i < range.end; i++) {
          if (!sem[i]) sem[i] = code;
        }
      }
    };
    paint(lecture.homework, 1);
    paint(lecture.independentWork, 2);
    paint(lecture.importantPoints, 3);

    const query = ($('transcriptSearchInput').value || '').trim();
    if (query.length >= 2) {
      const re = new RegExp(escapeRegExp(query), 'gi');
      let m;
      while ((m = re.exec(raw))) {
        if (!m[0].length) {
          re.lastIndex += 1;
          continue;
        }
        for (let i = m.index; i < m.index + m[0].length; i++) srch[i] = 1;
      }
    }

    const classes = ['', 'hl-homework', 'hl-independent', 'hl-important'];
    let html = '';
    let i = 0;
    while (i < n) {
      const s = sem[i];
      const q = srch[i];
      let j = i + 1;
      while (j < n && sem[j] === s && srch[j] === q) j++;
      const chunk = escapeHtml(raw.slice(i, j));
      if (!s && !q) {
        html += chunk;
      } else {
        const cls = [classes[s], q ? 'hl-search' : ''].filter(Boolean).join(' ');
        html += `<mark class="${cls}">${chunk}</mark>`;
      }
      i = j;
    }
    container.innerHTML = html;
  }

  // --- Faylga avtomatik saqlash ---
  function downloadBlob(blob, filename) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  }

  function lectureFileBase(lecture) {
    const d = new Date(lecture.createdAt || Date.now());
    const pad = (n) => String(n).padStart(2, '0');
    const stamp = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}_${pad(d.getHours())}${pad(d.getMinutes())}`;
    return `${stamp}_${slugify(lecture.subject || 'maruza')}`;
  }

  // Tanlangan papka va yozish ruxsati bo'lsa — papka "handle"ini qaytaradi
  async function getWritableSaveDir() {
    if (!window.showDirectoryPicker) return null;
    try {
      const handle = await Store.getDirHandle();
      if (!handle || !handle.queryPermission) return null;
      const perm = await handle.queryPermission({ mode: 'readwrite' });
      return perm === 'granted' ? handle : null;
    } catch {
      return null;
    }
  }

  async function writeFileToDir(dir, name, blob) {
    const fileHandle = await dir.getFileHandle(name, { create: true });
    const writable = await fileHandle.createWritable();
    await writable.write(blob);
    await writable.close();
  }

  // Natija: { mode: 'folder'|'download', folder?: string, audio?: boolean } yoki null
  async function autoSaveLecture(lecture, audioBlob) {
    if (!state.settings.autoSaveFile) return null;
    const base = lectureFileBase(lecture);
    const mdBlob = new Blob([buildMarkdownExport(lecture)], { type: 'text/markdown;charset=utf-8' });

    const dir = await getWritableSaveDir();
    if (dir) {
      try {
        await writeFileToDir(dir, `${base}.md`, mdBlob);
        let audioSaved = false;
        if (audioBlob) {
          try {
            await writeFileToDir(dir, `${base}.${audioExtFromMime(audioBlob.type, audioBlob.name)}`, audioBlob);
            audioSaved = true;
          } catch {}
        }
        return { mode: 'folder', folder: dir.name, audio: audioSaved };
      } catch {
        // papkaga yozib bo'lmadi — pastda oddiy yuklab olishga o'tamiz
      }
    }
    downloadBlob(mdBlob, `${base}.md`);
    return { mode: 'download' };
  }

  // Qayd yoki belgi o'zgarsa, papkadagi fayl ham yangilanadi (faqat papka tanlangan bo'lsa)
  let folderSyncTimer = null;
  function scheduleFolderSync(lecture) {
    if (!state.settings.autoSaveFile) return;
    clearTimeout(folderSyncTimer);
    folderSyncTimer = setTimeout(async () => {
      try {
        const dir = await getWritableSaveDir();
        if (!dir) return;
        const mdBlob = new Blob([buildMarkdownExport(lecture)], { type: 'text/markdown;charset=utf-8' });
        await writeFileToDir(dir, `${lectureFileBase(lecture)}.md`, mdBlob);
      } catch {}
    }, 1500);
  }

  async function refreshSaveFolderUi() {
    const supported = Boolean(window.showDirectoryPicker);
    const pickBtn = $('pickSaveFolderBtn');
    const clearBtn = $('clearSaveFolderBtn');
    const nameEl = $('saveFolderName');
    const noteEl = $('saveFolderNote');
    if (!pickBtn) return;
    pickBtn.classList.toggle('hidden', !supported);
    if (!supported) {
      clearBtn.classList.add('hidden');
      nameEl.textContent = '';
      noteEl.textContent =
        'Bu brauzer papka tanlashni qo‘llab-quvvatlamaydi (Chrome yoki Edge kerak): har bir dars .md fayl sifatida yuklab olinadi.';
      return;
    }
    let handle = null;
    try {
      handle = await Store.getDirHandle();
    } catch {}
    if (handle) {
      const ok = (await getWritableSaveDir()) !== null;
      nameEl.textContent = ok ? `📂 ${handle.name}` : `📂 ${handle.name} (ruxsat tugagan, qayta tanlang)`;
      clearBtn.classList.remove('hidden');
      noteEl.textContent = 'Darslar (matn va audio) shu papkaga jimgina saqlanadi, qaydlarni o‘zgartirsangiz fayl ham yangilanadi.';
    } else {
      nameEl.textContent = '';
      clearBtn.classList.add('hidden');
      noteEl.textContent =
        'Papka tanlamasangiz, har bir dars .md fayl sifatida yuklab olinadi (Yuklashlar papkasiga).';
    }
  }

  async function pickSaveFolder() {
    if (!window.showDirectoryPicker) return;
    try {
      const handle = await window.showDirectoryPicker({ mode: 'readwrite', id: 'maruza-ai-save' });
      await Store.saveDirHandle(handle);
      showToast(`📂 Papka tanlandi: ${handle.name}`);
    } catch (err) {
      if (!err || err.name !== 'AbortError') showToast('Papkani tanlab bo‘lmadi.');
    }
    refreshSaveFolderUi();
  }

  // --- Export Helpers ---
  function buildMarkdownExport(lecture) {
    const lines = [];
    lines.push(`# ${lecture.subject}`);
    if (lecture.teacher) lines.push(`**Ustoz:** ${lecture.teacher}`);
    lines.push(`**Dars turi:** ${lecture.lessonType} | **Sana:** ${new Date(lecture.createdAt).toLocaleString('uz-UZ')}`);
    lines.push('');

    lines.push('## 📝 Uyga vazifa');
    if ((lecture.homework || []).length === 0) {
      lines.push('- Belgilanmagan');
    } else {
      lecture.homework.forEach((h) => {
        lines.push(`- [${h.done ? 'x' : ' '}] ${h.text}${h.deadline ? ` *(Muddat: ${h.deadline})*` : ''}`);
      });
    }
    lines.push('');

    lines.push('## 🎓 Mustaqil ish');
    if ((lecture.independentWork || []).length === 0) {
      lines.push('- Belgilanmagan');
    } else {
      lecture.independentWork.forEach((w) => {
        lines.push(`- [${w.done ? 'x' : ' '}] **${w.type || 'Topshiriq'}:** ${w.text}${w.deadline ? ` *(Muddat: ${w.deadline})*` : ''}`);
      });
    }
    lines.push('');

    lines.push('## ⭐ Muhim joylar');
    if ((lecture.importantPoints || []).length === 0) {
      lines.push('- Belgilanmagan');
    } else {
      lecture.importantPoints.forEach((p) => {
        lines.push(`- **${p.category}:** ${p.text}`);
      });
    }
    lines.push('');

    lines.push('## 📌 Qisqa xulosa');
    lines.push(lecture.summary || '');
    lines.push('');

    lines.push('## 📄 To‘liq matn');
    lines.push(lecture.transcript || '');

    if (lecture.personalNotes && lecture.personalNotes.trim()) {
      lines.push('');
      lines.push('## ✏️ Shaxsiy qaydlar');
      lines.push(lecture.personalNotes.trim());
    }

    return lines.join('\n');
  }

  // --- Events ---
  function bindEvents() {
    // Sidebar mobile toggle
    $('sidebarToggleBtn').addEventListener('click', () => {
      $('sidebar').classList.toggle('open');
      $('sidebarBackdrop').classList.toggle('hidden');
    });
    $('sidebarBackdrop').addEventListener('click', closeMobileSidebar);

    // Theme toggle
    $('themeToggleBtn').addEventListener('click', () => {
      const next = state.settings.theme === 'dark' ? 'light' : 'dark';
      state.settings = Store.saveSettings({ ...state.settings, theme: next });
      applyTheme(next);
    });

    // Settings Modal
    const openSettings = () => {
      syncSettingsForm();
      $('settingsModal').classList.remove('hidden');
    };
    $('settingsBtn').addEventListener('click', openSettings);
    $('modeBadgeBtn').addEventListener('click', openSettings);
    $('closeSettingsBtn').addEventListener('click', () => $('settingsModal').classList.add('hidden'));
    $('settingsModal').addEventListener('click', (e) => {
      if (e.target === $('settingsModal')) $('settingsModal').classList.add('hidden');
    });

    $('saveSettingsBtn').addEventListener('click', () => {
      state.settings = Store.saveSettings({
        ...state.settings,
        geminiApiKey: cleanApiKey($('geminiKeyInput').value),
        geminiModel: $('geminiModelSelect').value.trim() || 'gemini-flash-latest',
        speechLang: $('speechLangSelect').value,
        autoSaveFile: $('autoSaveFileCheckbox').checked,
      });
      updateModeBadge();
      checkSpeechSupport();
      $('settingsModal').classList.add('hidden');
      showToast('Sozlamalar saqlandi');
    });

    $('testKeyBtn').addEventListener('click', async () => {
      const btn = $('testKeyBtn');
      const result = $('keyTestResult');
      const key = cleanApiKey($('geminiKeyInput').value);
      $('geminiKeyInput').value = key;
      if (!key) {
        result.textContent = '⚠️ Avval kalitni kiriting.';
        return;
      }
      btn.disabled = true;
      result.textContent = 'Tekshirilmoqda...';
      try {
        const models = await Analyzer.listModels(key);
        if (!models.length) {
          result.textContent = '⚠️ Kalit qabul qilindi, lekin mos model topilmadi.';
          return;
        }
        $('geminiModelList').innerHTML = models.map((m) => `<option value="${escapeHtml(m)}"></option>`).join('');

        const current = $('geminiModelSelect').value.trim();
        let note = '';
        if (!models.includes(current) && current !== 'gemini-flash-latest' && current !== 'gemini-pro-latest') {
          const best = Analyzer.pickBestModel(models);
          $('geminiModelSelect').value = best;
          note = ` "${current || '—'}" modeli mavjud emas, "${best}" tanlandi.`;
        }
        result.textContent = `✅ Kalit to‘g‘ri. ${models.length} ta model mavjud.${note} Saqlashni unutmang.`;
      } catch (err) {
        result.textContent = `❌ ${err.message || 'Kalit ishlamadi'}`;
      } finally {
        btn.disabled = false;
      }
    });

    $('pickSaveFolderBtn').addEventListener('click', pickSaveFolder);
    $('clearSaveFolderBtn').addEventListener('click', async () => {
      await Store.clearDirHandle();
      refreshSaveFolderUi();
      showToast('Papka olib tashlandi');
    });

    $('clearApiKeyBtn').addEventListener('click', () => {
      $('geminiKeyInput').value = '';
      state.settings = Store.saveSettings({ ...state.settings, geminiApiKey: '' });
      updateModeBadge();
      checkSpeechSupport();
      showToast("API kaliti o‘chirildi");
    });

    // New lecture
    $('newLectureBtn').addEventListener('click', async () => {
      if (state.isRecording) {
        const ok = window.confirm(
          'Hozir yozuv davom etmoqda. Yangi darsni boshlasangiz, joriy yozuv va matn o‘chib ketadi. Davom etasizmi?'
        );
        if (!ok) return;
        await stopRecordingAndGetBlob();
        if (state.recSessionId) {
          Store.clearRecSession(state.recSessionId).catch(() => {});
          state.recSessionId = null;
        }
        resetStudioInputs();
      }
      state.activeLectureId = null;
      renderHistory();
      showView('studio');
      closeMobileSidebar();
    });

    // Demo buttons (har doim lokal tahlil; takror bosilsa mavjud demo ochiladi)
    const loadDemo = async () => {
      closeMobileSidebar();
      const existingDemo = state.lectures.find((l) => l.id === DEMO_LECTURE_ID);
      if (existingDemo) {
        await openLecture(existingDemo.id);
        return;
      }
      const demo = Analyzer.getDemoLectureInput();
      await runAnalysisPipeline({
        audioBlob: null,
        text: demo.text,
        durationSeconds: demo.durationSeconds,
        subject: demo.subject,
        teacher: demo.teacher,
        lessonType: demo.lessonType,
        fixedId: DEMO_LECTURE_ID,
        forceLocal: true,
      });
    };
    $('demoQuickBtn').addEventListener('click', loadDemo);
    $('loadDemoSidebarBtn').addEventListener('click', loadDemo);

    // Recorder buttons
    $('startRecBtn').addEventListener('click', startRecording);
    $('pauseRecBtn').addEventListener('click', togglePauseRecording);
    $('finishRecBtn').addEventListener('click', finishLessonAndAnalyze);

    // File upload
    $('audioFileInput').addEventListener('change', (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      if (file.type && !/^(audio|video)\//.test(file.type)) {
        showToast('Faqat audio fayl yuklang (mp3, wav, m4a, ogg, webm ...).');
        e.target.value = '';
        return;
      }
      state.uploadedAudioFile = file;
      $('uploadedFileName').textContent = file.name;
      $('uploadedFileSize').textContent = `(${(file.size / (1024 * 1024)).toFixed(2)} MB)`;
      $('uploadedFileInfo').classList.remove('hidden');
    });

    $('clearUploadBtn').addEventListener('click', () => {
      state.uploadedAudioFile = null;
      $('audioFileInput').value = '';
      $('uploadedFileInfo').classList.add('hidden');
    });

    $('analyzeUploadedBtn').addEventListener('click', async () => {
      if (!state.uploadedAudioFile) return;
      const file = state.uploadedAudioFile;
      const duration = await getAudioDuration(file);
      await runAnalysisPipeline({
        audioBlob: file,
        text: $('liveTranscriptInput').value.trim(),
        durationSeconds: duration,
        subject: $('subjectInput').value.trim() || file.name.replace(/\.[^.]+$/, ''),
        teacher: $('teacherInput').value.trim(),
        lessonType: $('lessonTypeSelect').value,
      });
    });

    // Draft text controls
    $('liveTranscriptInput').addEventListener('input', () => {
      state.committedTranscript = $('liveTranscriptInput').value;
      updateWordCount();
    });

    $('clearDraftBtn').addEventListener('click', () => {
      $('liveTranscriptInput').value = '';
      state.committedTranscript = '';
      state.sessionFinalTranscript = '';
      state.interimTranscript = '';
      updateWordCount();
      if (state.liveMode !== 'gemini' && state.isRecording && !state.isPaused) {
        stopSpeechRecognition();
        startSpeechRecognition();
      }
    });

    $('analyzeTextBtn').addEventListener('click', async () => {
      const text = $('liveTranscriptInput').value.trim();
      if (!text) {
        showToast("Avval matn kiriting yoki ma'ruzani yozib oling.");
        return;
      }
      await runAnalysisPipeline({
        audioBlob: state.recordedBlob,
        text,
        durationSeconds: state.elapsedSeconds,
        subject: $('subjectInput').value.trim(),
        teacher: $('teacherInput').value.trim(),
        lessonType: $('lessonTypeSelect').value,
      });
    });

    // History search
    $('historySearchInput').addEventListener('input', renderHistory);

    // Tabs
    document.querySelectorAll('.tab-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('.tab-btn').forEach((b) => {
          b.classList.remove('active');
          b.setAttribute('aria-selected', 'false');
        });
        document.querySelectorAll('.tab-panel').forEach((p) => p.classList.add('hidden'));
        btn.classList.add('active');
        btn.setAttribute('aria-selected', 'true');
        $(btn.dataset.tab).classList.remove('hidden');
      });
    });

    // Transcript search
    $('transcriptSearchInput').addEventListener('input', () => {
      const lec = state.lectures.find((l) => l.id === state.activeLectureId);
      if (lec) renderHighlightedTranscript(lec);
    });

    // Personal notes auto-save
    $('personalNotesInput').addEventListener('input', () => {
      const lec = state.lectures.find((l) => l.id === state.activeLectureId);
      if (!lec) return;
      lec.personalNotes = $('personalNotesInput').value;
      persistLecture(lec);
    });

    // Export actions
    $('copyTelegramBtn').addEventListener('click', async () => {
      const lec = state.lectures.find((l) => l.id === state.activeLectureId);
      if (!lec) return;
      const md = buildMarkdownExport(lec);
      try {
        await navigator.clipboard.writeText(md);
        showToast("Konspekt va vazifalar nusxalandi!");
      } catch {
        showToast("Nusxalash imkoni bo‘lmadi");
      }
    });

    $('downloadMdBtn').addEventListener('click', () => {
      const lec = state.lectures.find((l) => l.id === state.activeLectureId);
      if (!lec) return;
      const md = buildMarkdownExport(lec);
      downloadBlob(new Blob([md], { type: 'text/markdown;charset=utf-8' }), `${slugify(lec.subject)}.md`);
    });

    $('printBtn').addEventListener('click', () => window.print());

    $('reanalyzeBtn').addEventListener('click', async () => {
      const lec = state.lectures.find((l) => l.id === state.activeLectureId);
      if (!lec) return;
      let audioBlob = null;
      if (lec.hasAudio) {
        try {
          audioBlob = await Store.getAudioBlob(lec.id);
        } catch {}
      }
      await runAnalysisPipeline({
        existingId: lec.id,
        audioBlob,
        text: lec.transcript,
        durationSeconds: lec.durationSeconds,
        subject: lec.subject,
        teacher: lec.teacher,
        lessonType: lec.lessonType,
      });
    });
  }

  // Oldingi sessiyada tugallanmay qolgan yozuvni topib, tiklashni taklif qiladi
  async function checkRecoverableRecording() {
    try {
      const sessions = (await Store.listRecSessions()).filter((s) => s.id !== state.recSessionId);
      if (!sessions.length) return;
      sessions.sort((a, b) => ((b.meta && b.meta.startedAt) || 0) - ((a.meta && a.meta.startedAt) || 0));
      const [latest, ...older] = sessions;
      for (const old of older) await Store.clearRecSession(old.id);

      if (latest.chunks < 5) {
        await Store.clearRecSession(latest.id);
        return;
      }
      const minutes = Math.max(1, Math.round(latest.chunks / 60));
      const when = latest.meta && latest.meta.startedAt ? new Date(latest.meta.startedAt).toLocaleString('uz-UZ') : '';
      const ok = window.confirm(
        `Tugallanmagan yozuv topildi (taxminan ${minutes} daqiqa${when ? ', ' + when : ''}). Uni tiklab, tahlil qilasizmi?`
      );
      if (!ok) {
        await Store.clearRecSession(latest.id);
        return;
      }
      const loaded = await Store.loadRecSession(latest.id);
      if (!loaded) {
        showToast('Yozuvni tiklab bo‘lmadi.');
        await Store.clearRecSession(latest.id);
        return;
      }
      const ext = audioExtFromMime(loaded.blob.type);
      const file = new File([loaded.blob], `tiklangan-yozuv.${ext}`, { type: loaded.blob.type });
      state.uploadedAudioFile = file;
      state.recoveredSessionId = latest.id;
      state.recoveredFile = file;
      if (loaded.meta) {
        if (loaded.meta.subject) $('subjectInput').value = loaded.meta.subject;
        if (loaded.meta.teacher) $('teacherInput').value = loaded.meta.teacher;
      }
      $('uploadedFileName').textContent = file.name;
      $('uploadedFileSize').textContent = `(${(file.size / (1024 * 1024)).toFixed(2)} MB)`;
      $('uploadedFileInfo').classList.remove('hidden');
      showToast('Yozuv tiklandi. "Tahlil qilish" tugmasini bosing.');
    } catch {
      // IndexedDB mavjud emas yoki ochilmadi — jim o'tkazib yuboramiz
    }
  }

  function bindExtraEvents() {
    // Mikrofon sezgirligi slayderi (yozuv paytida ham darhol ishlaydi)
    const slider = $('micGainSlider');
    if (slider) {
      slider.addEventListener('input', (e) => {
        const val = Math.min(MIC_GAIN_MAX, Math.max(MIC_GAIN_MIN, Number(e.target.value) || MIC_GAIN_DEFAULT));
        state.settings.micGain = val;
        $('micGainValue').textContent = formatGainLabel(val);
        applyMicGainLive(val);
      });
      slider.addEventListener('change', () => {
        state.settings = Store.saveSettings({ ...state.settings, micGain: getMicGain() });
      });
    }

    // Esc bilan sozlamalar oynasini yopish
    document.addEventListener('keydown', (e) => {
      const modal = $('settingsModal');
      if (e.key === 'Escape' && modal && !modal.classList.contains('hidden')) {
        modal.classList.add('hidden');
      }
    });

    // Yozuv paytida sahifani tasodifan yopishdan himoya
    window.addEventListener('beforeunload', (e) => {
      if (state.isRecording) {
        e.preventDefault();
        e.returnValue = '';
      }
    });

    // Sahifa qaytib ko'ringanda ekranni uyg'oq ushlab turishni tiklash
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && state.isRecording && !state.isPaused) {
        requestWakeLock();
      }
    });
  }

  function updateWordCount() {
    const text = $('liveTranscriptInput').value.trim();
    const count = text ? text.split(/\s+/).length : 0;
    $('wordCountText').textContent = `${count} ta so‘z`;
  }

  function escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#039;');
  }

  function slugify(str) {
    return String(str || 'maruza')
      .toLowerCase()
      .replace(/[^a-z0-9\u0400-\u04ff]+/gi, '-')
      .replace(/^-+|-+$/g, '') || 'maruza';
  }

  document.addEventListener('DOMContentLoaded', init);
})();