(function () {
  'use strict';

  const Storage = window.MaruzaStorage;
  const Analyzer = window.MaruzaAnalyzer;

  const $ = (id) => document.getElementById(id);

  const state = {
    settings: Storage.loadSettings(),
    lectures: Storage.loadLectures(),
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

    // Audio visualizer & sensitivity boost
    audioCtx: null,
    analyser: null,
    gainNode: null,
    processedNode: null,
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
    checkSpeechSupport();
    updateWordCount();
    drawIdleWaveform();
  }

  function formatGainLabel(val) {
    const num = Number(val) || 2.2;
    if (num <= 1.3) return `${num.toFixed(1)}x • Yaqin`;
    if (num >= 3.2) return `${num.toFixed(1)}x • Uzoq masofa`;
    return `${num.toFixed(1)}x • Auditoriya`;
  }

  function syncMicGainUi() {
    const val = Number(state.settings.micGain) || 2.2;
    const slider = $('micGainSlider');
    const label = $('micGainValue');
    if (slider) slider.value = String(val);
    if (label) label.textContent = formatGainLabel(val);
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

  function syncSettingsForm() {
    $('geminiKeyInput').value = state.settings.geminiApiKey || '';
    $('geminiModelSelect').value = state.settings.geminiModel || 'gemini-2.5-flash';
    $('speechLangSelect').value = state.settings.speechLang || 'uz-UZ';
  }

  function showToast(message) {
    const toast = $('toast');
    toast.textContent = message;
    toast.classList.remove('hidden');
    clearTimeout(showToast._timer);
    showToast._timer = setTimeout(() => {
      toast.classList.add('hidden');
    }, 3200);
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
        "✨ Gemini AI jonli rejimi faol: nutq har 10 soniyada AI orqali toza yoziladi va dars tugagach to‘liq audio qayta tahlil qilinadi.";
      note.classList.remove('hidden');
      return;
    }

    if (!hasSpeech) {
      note.textContent =
        "Sizning brauzeringizda jonli nutqni matnga o‘girish (Web Speech API) qo‘llab-quvvatlanmaydi. Audio baribir yozib olinadi — Sozlamalarda Gemini API kalitini kiritsangiz, AI matnga aylantiradi.";
      note.classList.remove('hidden');
    } else {
      note.textContent =
        "ℹ️ Lokal rejim (kalitsiz): Brauzerning o‘rnatilgan nutq tanigichi faqat toza nutq uchun ishlaydi — musiqa yoki shovqinda xato so‘z/raqamlar chiqishi mumkin. Eng aniq natija uchun ⚙ Sozlamalarda Gemini API kalitini kiriting.";
      note.classList.remove('hidden');
    }
  }

  function cleanSpeechText(raw) {
    let text = String(raw || '').trim();
    if (!text) return '';
    // Separate letters and glued long numbers (e.g. "dan30224030224" -> "dan 30224030224")
    text = text.replace(/([a-zA-Zа-яА-ЯёЁўқғҳЎҚҒҲ‘’'])(\d{4,})/g, '$1 $2');
    text = text.replace(/(\d{4,})([a-zA-Zа-яА-ЯёЁўқғҳЎҚҒҲ‘’'])/g, '$1 $2');
    // Remove 6+ digit acoustic hallucination blocks emitted by browser Web Speech on music/noise
    text = text.replace(/\b\d{6,}\b/g, ' ');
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
        if (typeof alt.confidence === 'number' && alt.confidence > 0 && alt.confidence < 0.15) {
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
  function downsampleTo16k(float32Array, inputSampleRate) {
    if (inputSampleRate === 16000) return float32Array;
    const ratio = inputSampleRate / 16000;
    const newLength = Math.floor(float32Array.length / ratio);
    const result = new Float32Array(newLength);
    for (let i = 0; i < newLength; i++) {
      result[i] = float32Array[Math.floor(i * ratio)];
    }
    return result;
  }

  function encodeWav16k(chunks, totalSamples) {
    // Smart speech peak normalization so faint distant speech stays clear
    let peak = 0;
    for (const chunk of chunks) {
      for (let i = 0; i < chunk.length; i++) {
        const a = Math.abs(chunk[i]);
        if (a > peak) peak = a;
      }
    }
    const normScale = peak > 0.012 && peak < 0.72 ? Math.min(3.8, 0.78 / peak) : 1;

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

  function startLiveAiChunker() {
    if (!state.audioCtx || !state.mediaStream || !hasGeminiKey()) return;

    state.pcmChunks = [];
    state.pcmSampleCount = 0;
    state.liveAiRunId += 1;
    const runId = state.liveAiRunId;
    const TARGET_SAMPLES = 16000 * 10; // 10 seconds at 16kHz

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

      if (state.pcmSampleCount >= TARGET_SAMPLES) {
        const drainedChunks = state.pcmChunks;
        const drainedSamples = state.pcmSampleCount;
        state.pcmChunks = [];
        state.pcmSampleCount = 0;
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

  function enqueueLiveAiChunk(chunks, sampleCount, runId) {
    if (computeRms(chunks) < 0.0022) return;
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
          setSpeechStatusBadge(`⚠️ AI xatosi: ${err.message.slice(0, 32)}`, true);
        }
      }
    });
  }

  function stopLiveAiChunker() {
    state.liveAiRunId += 1;
    state.pcmChunks = [];
    state.pcmSampleCount = 0;
    if (state.pcmProcessor) {
      try {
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

  function startWaveform(stream) {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;

    state.audioCtx = new AudioCtx();
    const source = state.audioCtx.createMediaStreamSource(stream);
    state.analyser = state.audioCtx.createAnalyser();
    state.analyser.fftSize = 128;
    source.connect(state.analyser);

    const canvas = $('waveformCanvas');
    const ctx = canvas.getContext('2d');
    const bufferLength = state.analyser.frequencyBinCount;
    const dataArray = new Uint8Array(bufferLength);

    $('waveformPlaceholder').classList.add('hidden');

    const render = () => {
      state.rafId = requestAnimationFrame(render);
      state.analyser.getByteFrequencyData(dataArray);
      ctx.clearRect(0, 0, canvas.width, canvas.height);

      let sum = 0;
      for (let i = 0; i < bufferLength; i++) sum += dataArray[i];
      const avgLevel = state.isPaused ? 0 : Math.min(1, sum / (bufferLength * 140));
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
        ctx.roundRect(x, y, Math.max(3, barWidth - 3), barHeight, 3);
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
    if (state.audioCtx) {
      state.audioCtx.close().catch(() => {});
      state.audioCtx = null;
    }
    const halo = $('micHalo');
    if (halo) halo.style.setProperty('--mic-level', '0');
    $('waveformPlaceholder').classList.remove('hidden');
    drawIdleWaveform();
  }

  function pickSupportedMimeType() {
    const candidates = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg'];
    for (const type of candidates) {
      if (window.MediaRecorder && MediaRecorder.isTypeSupported(type)) {
        return type;
      }
    }
    return '';
  }

  async function startRecording() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      showToast("Bu brauzerda mikrofon yozish qo‘llab-quvvatlanmaydi.");
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });

      state.mediaStream = stream;
      state.audioChunks = [];
      state.recordedBlob = null;
      state.elapsedSeconds = 0;
      state.isRecording = true;
      state.isPaused = false;

      const mimeType = pickSupportedMimeType();
      const recorder = mimeType
        ? new MediaRecorder(stream, { mimeType })
        : new MediaRecorder(stream);

      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) {
          state.audioChunks.push(ev.data);
        }
      };

      recorder.start(1000);
      state.mediaRecorder = recorder;

      startWaveform(stream);
      if (hasGeminiKey()) {
        startLiveAiChunker();
      } else {
        startSpeechRecognition();
      }

      $('recTimer').textContent = '00:00:00';
      state.timerInterval = setInterval(() => {
        if (!state.isPaused) {
          state.elapsedSeconds += 1;
          $('recTimer').textContent = formatTime(state.elapsedSeconds);
        }
      }, 1000);

      updateRecorderUi();
      showToast("Ma'ruza tinglanmoqda...");
    } catch (err) {
      showToast(`Mikrofonga ruxsat berilmadi: ${err.message}`);
    }
  }

  function togglePauseRecording() {
    if (!state.isRecording || !state.mediaRecorder) return;

    if (!state.isPaused) {
      state.isPaused = true;
      if (state.mediaRecorder.state === 'recording') {
        state.mediaRecorder.pause();
      }
      if (hasGeminiKey()) {
        setSpeechStatusBadge('⏸ Pauzada', true);
      } else {
        stopSpeechRecognition();
      }
    } else {
      state.isPaused = false;
      if (state.mediaRecorder.state === 'paused') {
        state.mediaRecorder.resume();
      }
      if (hasGeminiKey()) {
        setSpeechStatusBadge('✨ Gemini AI jonli yozmoqda', true);
      } else {
        startSpeechRecognition();
      }
    }
    updateRecorderUi();
  }

  function stopRecordingAndGetBlob() {
    return new Promise((resolve) => {
      clearInterval(state.timerInterval);
      state.timerInterval = null;
      stopLiveAiChunker();
      stopSpeechRecognition();
      stopWaveform();

      const recorder = state.mediaRecorder;
      const stream = state.mediaStream;
      state.isRecording = false;
      state.isPaused = false;
      state.mediaRecorder = null;
      state.mediaStream = null;
      updateRecorderUi();

      if (!recorder || recorder.state === 'inactive') {
        if (stream) stream.getTracks().forEach((t) => t.stop());
        resolve(null);
        return;
      }

      recorder.onstop = () => {
        const mimeType = recorder.mimeType || 'audio/webm';
        const blob = new Blob(state.audioChunks, { type: mimeType });
        state.recordedBlob = blob;
        if (stream) stream.getTracks().forEach((t) => t.stop());
        resolve(blob);
      };

      try {
        recorder.stop();
      } catch {
        if (stream) stream.getTracks().forEach((t) => t.stop());
        resolve(null);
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
  async function finishLessonAndAnalyze() {
    const durationSeconds = state.elapsedSeconds;
    const audioBlob = await stopRecordingAndGetBlob();
    const draftText = $('liveTranscriptInput').value.trim();

    if (!audioBlob && !draftText) {
      showToast("Hech qanday audio yoki matn yozilmadi.");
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

  async function runAnalysisPipeline({ audioBlob, text, durationSeconds, subject, teacher, lessonType }) {
    const finalSubject = subject || `Ma'ruza (${new Date().toLocaleDateString('uz-UZ')})`;
    const apiKey = (state.settings.geminiApiKey || '').trim();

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
            "Audio yuklandi, lekin Gemini API kaliti kiritilmagan va jonli matn bo‘sh. Sozlamalarda Gemini API kalitini kiriting yoki matn yozing."
          );
        }
        analysis = Analyzer.analyzeLocally(text);
      }

      const lecture = {
        id: `lec_${Date.now()}`,
        createdAt: new Date().toISOString(),
        subject: finalSubject,
        teacher: teacher || '',
        lessonType: lessonType || "Ma'ruza",
        durationSeconds: durationSeconds || 0,
        hasAudio: Boolean(audioBlob),
        personalNotes: '',
        ...analysis,
      };

      if (audioBlob) {
        try {
          await Storage.saveAudioBlob(lecture.id, audioBlob);
        } catch {}
      }

      state.lectures = Storage.upsertLecture(lecture);
      state.activeLectureId = lecture.id;
      renderHistory();
      await openLecture(lecture.id);
      showToast("Ma'ruza muvaffaqiyatli tahlil qilindi!");
    } catch (err) {
      showView('studio');
      showToast(err.message || 'Tahlil qilishda xatolik yuz berdi');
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

      list.appendChild(item);
    }
  }

  function deleteLectureById(id) {
    state.lectures = Storage.deleteLecture(id);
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
        const blob = await Storage.getAudioBlob(lecture.id);
        if (blob) {
          const url = URL.createObjectURL(blob);
          state.activeAudioUrl = url;
          $('resultAudioPlayer').src = url;
          $('downloadAudioLink').href = url;
          const ext = (blob.type || '').includes('mp4') ? 'm4a' : 'webm';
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
          Storage.upsertLecture(lecture);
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
          Storage.upsertLecture(lecture);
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

  function renderHighlightedTranscript(lecture) {
    const raw = lecture.transcript || '';
    const search = $('transcriptSearchInput').value.trim();

    if (!raw) {
      $('highlightedTranscript').textContent = "Matn mavjud emas.";
      return;
    }

    // Collect highlight ranges
    const markers = [];
    const addQuotes = (arr, cls) => {
      (arr || []).forEach((item) => {
        const q = (item.sourceQuote || item.text || '').trim();
        if (q.length < 6) return;
        const idx = raw.toLowerCase().indexOf(q.toLowerCase());
        if (idx >= 0) {
          markers.push({ start: idx, end: idx + q.length, cls });
        }
      });
    };

    addQuotes(lecture.homework, 'hl-homework');
    addQuotes(lecture.independentWork, 'hl-independent');
    addQuotes(lecture.importantPoints, 'hl-important');

    if (search.length >= 2) {
      const lower = raw.toLowerCase();
      const sLower = search.toLowerCase();
      let pos = 0;
      while (true) {
        const found = lower.indexOf(sLower, pos);
        if (found < 0) break;
        markers.push({ start: found, end: found + search.length, cls: 'hl-search' });
        pos = found + search.length;
      }
    }

    // Sort & merge non-overlapping ranges (prioritize search over semantic highlights)
    markers.sort((a, b) => a.start - b.start || (a.cls === 'hl-search' ? -1 : 1));
    const clean = [];
    let cursor = 0;
    for (const m of markers) {
      if (m.start < cursor) continue;
      clean.push(m);
      cursor = m.end;
    }

    let html = '';
    let idx = 0;
    for (const m of clean) {
      if (m.start > idx) {
        html += escapeHtml(raw.slice(idx, m.start));
      }
      html += `<mark class="${m.cls}">${escapeHtml(raw.slice(m.start, m.end))}</mark>`;
      idx = m.end;
    }
    if (idx < raw.length) {
      html += escapeHtml(raw.slice(idx));
    }

    $('highlightedTranscript').innerHTML = html;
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
      state.settings = Storage.saveSettings({ ...state.settings, theme: next });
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
      state.settings = Storage.saveSettings({
        ...state.settings,
        geminiApiKey: $('geminiKeyInput').value.trim(),
        geminiModel: $('geminiModelSelect').value,
        speechLang: $('speechLangSelect').value,
      });
      updateModeBadge();
      checkSpeechSupport();
      $('settingsModal').classList.add('hidden');
      showToast('Sozlamalar saqlandi');
    });

    $('clearApiKeyBtn').addEventListener('click', () => {
      $('geminiKeyInput').value = '';
      state.settings = Storage.saveSettings({ ...state.settings, geminiApiKey: '' });
      updateModeBadge();
      checkSpeechSupport();
      showToast("API kaliti o‘chirildi");
    });

    // New lecture
    $('newLectureBtn').addEventListener('click', async () => {
      if (state.isRecording) {
        await stopRecordingAndGetBlob();
      }
      state.activeLectureId = null;
      renderHistory();
      showView('studio');
      closeMobileSidebar();
    });

    // Demo buttons
    const loadDemo = async () => {
      const demo = Analyzer.getDemoLectureInput();
      $('subjectInput').value = demo.subject;
      $('teacherInput').value = demo.teacher;
      $('lessonTypeSelect').value = demo.lessonType;
      $('liveTranscriptInput').value = demo.text;
      updateWordCount();
      closeMobileSidebar();
      await runAnalysisPipeline({
        audioBlob: null,
        text: demo.text,
        durationSeconds: demo.durationSeconds,
        subject: demo.subject,
        teacher: demo.teacher,
        lessonType: demo.lessonType,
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
      await runAnalysisPipeline({
        audioBlob: file,
        text: $('liveTranscriptInput').value.trim(),
        durationSeconds: 0,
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
      if (!hasGeminiKey() && state.isRecording && !state.isPaused) {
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
        document.querySelectorAll('.tab-btn').forEach((b) => b.classList.remove('active'));
        document.querySelectorAll('.tab-panel').forEach((p) => p.classList.add('hidden'));
        btn.classList.add('active');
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
      Storage.upsertLecture(lec);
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
      const blob = new Blob([md], { type: 'text/markdown;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${slugify(lec.subject)}.md`;
      a.click();
      URL.revokeObjectURL(url);
    });

    $('printBtn').addEventListener('click', () => window.print());

    $('reanalyzeBtn').addEventListener('click', async () => {
      const lec = state.lectures.find((l) => l.id === state.activeLectureId);
      if (!lec) return;
      let audioBlob = null;
      if (lec.hasAudio) {
        try {
          audioBlob = await Storage.getAudioBlob(lec.id);
        } catch {}
      }
      await runAnalysisPipeline({
        audioBlob,
        text: lec.transcript,
        durationSeconds: lec.durationSeconds,
        subject: lec.subject,
        teacher: lec.teacher,
        lessonType: lec.lessonType,
      });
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
