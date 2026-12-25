import type {
  AspectSettings,
  AudioTrackItem,
  BlendStyle,
  ClipInfo,
  ClipSegment,
  ColorSettings,
  EngineMode,
  FlowQuality,
  OutputFpsOption,
  OverlayItem,
  SourceFpsOption,
} from '../types';

const DB_NAME = 'smooth_editing_crxz_draft_v1';
const DB_VERSION = 1;
const STORE_META = 'meta';
const STORE_BLOBS = 'blobs';
const DRAFT_KEY = 'current_project';
const MAX_BLOB_BYTES = 450 * 1024 * 1024; // 450 MB per file safety cap

export interface SavedClipMeta {
  id: string;
  name: string;
  duration: number;
  width: number;
  height: number;
  detectedFps: number;
  sourceFpsOverride: SourceFpsOption;
  hasAudio: boolean;
  blobKey: string;
}

export interface SavedOverlayMeta {
  id: string;
  name: string;
  duration: number;
  width: number;
  height: number;
  hasAudio: boolean;
  timelineStart: number;
  srcStart: number;
  srcEnd: number;
  x: number;
  y: number;
  scale: number;
  opacity: number;
  volume: number;
  muted: boolean;
  blobKey: string;
}

export interface SavedAudioMeta {
  id: string;
  name: string;
  duration: number;
  timelineStart: number;
  srcStart: number;
  srcEnd: number;
  volume: number;
  muted: boolean;
  blobKey: string;
}

export interface SavedDraftMeta {
  savedAt: number;
  clip: SavedClipMeta;
  mediaSources: SavedClipMeta[];
  overlays: SavedOverlayMeta[];
  audioTracks: SavedAudioMeta[];
  segments: ClipSegment[];
  selectedSegmentId: string | null;
  impactMarkers: number[];
  outTime: number;
  engine: EngineMode;
  blendStyle: BlendStyle;
  flowQuality: FlowQuality;
  sourceFpsOverride: SourceFpsOption;
  outputFps: OutputFpsOption;
  aspect: AspectSettings;
  color: ColorSettings;
}

export interface RestoredDraftData {
  meta: SavedDraftMeta;
  clip: ClipInfo;
  mediaSources: Record<string, ClipInfo>;
  overlays: OverlayItem[];
  audioTracks: AudioTrackItem[];
}

function openDraftDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_META)) {
          db.createObjectStore(STORE_META);
        }
        if (!db.objectStoreNames.contains(STORE_BLOBS)) {
          db.createObjectStore(STORE_BLOBS);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

function txPut(db: IDBDatabase, storeName: string, key: string, value: unknown): Promise<boolean> {
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(storeName, 'readwrite');
      tx.objectStore(storeName).put(value, key);
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => resolve(false);
      tx.onabort = () => resolve(false);
    } catch {
      resolve(false);
    }
  });
}

function txGet<T>(db: IDBDatabase, storeName: string, key: string): Promise<T | null> {
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(storeName, 'readonly');
      const req = tx.objectStore(storeName).get(key);
      req.onsuccess = () => resolve((req.result as T | undefined) ?? null);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

function txGetAllKeys(db: IDBDatabase, storeName: string): Promise<string[]> {
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(storeName, 'readonly');
      const req = tx.objectStore(storeName).getAllKeys();
      req.onsuccess = () =>
        resolve((req.result ?? []).map((k) => String(k)));
      req.onerror = () => resolve([]);
    } catch {
      resolve([]);
    }
  });
}

function txDelete(db: IDBDatabase, storeName: string, key: string): Promise<void> {
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(storeName, 'readwrite');
      tx.objectStore(storeName).delete(key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    } catch {
      resolve();
    }
  });
}

function txClear(db: IDBDatabase, storeName: string): Promise<void> {
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(storeName, 'readwrite');
      tx.objectStore(storeName).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    } catch {
      resolve();
    }
  });
}

// Track which blob keys have already been persisted in this session so slider/keyframe edits only write tiny JSON!
const persistedBlobKeys = new Set<string>();

export async function saveDraftBlob(blobKey: string, fileOrBlob: Blob | undefined): Promise<boolean> {
  if (!fileOrBlob || fileOrBlob.size === 0 || fileOrBlob.size > MAX_BLOB_BYTES) return false;
  if (persistedBlobKeys.has(blobKey)) return true;
  const db = await openDraftDb();
  if (!db) return false;
  try {
    const ok = await txPut(db, STORE_BLOBS, blobKey, fileOrBlob);
    if (ok) persistedBlobKeys.add(blobKey);
    return ok;
  } finally {
    db.close();
  }
}

export async function saveDraftMeta(meta: SavedDraftMeta): Promise<boolean> {
  const db = await openDraftDb();
  if (!db) return false;
  try {
    return await txPut(db, STORE_META, DRAFT_KEY, meta);
  } finally {
    db.close();
  }
}

