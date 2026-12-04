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
  const DB_VERSION = 1;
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