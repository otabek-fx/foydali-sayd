(function (global) {
  'use strict';

  const STORAGE_KEYS = {
    LECTURES: 'maruza_ai_lectures_v1',
    SETTINGS: 'maruza_ai_settings_v1',
  };

  const DEFAULT_SETTINGS = {
    geminiApiKey: '',
    geminiModel: 'gemini-2.5-flash',
    speechLang: 'uz-UZ',
    theme: 'dark',
    micGain: 2.2,
  };

  const DB_NAME = 'maruza_ai_audio_db';
  const DB_VERSION = 1;
  const AUDIO_STORE = 'audio_blobs';

  function loadSettings() {
    try {
      const raw = localStorage.getItem(STORAGE_KEYS.SETTINGS);
      if (!raw) return { ...DEFAULT_SETTINGS };
      return { ...DEFAULT_SETTINGS, ...JSON.parse(raw) };
    } catch {
      return { ...DEFAULT_SETTINGS };
    }
  }

  function saveSettings(settings) {
    try {
      const merged = { ...DEFAULT_SETTINGS, ...settings };
      localStorage.setItem(STORAGE_KEYS.SETTINGS, JSON.stringify(merged));
      return merged;
    } catch {
      return settings;
    }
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
    saveLectures(lectures);
    return lectures;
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

  global.MaruzaStorage = {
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