export async function pruneUnusedDraftBlobs(activeKeys: Set<string>): Promise<void> {
  const db = await openDraftDb();
  if (!db) return;
  try {
    const allKeys = await txGetAllKeys(db, STORE_BLOBS);
    for (const k of allKeys) {
      if (!activeKeys.has(k)) {
        await txDelete(db, STORE_BLOBS, k);
        persistedBlobKeys.delete(k);
      }
    }
  } finally {
    db.close();
  }
}

export async function loadDraftMetaSummary(): Promise<SavedDraftMeta | null> {
  const db = await openDraftDb();
  if (!db) return null;
  try {
    const meta = await txGet<SavedDraftMeta>(db, STORE_META, DRAFT_KEY);
    if (!meta || !meta.clip || !Array.isArray(meta.segments) || meta.segments.length === 0) {
      return null;
    }
    const mainBlob = await txGet<Blob>(db, STORE_BLOBS, meta.clip.blobKey);
    if (!mainBlob || mainBlob.size === 0) return null;
    return meta;
  } finally {
    db.close();
  }
}

export async function restoreDraftFull(): Promise<RestoredDraftData | null> {
  const db = await openDraftDb();
  if (!db) return null;
  try {
    const meta = await txGet<SavedDraftMeta>(db, STORE_META, DRAFT_KEY);
    if (!meta || !meta.clip) return null;

    const mainBlob = await txGet<Blob>(db, STORE_BLOBS, meta.clip.blobKey);
    if (!mainBlob || mainBlob.size === 0) return null;

    const makeFile = (blob: Blob, name: string, fallbackType: string): File =>
      blob instanceof File ? blob : new File([blob], name, { type: blob.type || fallbackType });

    const mainFile = makeFile(mainBlob, meta.clip.name, 'video/mp4');
    const mainUrl = URL.createObjectURL(mainFile);
    const clip: ClipInfo = {
      id: meta.clip.id,
      name: meta.clip.name,
      url: mainUrl,
      file: mainFile,
      duration: meta.clip.duration,
      width: meta.clip.width,
      height: meta.clip.height,
      detectedFps: meta.clip.detectedFps,
      sourceFpsOverride: meta.clip.sourceFpsOverride,
      hasAudio: meta.clip.hasAudio,
    };
    persistedBlobKeys.add(meta.clip.blobKey);

    const mediaSources: Record<string, ClipInfo> = { [clip.id]: clip };
    for (const sm of meta.mediaSources ?? []) {
      if (sm.id === clip.id) continue;
      const b = await txGet<Blob>(db, STORE_BLOBS, sm.blobKey);
      if (!b || b.size === 0) continue;
      const f = makeFile(b, sm.name, 'video/mp4');
      mediaSources[sm.id] = {
        id: sm.id,
        name: sm.name,
        url: URL.createObjectURL(f),
        file: f,
        duration: sm.duration,
        width: sm.width,
        height: sm.height,
        detectedFps: sm.detectedFps,
        sourceFpsOverride: sm.sourceFpsOverride,
        hasAudio: sm.hasAudio,
      };
      persistedBlobKeys.add(sm.blobKey);
    }

    const overlays: OverlayItem[] = [];
    for (const ov of meta.overlays ?? []) {
      const b = await txGet<Blob>(db, STORE_BLOBS, ov.blobKey);
      if (!b || b.size === 0) continue;
      const f = makeFile(b, ov.name, 'video/mp4');
      overlays.push({
        id: ov.id,
        name: ov.name,
        url: URL.createObjectURL(f),
        file: f,
        duration: ov.duration,
        width: ov.width,
        height: ov.height,
        hasAudio: ov.hasAudio,
        timelineStart: ov.timelineStart,
        srcStart: ov.srcStart,
        srcEnd: ov.srcEnd,
        x: ov.x,
        y: ov.y,
        scale: ov.scale,
        opacity: ov.opacity,
        volume: ov.volume,
        muted: ov.muted,
      });
      persistedBlobKeys.add(ov.blobKey);
    }

    const audioTracks: AudioTrackItem[] = [];
    for (const tr of meta.audioTracks ?? []) {
      const b = await txGet<Blob>(db, STORE_BLOBS, tr.blobKey);
      if (!b || b.size === 0) continue;
      const f = makeFile(b, tr.name, 'audio/mpeg');
      audioTracks.push({
        id: tr.id,
        name: tr.name,
        url: URL.createObjectURL(f),
        file: f,
        duration: tr.duration,
        timelineStart: tr.timelineStart,
        srcStart: tr.srcStart,
        srcEnd: tr.srcEnd,
        volume: tr.volume,
        muted: tr.muted,
      });
      persistedBlobKeys.add(tr.blobKey);
    }

    return { meta, clip, mediaSources, overlays, audioTracks };
  } finally {
    db.close();
  }
}

export async function clearSavedDraft(): Promise<void> {
  persistedBlobKeys.clear();
  const db = await openDraftDb();
  if (!db) return;
  try {
    await txClear(db, STORE_META);
    await txClear(db, STORE_BLOBS);
  } finally {
    db.close();
  }
}
