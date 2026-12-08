(function (global) {
  'use strict';

  const STORAGE_KEYS = {
    LECTURES: 'maruza_ai_lectures_v1',
    SETTINGS: 'maruza_ai_settings_v1',
  };

  const DEFAULT_SETTINGS = {
    geminiApiKey: '',
    geminiModel: 'gemini-flash-latest',
    speechLang: 'uz-UZ',
    theme: 'dark',
    micGain: 3.5,
    autoSaveFile: true,
  };

  const MIC_GAIN_MIN = 1;
  const MIC_GAIN_MAX = 8;

  function clampGain(value) {
    const num = Number(value);
    if (!Number.isFinite(num) || num <= 0) return DEFAULT_SETTINGS.micGain;
    return Math.min(MIC_GAIN_MAX, Math.max(MIC_GAIN_MIN, num));
  }

  function preferredTheme() {
    try {
      return window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
    } catch {
      return 'dark';
    }
  }

  const DB_NAME = 'maruza_ai_audio_db';
  const DB_VERSION = 2;
  const REC_STORE = 'rec_chunks';
  const AUDIO_STORE = 'audio_blobs';

  function loadSettings() {
    const defaults = { ...DEFAULT_SETTINGS, theme: preferredTheme() };
    try {
      const raw = localStorage.getItem(STORAGE_KEYS.SETTINGS);
      if (!raw) return defaults;
      const merged = { ...defaults, ...JSON.parse(raw) };
      // Eski standart qiymat (2.2) yangi, sezgirroq standartga almashtiriladi
      if (merged.micGain === 2.2) merged.micGain = DEFAULT_SETTINGS.micGain;
      // Eski standart model Google tomonidan o'chirilgan bo'lishi mumkin
      if (merged.geminiModel === 'gemini-2.5-flash') merged.geminiModel = DEFAULT_SETTINGS.geminiModel;
      merged.micGain = clampGain(merged.micGain);
      return merged;
    } catch {
      return defaults;
    }
  }

  function saveSettings(settings) {
    const merged = { ...DEFAULT_SETTINGS, ...settings };
    merged.micGain = clampGain(merged.micGain);
    try {
      localStorage.setItem(STORAGE_KEYS.SETTINGS, JSON.stringify(merged));
    } catch {}
    return merged;
  }

  function loadLectures() {
    try {
      const raw = localStorage.getItem(STORAGE_KEYS.LECTURES);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  function saveLectures(lectures) {
    try {
      localStorage.setItem(STORAGE_KEYS.LECTURES, JSON.stringify(lectures));
      return true;
    } catch {
      return false;
    }
  }

  function upsertLecture(lecture) {
    const lectures = loadLectures();
    const idx = lectures.findIndex((item) => item.id === lecture.id);
    if (idx >= 0) {
      lectures[idx] = lecture;
    } else {
      lectures.unshift(lecture);
    }
    const ok = saveLectures(lectures);
    // ok === false bo'lsa, brauzer xotirasi to'lgan va dars saqlanmagan
    return { lectures, ok };
  }

  function deleteLecture(id) {
    const lectures = loadLectures().filter((item) => item.id !== id);
    saveLectures(lectures);
    deleteAudioBlob(id).catch(() => {});
    return lectures;
  }

  function openAudioDb() {
    return new Promise((resolve, reject) => {
      if (!('indexedDB' in global)) {
        reject(new Error('IndexedDB mavjud emas'));
        return;
      }
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(AUDIO_STORE)) {
          db.createObjectStore(AUDIO_STORE);
        }
        if (!db.objectStoreNames.contains(REC_STORE)) {
          db.createObjectStore(REC_STORE);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error || new Error('IndexedDB ochilmadi'));
    });
  }

  async function saveAudioBlob(lectureId, blob) {
    if (!blob) return;
    const db = await openAudioDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(AUDIO_STORE, 'readwrite');
      tx.objectStore(AUDIO_STORE).put(blob, lectureId);
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        reject(tx.error);
      };
    });
  }

  async function getAudioBlob(lectureId) {
    const db = await openAudioDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(AUDIO_STORE, 'readonly');
      const req = tx.objectStore(AUDIO_STORE).get(lectureId);
      req.onsuccess = () => {
        db.close();
        resolve(req.result || null);
      };
      req.onerror = () => {
        db.close();
        reject(req.error);
      };
    });
  }

  async function deleteAudioBlob(lectureId) {
    const db = await openAudioDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(AUDIO_STORE, 'readwrite');
      tx.objectStore(AUDIO_STORE).delete(lectureId);
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        reject(tx.error);
      };
    });
  }

  // ---------------------------------------------------------------
  // Yozuvni bo'laklab zaxiralash: brauzer/kompyuter qulasa ham yozuv tiklanadi
  // ---------------------------------------------------------------
  let recDbPromise = null;
  function getRecDb() {
    if (!recDbPromise) {
      recDbPromise = openAudioDb().catch((err) => {
        recDbPromise = null;
        throw err;
      });
    }
    return recDbPromise;
  }

  const recKey = (session, idx) => `${session}|${String(idx).padStart(7, '0')}`;
  const recMetaKey = (session) => `${session}|meta`;

  async function recPut(key, value) {
    const db = await getRecDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(REC_STORE, 'readwrite');
      tx.objectStore(REC_STORE).put(value, key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error('Zaxiralash to‘xtatildi'));
    });
  }

  async function recKeys() {
    const db = await getRecDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(REC_STORE, 'readonly');
      const req = tx.objectStore(REC_STORE).getAllKeys();
      req.onsuccess = () => resolve(req.result || []);
      req.onerror = () => reject(req.error);
    });
  }

  async function recGet(key) {
    const db = await getRecDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(REC_STORE, 'readonly');
      const req = tx.objectStore(REC_STORE).get(key);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => reject(req.error);
    });
  }

  async function startRecSession(session, meta) {
    await recPut(recMetaKey(session), { ...meta, startedAt: Date.now() });
  }

  function saveRecChunk(session, idx, blob) {
    return recPut(recKey(session, idx), blob);
  }

  async function listRecSessions() {
    const keys = await recKeys();
    const sessions = {};
    for (const key of keys) {
      const [id, part] = String(key).split('|');
      if (!sessions[id]) sessions[id] = { id, chunks: 0, meta: null };
      if (part === 'meta') sessions[id].meta = await recGet(key);
      else sessions[id].chunks += 1;
    }
    return Object.values(sessions).filter((s) => s.chunks > 0);
  }

  async function loadRecSession(session) {
    const keys = (await recKeys())
      .filter((k) => String(k).startsWith(session + '|') && !String(k).endsWith('|meta'))
      .sort();
    const meta = await recGet(recMetaKey(session));
    const parts = [];
    for (const key of keys) {
      const part = await recGet(key);
      if (part) parts.push(part);
    }
    if (!parts.length) return null;
    const type = (meta && meta.mime) || (parts[0] && parts[0].type) || 'audio/webm';
    return { blob: new Blob(parts, { type }), meta };
  }

  async function clearRecSession(session) {
    const db = await getRecDb();
    const keys = (await recKeys()).filter((k) => String(k).startsWith(session + '|'));
    if (!keys.length) return;
    return new Promise((resolve, reject) => {
      const tx = db.transaction(REC_STORE, 'readwrite');
      const store = tx.objectStore(REC_STORE);
      keys.forEach((k) => store.delete(k));
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  // Avtomatik saqlash papkasi (File System Access API "handle"i) IndexedDB'da saqlanadi
  const DIR_HANDLE_KEY = '__autosave_dir__';

  async function saveDirHandle(handle) {
    const db = await openAudioDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(AUDIO_STORE, 'readwrite');
      tx.objectStore(AUDIO_STORE).put(handle, DIR_HANDLE_KEY);
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        reject(tx.error);
      };
    });
  }

  async function getDirHandle() {
    try {
      return await getAudioBlob(DIR_HANDLE_KEY);
    } catch {
      return null;
    }
  }

  async function clearDirHandle() {
    try {
      await deleteAudioBlob(DIR_HANDLE_KEY);
    } catch {}
  }

  // Brauzer xotirani o'z-o'zidan tozalab yubormasligi uchun doimiy saqlashni so'raydi
  async function requestPersistence() {
    try {
      if (navigator.storage && navigator.storage.persist) {
        return await navigator.storage.persist();
      }
    } catch {}
    return false;
  }

  global.MaruzaStorage = {
    requestPersistence,
    saveDirHandle,
    getDirHandle,
    clearDirHandle,
    startRecSession,
    saveRecChunk,
    listRecSessions,
    loadRecSession,
    clearRecSession,
    loadSettings,
    saveSettings,
    loadLectures,
    upsertLecture,
    deleteLecture,
    saveAudioBlob,
    getAudioBlob,
    deleteAudioBlob,
  };
})(window);