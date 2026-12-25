import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { TopBar } from './components/TopBar';
import { UploadHero } from './components/UploadHero';
import { PreviewCanvas } from './components/PreviewCanvas';
import { Timeline } from './components/Timeline';
import { VelocityCurve } from './components/VelocityCurve';
import { Inspector } from './components/Inspector';
import { ExportModal } from './components/ExportModal';
import { ShortcutsModal } from './components/ShortcutsModal';
import { OfflineIndicator } from './components/OfflineIndicator';
import type {
  AspectRatioMode,
  AspectSettings,
  AudioTrackItem,
  BlendStyle,
  ClipInfo,
  ClipKeyframe,
  ClipSegment,
  ColorSettings,
  CropRect,
  EngineMode,
  FlowQuality,
  LightEffect,
  OutputFpsOption,
  OverlayItem,
  SourceFpsOption,
  VelocityPoint,
  VelocityPresetId,
  WorkspaceTab,
} from './types';
import {
  buildTimeMap,
  clamp,
  isSegmentNativeSpeed,
  mapOutToSrc,
  mapSrcToOutInSegment,
} from './lib/timeMath';
import {
  COLOR_PRESETS,
  DEFAULT_COLOR_SETTINGS,
  DEFAULT_CROP_RECT,
  VELOCITY_PRESETS,
  cloneColorSettings,
  getSegmentAspect,
  getSegmentColor,
} from './lib/presets';
import {
  detectVideoFps,
  extractFilmstrip,
  extractWaveformPeaks,
  generateDemoClip,
  type FilmstripFrame,
} from './lib/mediaUtils';
import {
  buildSegmentPreviewCache,
  type CachedSegmentFrames,
} from './lib/segmentCache';
import { startServerRender, uploadClipToServer } from './lib/serverApi';
import {
  buildAutoZoomKeyframes,
  evaluateKeyframes,
  findNearbyKeyframe,
  getSegmentNormT,
  toggleKeyframeAt,
  upsertKeyframePatch,
} from './lib/keyframes';
import {
  clearSavedDraft,
  loadDraftMetaSummary,
  pruneUnusedDraftBlobs,
  restoreDraftFull,
  saveDraftBlob,
  saveDraftMeta,
  type SavedClipMeta,
  type SavedDraftMeta,
} from './lib/projectAutosave';

function makeDefaultSegment(start: number, end: number, sourceClipId?: string): ClipSegment {
  return {
    id: `seg-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    sourceClipId,
    start,
    end,
    speed: 1.0,
    useCurve: false,
    curvePreset: 'normal',
    curvePoints: [
      { id: 'p1', t: 0, speed: 1.0 },
      { id: 'p2', t: 0.5, speed: 1.0 },
      { id: 'p3', t: 1, speed: 1.0 },
    ],
  };
}

export function App() {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const addClipInputRef = useRef<HTMLInputElement>(null);
  const overlayInputRef = useRef<HTMLInputElement>(null);
  const audioInputRef = useRef<HTMLInputElement>(null);
  const cacheAbortRef = useRef<AbortController | null>(null);

  const [activeTab, setActiveTab] = useState<WorkspaceTab>('editor');
  const [clip, setClip] = useState<ClipInfo | null>(null);
  const [mediaSources, setMediaSources] = useState<Record<string, ClipInfo>>({});
  const [filmstripsById, setFilmstripsById] = useState<Record<string, FilmstripFrame[]>>({});
  const [waveformsById, setWaveformsById] = useState<Record<string, Float32Array>>({});
  const [overlays, setOverlays] = useState<OverlayItem[]>([]);
  const [selectedOverlayId, setSelectedOverlayId] = useState<string | null>(null);
  const [audioTracks, setAudioTracks] = useState<AudioTrackItem[]>([]);
  const [loadingDemo, setLoadingDemo] = useState(false);
  const [demoProgress, setDemoProgress] = useState(0);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [savedDraft, setSavedDraft] = useState<SavedDraftMeta | null>(null);
  const [restoringDraft, setRestoringDraft] = useState(false);

  // Ripple-delete segments with full Undo / Redo history
  const [segments, setSegments] = useState<ClipSegment[]>([]);
  const [past, setPast] = useState<ClipSegment[][]>([]);
  const [future, setFuture] = useState<ClipSegment[][]>([]);
  const [selectedSegmentId, setSelectedSegmentId] = useState<string | null>(null);
  const [impactMarkers, setImpactMarkers] = useState<number[]>([]);

  const [engine, setEngine] = useState<EngineMode>('frame_blend');
  const [blendStyle, setBlendStyle] = useState<BlendStyle>('seda');
  const [flowQuality, setFlowQuality] = useState<FlowQuality>('balanced');
  const [sourceFpsOverride, setSourceFpsOverride] = useState<SourceFpsOption>(0);
  const [outputFps, setOutputFps] = useState<OutputFpsOption>(60);

  const [aspect, setAspect] = useState<AspectSettings>({
    mode: 'original',
    blurFill: true,
    cropOffsetX: 0,
    cropOffsetY: 0,
    zoom: 1,
    cropRect: { ...DEFAULT_CROP_RECT },
  });
  const [isCropping, setIsCropping] = useState(false);
  const [editingLightId, setEditingLightId] = useState<string | null>(null);
  const [color, setColor] = useState<ColorSettings>(DEFAULT_COLOR_SETTINGS);

  const [filmstrip, setFilmstrip] = useState<FilmstripFrame[]>([]);
  const [waveform, setWaveform] = useState<Float32Array>(() => new Float32Array(0));
  const [hasAudio, setHasAudio] = useState(false);

  const [outTime, setOutTime] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [loopEnabled, setLoopEnabled] = useState(true);
  const [muted, setMuted] = useState(false);
  const [compareEnabled, setCompareEnabled] = useState(false);

  // RAM or server-rendered ffmpeg MP4 preview caches keyed by segmentId
  const [ramCaches, setRamCaches] = useState<Map<string, CachedSegmentFrames>>(
    () => new Map()
  );
  const [serverPreviews, setServerPreviews] = useState<Map<string, string>>(
    () => new Map()
  );
  const [isCachingSegment, setIsCachingSegment] = useState(false);
  const [cacheProgress, setCacheProgress] = useState(0);
  const [cacheLabel, setCacheLabel] = useState<string>('');

  const [exportOpen, setExportOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);

  const inFlightUploadRef = useRef<{
    clipId: string;
    promise: Promise<string>;
    percent: number;
    listeners: Set<(pct: number) => void>;
  } | null>(null);

  const rafRef = useRef<number | null>(null);
  const lastWallRef = useRef<number>(0);

  const timeMap = useMemo(() => buildTimeMap(segments, 120), [segments]);
  const currentSample = useMemo(() => mapOutToSrc(timeMap, outTime), [timeMap, outTime]);

  const selectedSegment = useMemo(
    () => segments.find((s) => s.id === selectedSegmentId) ?? segments[0] ?? null,
    [segments, selectedSegmentId]
  );

  const currentSegment = useMemo(
    () => segments.find((s) => s.id === currentSample.segmentId) ?? selectedSegment,
    [segments, currentSample.segmentId, selectedSegment]
  );

  const cachedSegmentIds = useMemo(() => {
    const ids = new Set<string>(ramCaches.keys());
    for (const k of serverPreviews.keys()) ids.add(k);
    return ids;
  }, [ramCaches, serverPreviews]);
  const activeSegmentCache = currentSegment ? (ramCaches.get(currentSegment.id) ?? null) : null;
  const activeServerPreviewUrl = currentSegment
    ? (serverPreviews.get(currentSegment.id) ?? null)
    : null;
  const activeSegmentOutStart = useMemo(() => {
    if (!currentSegment) return 0;
    return timeMap.layouts.find((l) => l.segmentId === currentSegment.id)?.outStart ?? 0;
  }, [currentSegment, timeMap.layouts]);

  const activeClip = useMemo(() => {
    if (!clip) return null;
    if (currentSegment?.sourceClipId && mediaSources[currentSegment.sourceClipId]) {
      return mediaSources[currentSegment.sourceClipId];
    }
    return clip;
  }, [clip, currentSegment?.sourceClipId, mediaSources]);

  const currentNormT = useMemo(
    () => getSegmentNormT(currentSegment, currentSample.srcTime),
    [currentSegment, currentSample.srcTime]
  );

  const selectedNormT = useMemo(
    () => getSegmentNormT(selectedSegment, currentSample.srcTime),
    [selectedSegment, currentSample.srcTime]
  );

  const nearKeyframe = useMemo(
    () => findNearbyKeyframe(currentSegment, currentNormT),
    [currentSegment, currentNormT]
  );

  const nearSelectedKeyframe = useMemo(
    () => findNearbyKeyframe(selectedSegment, selectedNormT),
    [selectedSegment, selectedNormT]
  );

  const currentAspect = useMemo(() => {
    const base = getSegmentAspect(currentSegment, aspect);
    const kf = evaluateKeyframes(currentSegment, currentNormT);
    if (!kf) return base;
    return {
      ...base,
      zoom: kf.zoom,
      cropOffsetX: kf.cropOffsetX,
      cropOffsetY: kf.cropOffsetY,
    };
  }, [
    currentSegment?.zoom,
    currentSegment?.cropOffsetX,
    currentSegment?.cropOffsetY,
    currentSegment?.keyframes,
    currentNormT,
    aspect,
  ]);

  const currentColor = useMemo(() => {
    const base = getSegmentColor(currentSegment, color);
    const kf = evaluateKeyframes(currentSegment, currentNormT);
    if (!kf) return base;
    return {
      ...base,
      brightness: kf.brightness,
      contrast: kf.contrast,
      saturation: kf.saturation,
      clarity: kf.clarity,
      vignette: kf.vignette,
      sharpen: kf.sharpen,
    };
  }, [currentSegment?.color, currentSegment?.keyframes, currentNormT, color]);

  const effectiveFps = activeClip
    ? sourceFpsOverride > 0
      ? sourceFpsOverride
      : activeClip.detectedFps
    : 60;

  const smoothableSegments = useMemo(() => {
    return segments.filter((s) => {
      const segClip = (s.sourceClipId && mediaSources[s.sourceClipId]) || clip;
      const segFps = segClip
        ? sourceFpsOverride > 0
          ? sourceFpsOverride
          : segClip.detectedFps
        : effectiveFps;
      return !isSegmentNativeSpeed(s) || outputFps > segFps + 4;
    });
  }, [segments, mediaSources, clip, sourceFpsOverride, outputFps, effectiveFps]);

  const commitSegments = useCallback((next: ClipSegment[], saveHistory = true) => {
    setSegments((prev) => {
      if (saveHistory) {
        setPast((h) => [...h.slice(-29), prev]);
        setFuture([]);
      }
      return next;
    });
  }, []);

  const invalidateCacheFor = useCallback((segId?: string) => {
    setRamCaches((prev) => {
      if (!segId) return new Map();
      if (!prev.has(segId)) return prev;
      const next = new Map(prev);
      next.delete(segId);
      return next;
    });
    setServerPreviews((prev) => {
      if (!segId) return new Map();
      if (!prev.has(segId)) return prev;
      const next = new Map(prev);
      next.delete(segId);
      return next;
    });
  }, []);

  const needsFpsBoost = outputFps > effectiveFps + 4;

  // Invalidate all cached preview frames only when global render settings change
  useEffect(() => {
    setRamCaches(new Map());
    setServerPreviews(new Map());
  }, [
    engine,
    blendStyle,
    flowQuality,
    sourceFpsOverride,
    outputFps,
    aspect.mode,
    aspect.blurFill,
    aspect.cropRect?.x,
    aspect.cropRect?.y,
    aspect.cropRect?.w,
    aspect.cropRect?.h,
  ]);

  // Check once on mount for an auto-saved local draft (survives reloads & server restarts!)
  useEffect(() => {
    let active = true;
    loadDraftMetaSummary()
      .then((meta) => {
        if (active && meta) setSavedDraft(meta);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  // Automatically save project state + media blobs locally in IndexedDB (debounced)
  useEffect(() => {
    if (!clip || segments.length === 0) return;
    const timer = window.setTimeout(() => {
      void (async () => {
        try {
          const toClipMeta = (c: ClipInfo): SavedClipMeta => ({
            id: c.id,
            name: c.name,
            duration: c.duration,
            width: c.width,
            height: c.height,
            detectedFps: c.detectedFps,
            sourceFpsOverride: c.sourceFpsOverride,
            hasAudio: c.hasAudio,
            blobKey: `clip:${c.id}`,
          });

          const activeKeys = new Set<string>();
          const mainMeta = toClipMeta(clip);
          if (clip.file) {
            const ok = await saveDraftBlob(mainMeta.blobKey, clip.file);
            if (!ok) return;
            activeKeys.add(mainMeta.blobKey);
          } else {
            return;
          }

          const extraMetas: SavedClipMeta[] = [];
          for (const src of Object.values(mediaSources)) {
            if (src.id === clip.id || !src.file) continue;
            const sm = toClipMeta(src);
            const ok = await saveDraftBlob(sm.blobKey, src.file);
            if (ok) {
              extraMetas.push(sm);
              activeKeys.add(sm.blobKey);
            }
          }

          const overlayMetas = [];
          for (const ov of overlays) {
            if (!ov.file) continue;
            const blobKey = `ov:${ov.id}`;
            const ok = await saveDraftBlob(blobKey, ov.file);
            if (ok) {
              activeKeys.add(blobKey);
              overlayMetas.push({
                id: ov.id,
                name: ov.name,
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
                blobKey,
              });
            }
          }

          const audioMetas = [];
          for (const tr of audioTracks) {
            if (!tr.file) continue;
            const blobKey = `aud:${tr.id}`;
            const ok = await saveDraftBlob(blobKey, tr.file);
            if (ok) {
              activeKeys.add(blobKey);
              audioMetas.push({
                id: tr.id,
                name: tr.name,
                duration: tr.duration,
                timelineStart: tr.timelineStart,
                srcStart: tr.srcStart,
                srcEnd: tr.srcEnd,
                volume: tr.volume,
                muted: tr.muted,
                blobKey,
              });
            }
          }

          const meta: SavedDraftMeta = {
            savedAt: Date.now(),
            clip: mainMeta,
            mediaSources: extraMetas,
            overlays: overlayMetas,
            audioTracks: audioMetas,
            segments,
            selectedSegmentId,
            impactMarkers,
            outTime,
            engine,
            blendStyle,
            flowQuality,
            sourceFpsOverride,
            outputFps,
            aspect,
            color,
          };

          await saveDraftMeta(meta);
          await pruneUnusedDraftBlobs(activeKeys);
        } catch {
          // Never interrupt editing if storage quota is full or blocked
        }
      })();
    }, 700);

    return () => window.clearTimeout(timer);
  }, [
    clip,
    mediaSources,
    overlays,
    audioTracks,
    segments,
    selectedSegmentId,
    impactMarkers,
    outTime,
    engine,
    blendStyle,
    flowQuality,
    sourceFpsOverride,
    outputFps,
    aspect,
    color,
  ]);

  // Warn before accidentally refreshing or closing the tab while a clip is open
  useEffect(() => {
    if (!clip) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [clip]);

  // Keep playhead within ripple timeline duration
  useEffect(() => {
    if (outTime > timeMap.totalOutDuration) {
      setOutTime(Math.max(0, timeMap.totalOutDuration));
    }
  }, [timeMap.totalOutDuration, outTime]);

  // Silky playback loop driven strictly by ripple output time
  useEffect(() => {
    if (!isPlaying || !clip || timeMap.totalOutDuration <= 0.02) {
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
      return;
    }

    lastWallRef.current = performance.now();

    const tick = (now: number) => {
      const dt = Math.min(0.08, (now - lastWallRef.current) / 1000);
      lastWallRef.current = now;

      setOutTime((prev) => {
        const next = prev + dt;
        if (next >= timeMap.totalOutDuration) {
          if (loopEnabled) return 0;
          setIsPlaying(false);
          return timeMap.totalOutDuration;
        }
        return next;
      });

      rafRef.current = requestAnimationFrame(tick);
    };

    rafRef.current = requestAnimationFrame(tick);
    return () => {
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    };
  }, [isPlaying, clip, timeMap.totalOutDuration, loopEnabled]);

  const hydrateClip = useCallback(
    async (newClip: ClipInfo, sourceForAudio: File | string, defaultImpact?: number) => {
      cacheAbortRef.current?.abort();
      setIsPlaying(false);
      setUploadError(null);
      setRamCaches(new Map());
      setServerPreviews(new Map());
      setPast([]);
      setFuture([]);
      setColor(DEFAULT_COLOR_SETTINGS);

      setClip((prev) => {
        if (prev?.url) URL.revokeObjectURL(prev.url);
        return newClip;
      });
      setMediaSources({ [newClip.id]: newClip });
      setFilmstripsById({});
      setWaveformsById({});
      setOverlays([]);
      setSelectedOverlayId(null);
      setAudioTracks([]);
      setIsCropping(false);
      setEditingLightId(null);
      setAspect({
        mode: 'original',
        blurFill: true,
        cropOffsetX: 0,
        cropOffsetY: 0,
        zoom: 1,
        cropRect: { ...DEFAULT_CROP_RECT },
      });

      // Start with ONE single untouched 1.00x clip — exact original quality!
      const initialSeg = makeDefaultSegment(0, newClip.duration, newClip.id);
      setSegments([initialSeg]);
      setSelectedSegmentId(initialSeg.id);
      setSourceFpsOverride(newClip.sourceFpsOverride);
      setOutTime(0);
      setImpactMarkers(defaultImpact !== undefined ? [defaultImpact] : []);
      setFilmstrip([]);
      setWaveform(new Float32Array(0));
      setHasAudio(newClip.hasAudio);
      setActiveTab('editor');

      // Upload clip in background via chunked upload (shared with Export / Preview to avoid duplicate uploads)
      const listeners = new Set<(pct: number) => void>();
      const entry = {
        clipId: newClip.id,
        percent: 0,
        listeners,
        promise: Promise.resolve(''),
      };
      const blobPromise =
        typeof sourceForAudio === 'string'
          ? fetch(sourceForAudio).then((r) => r.blob())
          : Promise.resolve(sourceForAudio);

      entry.promise = blobPromise
        .then((blob) =>
          uploadClipToServer(blob, newClip.name, (pct) => {
            entry.percent = pct;
            entry.listeners.forEach((cb) => cb(pct));
          })
        )
        .then((meta) => {
          setClip((prev) => {
            if (!prev || prev.id !== newClip.id) return prev;
            return {
              ...prev,
              serverSourceId: meta.sourceId,
              detectedFps: meta.detectedFps || prev.detectedFps,
              width: meta.width || prev.width,
              height: meta.height || prev.height,
              hasAudio: meta.hasAudio,
            };
          });
          setMediaSources((prev) => {
            const existing = prev[newClip.id];
            if (!existing) return prev;
            return {
              ...prev,
              [newClip.id]: {
                ...existing,
                serverSourceId: meta.sourceId,
                detectedFps: meta.detectedFps || existing.detectedFps,
                width: meta.width || existing.width,
                height: meta.height || existing.height,
                hasAudio: meta.hasAudio,
              },
            };
          });
          if (inFlightUploadRef.current?.clipId === newClip.id) {
            inFlightUploadRef.current = null;
          }
          return meta.sourceId;
        })
        .catch((err) => {
          if (inFlightUploadRef.current?.clipId === newClip.id) {
            inFlightUploadRef.current = null;
          }
          throw err;
        });

      inFlightUploadRef.current = entry;
      entry.promise.catch(() => {});

      // Extract denser filmstrip for clean segment thumbnails across long clips
      const thumbCount = Math.min(40, Math.max(16, Math.round(newClip.duration * 0.8)));
      extractFilmstrip(newClip.url, newClip.duration, thumbCount, (partial) => {
        setFilmstrip(partial);
        setFilmstripsById((prev) => ({ ...prev, [newClip.id]: partial }));
      }).catch(() => {});

      extractWaveformPeaks(sourceForAudio, 260)
        .then(({ peaks, hasAudio: detectedAudio }) => {
          setWaveform(peaks);
          setHasAudio(detectedAudio);
          setWaveformsById((prev) => ({ ...prev, [newClip.id]: peaks }));
        })
        .catch(() => {});
    },
    []
  );

  const handleFileSelected = useCallback(
    async (file: File) => {
      setUploadError(null);
      setIsPlaying(false);
      const url = URL.createObjectURL(file);

      try {
        const probe = document.createElement('video');
        probe.muted = true;
        probe.playsInline = true;
        probe.preload = 'metadata';
        probe.src = url;

        await new Promise<void>((resolve, reject) => {
          probe.addEventListener('loadedmetadata', () => resolve(), { once: true });
          probe.addEventListener(
            'error',
            () => reject(new Error('No se pudo leer este video. Prueba con MP4, MOV o WebM.')),
            { once: true }
          );
        });

        const duration = probe.duration;
        const width = probe.videoWidth || 1280;
        const height = probe.videoHeight || 720;
        probe.src = '';

        if (!Number.isFinite(duration) || duration <= 0.1) {
          URL.revokeObjectURL(url);
          setUploadError('El video parece estar vacío o dañado.');
          return;
        }

        const detectedFps = await detectVideoFps(url);

        await hydrateClip(
          {
            id: `clip-${Date.now()}`,
            name: file.name,
            url,
            file,
            duration,
            width,
            height,
            detectedFps,
            sourceFpsOverride: 0,
            hasAudio: true,
          },
          file
        );
      } catch (err) {
        URL.revokeObjectURL(url);
        setUploadError(
          err instanceof Error ? err.message : 'Ocurrió un error al cargar el video.'
        );
      }
    },
    [hydrateClip]
  );

  const handleRestoreDraft = useCallback(async () => {
    setRestoringDraft(true);
    setUploadError(null);
    try {
      const restored = await restoreDraftFull();
      if (!restored) {
        setSavedDraft(null);
        setUploadError('No se pudo restaurar la edición anterior.');
        return;
      }
      const { meta, clip: restoredClip, mediaSources: restoredSources, overlays: restoredOverlays, audioTracks: restoredAudio } = restored;

      setClip(restoredClip);
      setMediaSources(restoredSources);
      setOverlays(restoredOverlays);
      setAudioTracks(restoredAudio);
      setSegments(meta.segments);
      setSelectedSegmentId(meta.selectedSegmentId ?? meta.segments[0]?.id ?? null);
      setImpactMarkers(meta.impactMarkers ?? []);
      setEngine(meta.engine ?? 'frame_blend');
      setBlendStyle(meta.blendStyle ?? 'seda');
      setFlowQuality(meta.flowQuality ?? 'balanced');
      setSourceFpsOverride(meta.sourceFpsOverride ?? 0);
      setOutputFps(meta.outputFps ?? 60);
      setAspect(meta.aspect ?? {
        mode: 'original',
        blurFill: true,
        cropOffsetX: 0,
        cropOffsetY: 0,
        zoom: 1,
        cropRect: { ...DEFAULT_CROP_RECT },
      });
      setColor(meta.color ?? DEFAULT_COLOR_SETTINGS);
      setOutTime(Math.max(0, meta.outTime ?? 0));
      setHasAudio(restoredClip.hasAudio);
      setPast([]);
      setFuture([]);
      setRamCaches(new Map());
      setServerPreviews(new Map());
      setActiveTab('editor');
      setSavedDraft(null);

      // Re-extract filmstrips & waveforms in background for all restored video sources
      for (const src of Object.values(restoredSources)) {
        const count = Math.min(40, Math.max(16, Math.round(src.duration * 0.8)));
        extractFilmstrip(src.url, src.duration, count, (partial) => {
          if (src.id === restoredClip.id) setFilmstrip(partial);
          setFilmstripsById((prev) => ({ ...prev, [src.id]: partial }));
        }).catch(() => {});
        if (src.file) {
          extractWaveformPeaks(src.file, 260)
            .then(({ peaks, hasAudio: detectedAudio }) => {
              if (src.id === restoredClip.id) {
                setWaveform(peaks);
                setHasAudio(detectedAudio);
              }
              setWaveformsById((prev) => ({ ...prev, [src.id]: peaks }));
            })
            .catch(() => {});
        }
      }
    } catch {
      setUploadError('Ocurrió un error al restaurar tu edición guardada.');
    } finally {
      setRestoringDraft(false);
    }
  }, []);

  const handleDiscardDraft = useCallback(async () => {
    await clearSavedDraft();
    setSavedDraft(null);
  }, []);

  const handleLoadDemo = useCallback(async () => {
    setLoadingDemo(true);
    setDemoProgress(0);
    setUploadError(null);
    try {
      const demo = await generateDemoClip((pct) => setDemoProgress(pct));
      await hydrateClip(demo, demo.url, 1.52);
    } catch {
      setUploadError('No se pudo generar el clip de práctica en este navegador.');
    } finally {
      setLoadingDemo(false);
    }
  }, [hydrateClip]);

  const handleUndo = useCallback(() => {
    setPast((prevPast) => {
      if (prevPast.length === 0) return prevPast;
      const previous = prevPast[prevPast.length - 1];
      setFuture((f) => [segments, ...f.slice(0, 29)]);
      setSegments(previous);
      if (previous.length > 0 && !previous.some((s) => s.id === selectedSegmentId)) {
        setSelectedSegmentId(previous[0].id);
      }
      setRamCaches(new Map());
      return prevPast.slice(0, -1);
    });
  }, [segments, selectedSegmentId]);

  const handleRedo = useCallback(() => {
    setFuture((prevFuture) => {
      if (prevFuture.length === 0) return prevFuture;
      const next = prevFuture[0];
      setPast((p) => [...p.slice(-29), segments]);
      setSegments(next);
      if (next.length > 0 && !next.some((s) => s.id === selectedSegmentId)) {
        setSelectedSegmentId(next[0].id);
      }
      setRamCaches(new Map());
      return prevFuture.slice(1);
    });
  }, [segments, selectedSegmentId]);

  const handleStepFrames = useCallback(
    (deltaFrames: number) => {
      setIsPlaying(false);
      if (!clip) return;
      const dtOut = deltaFrames / effectiveFps;
      setOutTime((prev) => clamp(prev + dtOut, 0, timeMap.totalOutDuration));
    },
    [clip, effectiveFps, timeMap.totalOutDuration]
  );

  const handleAddClipFile = useCallback(
    async (file: File) => {
      if (!clip) {
        await handleFileSelected(file);
        return;
      }
      setUploadError(null);
      const url = URL.createObjectURL(file);
      try {
        const probe = document.createElement('video');
        probe.muted = true;
        probe.playsInline = true;
        probe.preload = 'metadata';
        probe.src = url;
        await new Promise<void>((resolve, reject) => {
          probe.addEventListener('loadedmetadata', () => resolve(), { once: true });
          probe.addEventListener('error', () => reject(new Error('No se pudo leer este video.')), { once: true });
        });
        const duration = probe.duration;
        const width = probe.videoWidth || 1280;
        const height = probe.videoHeight || 720;
        probe.src = '';
        if (!Number.isFinite(duration) || duration <= 0.1) {
          URL.revokeObjectURL(url);
          return;
        }
        const detectedFps = await detectVideoFps(url);
        const newClip: ClipInfo = {
          id: `clip-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
          name: file.name,
          url,
          file,
          duration,
          width,
          height,
          detectedFps,
          sourceFpsOverride: 0,
          hasAudio: true,
        };
        setMediaSources((prev) => ({ ...prev, [newClip.id]: newClip }));
        const newSeg = makeDefaultSegment(0, newClip.duration, newClip.id);
        const nextSegs = [...segments, newSeg];
        commitSegments(nextSegs);
        setSelectedSegmentId(newSeg.id);
        const newMap = buildTimeMap(nextSegs, 120);
        const addedLayout = newMap.layouts.find((l) => l.segmentId === newSeg.id);
        if (addedLayout) setOutTime(addedLayout.outStart);

        const thumbCount = Math.min(32, Math.max(10, Math.round(newClip.duration * 0.7)));
        extractFilmstrip(newClip.url, newClip.duration, thumbCount, (partial) => {
          setFilmstripsById((prev) => ({ ...prev, [newClip.id]: partial }));
        }).catch(() => {});
        extractWaveformPeaks(file, 200)
          .then(({ peaks, hasAudio: detAudio }) => {
            setWaveformsById((prev) => ({ ...prev, [newClip.id]: peaks }));
            setMediaSources((prev) =>
              prev[newClip.id] ? { ...prev, [newClip.id]: { ...prev[newClip.id], hasAudio: detAudio } } : prev
            );
          })
          .catch(() => {});

        uploadClipToServer(file, newClip.name)
          .then((meta) => {
            setMediaSources((prev) =>
              prev[newClip.id]
                ? {
                    ...prev,
                    [newClip.id]: {
                      ...prev[newClip.id],
                      serverSourceId: meta.sourceId,
                      detectedFps: meta.detectedFps || prev[newClip.id].detectedFps,
                      width: meta.width || prev[newClip.id].width,
                      height: meta.height || prev[newClip.id].height,
                      hasAudio: meta.hasAudio,
                    },
                  }
                : prev
            );
          })
          .catch(() => {});
      } catch (err) {
        URL.revokeObjectURL(url);
        setUploadError(err instanceof Error ? err.message : 'Error agregando clip.');
      }
    },
    [clip, segments, commitSegments, handleFileSelected]
  );

  const handleDuplicateSegment = useCallback(
    (segId: string) => {
      const idx = segments.findIndex((s) => s.id === segId);
      if (idx === -1) return;
      const orig = segments[idx];
      const copy: ClipSegment = {
        ...orig,
        id: `seg-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        curvePoints: orig.curvePoints.map((p) => ({ ...p, id: `${p.id}-${Math.random().toString(36).slice(2, 4)}` })),
        color: orig.color ? cloneColorSettings(orig.color) : undefined,
      };
      const next = [...segments];
      next.splice(idx + 1, 0, copy);
      commitSegments(next);
      setSelectedSegmentId(copy.id);
      const newMap = buildTimeMap(next, 120);
      const layout = newMap.layouts.find((l) => l.segmentId === copy.id);
      if (layout) setOutTime(layout.outStart);
    },
    [segments, commitSegments]
  );

  const handleAddOverlayFile = useCallback(
    async (file: File) => {
      const url = URL.createObjectURL(file);
      try {
        const probe = document.createElement('video');
        probe.muted = true;
        probe.playsInline = true;
        probe.preload = 'metadata';
        probe.src = url;
        await new Promise<void>((resolve, reject) => {
          probe.addEventListener('loadedmetadata', () => resolve(), { once: true });
          probe.addEventListener('error', () => reject(new Error('No se pudo leer la superposición.')), { once: true });
        });
        const duration = probe.duration;
        const width = probe.videoWidth || 640;
        const height = probe.videoHeight || 360;
        probe.src = '';
        if (!Number.isFinite(duration) || duration <= 0.1) {
          URL.revokeObjectURL(url);
          return;
        }
        const ovId = `ov-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`;
        const item: OverlayItem = {
          id: ovId,
          name: file.name,
          url,
          file,
          duration,
          width,
          height,
          hasAudio: true,
          timelineStart: Number(Math.max(0, outTime).toFixed(2)),
          srcStart: 0,
          srcEnd: duration,
          x: 0.5,
          y: 0.5,
          scale: 0.42,
          opacity: 1,
          volume: 1,
          muted: false,
        };
        setOverlays((prev) => [...prev, item]);
        setSelectedOverlayId(ovId);

        uploadClipToServer(file, file.name)
          .then((meta) => {
            setOverlays((prev) =>
              prev.map((o) =>
                o.id === ovId
                  ? { ...o, serverSourceId: meta.sourceId, hasAudio: meta.hasAudio }
                  : o
              )
            );
          })
          .catch(() => {});
      } catch {
        URL.revokeObjectURL(url);
      }
    },
    [outTime]
  );

  const handleUpdateOverlay = useCallback((id: string, patch: Partial<OverlayItem>) => {
    setOverlays((prev) => prev.map((o) => (o.id === id ? { ...o, ...patch } : o)));
  }, []);

  const handleDeleteOverlay = useCallback((id: string) => {
    setOverlays((prev) => {
      const target = prev.find((o) => o.id === id);
      if (target) URL.revokeObjectURL(target.url);
      return prev.filter((o) => o.id !== id);
    });
    setSelectedOverlayId((prev) => (prev === id ? null : prev));
  }, []);

  const handleAddAudioFile = useCallback(
    async (file: File) => {
      const url = URL.createObjectURL(file);
      try {
        const aud = document.createElement('audio');
        aud.preload = 'metadata';
        aud.src = url;
        await new Promise<void>((resolve, reject) => {
          aud.addEventListener('loadedmetadata', () => resolve(), { once: true });
          aud.addEventListener('error', () => reject(new Error('No se pudo leer el audio.')), { once: true });
        });
        const duration = aud.duration;
        aud.src = '';
        if (!Number.isFinite(duration) || duration <= 0.05) {
          URL.revokeObjectURL(url);
          return;
        }
        const trId = `aud-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`;
        const item: AudioTrackItem = {
          id: trId,
          name: file.name,
          url,
          file,
          duration,
          timelineStart: Number(Math.max(0, outTime).toFixed(2)),
          srcStart: 0,
          srcEnd: duration,
          volume: 1,
          muted: false,
        };
        setAudioTracks((prev) => [...prev, item]);

        uploadClipToServer(file, file.name)
          .then((meta) => {
            setAudioTracks((prev) =>
              prev.map((a) => (a.id === trId ? { ...a, serverSourceId: meta.sourceId } : a))
            );
          })
          .catch(() => {});
      } catch {
        URL.revokeObjectURL(url);
      }
    },
    [outTime]
  );

  const handleUpdateAudio = useCallback((id: string, patch: Partial<AudioTrackItem>) => {
    setAudioTracks((prev) => prev.map((a) => (a.id === id ? { ...a, ...patch } : a)));
  }, []);

  const handleDeleteAudio = useCallback((id: string) => {
    setAudioTracks((prev) => {
      const target = prev.find((a) => a.id === id);
      if (target) URL.revokeObjectURL(target.url);
      return prev.filter((a) => a.id !== id);
    });
  }, []);

  // Split EXACTLY at the playhead inside the current segment — keeping both sides untouched!
  const handleSplitAtPlayhead = useCallback(() => {
    if (!clip) return;
    const { segmentId, srcTime } = currentSample;
    const minLen = 0.08;
    const target = segments.find((s) => s.id === segmentId);
    if (!target || srcTime <= target.start + minLen || srcTime >= target.end - minLen) return;

    const segA: ClipSegment = {
      ...target,
      end: srcTime,
      color: target.color ? cloneColorSettings(target.color) : undefined,
    };
    const segB: ClipSegment = {
      ...target,
      id: `seg-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      start: srcTime,
      color: target.color ? cloneColorSettings(target.color) : undefined,
    };

    const next = segments.flatMap((s) => (s.id === target.id ? [segA, segB] : [s]));
    commitSegments(next);
    invalidateCacheFor(target.id);
    setSelectedSegmentId(segB.id);
  }, [clip, currentSample, segments, commitSegments, invalidateCacheFor]);

  // TRUE RIPPLE DELETE — removes the clip completely so remaining clips slide together!
  const handleDeleteSegment = useCallback(
    (idToDelete: string) => {
      if (segments.length <= 1) return;
      const idx = segments.findIndex((s) => s.id === idToDelete);
      if (idx === -1) return;

      const next = segments.filter((s) => s.id !== idToDelete);
      const nextSelected = next[Math.min(idx, next.length - 1)] ?? next[0];
      const deletedLayout = timeMap.layouts.find((l) => l.segmentId === idToDelete);

      setIsPlaying(false);
      commitSegments(next);
      invalidateCacheFor(idToDelete);
      setSelectedSegmentId(nextSelected.id);

      if (deletedLayout) {
        setOutTime((prev) => {
          if (prev >= deletedLayout.outEnd) {
            return Math.max(0, prev - deletedLayout.outDuration);
          }
          if (prev >= deletedLayout.outStart) {
            return Math.max(0, deletedLayout.outStart);
          }
          return prev;
        });
      }
    },
    [segments, timeMap.layouts, commitSegments, invalidateCacheFor]
  );

  const handleDeleteSelected = useCallback(() => {
    if (selectedSegment) handleDeleteSegment(selectedSegment.id);
  }, [selectedSegment, handleDeleteSegment]);

  const handleUpdateSegmentBounds = useCallback(
    (id: string, start: number, end: number) => {
      setSegments((prev) => prev.map((s) => (s.id === id ? { ...s, start, end } : s)));
      invalidateCacheFor(id);
    },
    [invalidateCacheFor]
  );

  const handleChangeSegmentSpeed = useCallback(
    (id: string, speed: number) => {
      const clamped = clamp(speed, 0.01, 4.0);
      const next = segments.map((s) =>
        s.id === id ? { ...s, speed: clamped, useCurve: false, curvePreset: 'normal' as const } : s
      );
      commitSegments(next);
      invalidateCacheFor(id);
    },
    [segments, commitSegments, invalidateCacheFor]
  );

  const handleChangeSegmentCurve = useCallback(
    (id: string, points: VelocityPoint[], preset: VelocityPresetId) => {
      setSegments((prev) =>
        prev.map((s) =>
          s.id === id ? { ...s, useCurve: true, curvePreset: preset, curvePoints: points } : s
        )
      );
      invalidateCacheFor(id);
    },
    [invalidateCacheFor]
  );

  const handleChangeSegmentAspect = useCallback(
    (id: string, patch: { zoom?: number; cropOffsetX?: number; cropOffsetY?: number }) => {
      setSegments((prev) =>
        prev.map((s) => {
          if (s.id !== id) return s;
          if ((s.keyframes?.length ?? 0) > 0) {
            const normT = getSegmentNormT(s, currentSample.srcTime);
            const segCol = getSegmentColor(s, color);
            return {
              ...s,
              ...patch,
              keyframes: upsertKeyframePatch(s, normT, segCol, patch),
            };
          }
          return { ...s, ...patch };
        })
      );
      invalidateCacheFor(id);
    },
    [currentSample.srcTime, color, invalidateCacheFor]
  );

  const handleChangeSegmentColor = useCallback(
    (id: string, nextColor: ColorSettings) => {
      setSegments((prev) =>
        prev.map((s) => {
          if (s.id !== id) return s;
          const cloned = cloneColorSettings(nextColor);
          if ((s.keyframes?.length ?? 0) > 0) {
            const normT = getSegmentNormT(s, currentSample.srcTime);
            return {
              ...s,
              color: cloned,
              keyframes: upsertKeyframePatch(s, normT, cloned, {
                brightness: cloned.brightness,
                contrast: cloned.contrast,
                saturation: cloned.saturation,
                clarity: cloned.clarity ?? 0,
                vignette: cloned.vignette,
                sharpen: cloned.sharpen,
              }),
            };
          }
          return { ...s, color: cloned };
        })
      );
      invalidateCacheFor(id);
    },
    [currentSample.srcTime, invalidateCacheFor]
  );

  const handleResetSegmentImage = useCallback(
    (id: string) => {
      const next = segments.map((s) =>
        s.id === id
          ? {
              ...s,
              zoom: 1,
              cropOffsetX: 0,
              cropOffsetY: 0,
              keyframes: [],
              color: cloneColorSettings(DEFAULT_COLOR_SETTINGS),
            }
          : s
      );
      commitSegments(next);
      invalidateCacheFor(id);
    },
    [segments, commitSegments, invalidateCacheFor]
  );

  const handleToggleKeyframe = useCallback(() => {
    const targetSeg = selectedSegment ?? currentSegment;
    if (!targetSeg) return;
    const normT = getSegmentNormT(targetSeg, currentSample.srcTime);
    const segCol = getSegmentColor(targetSeg, color);
    const nextKfs = toggleKeyframeAt(targetSeg, normT, segCol);
    const next = segments.map((s) =>
      s.id === targetSeg.id ? { ...s, keyframes: nextKfs } : s
    );
    commitSegments(next);
    invalidateCacheFor(targetSeg.id);
  }, [selectedSegment, currentSegment, currentSample.srcTime, color, segments, commitSegments, invalidateCacheFor]);

  const handleJumpToKeyframe = useCallback(
    (segId: string, kf: ClipKeyframe) => {
      const layout = timeMap.layouts.find((l) => l.segmentId === segId);
      setSelectedSegmentId(segId);
      if (layout) {
        setOutTime(layout.outStart + clamp(kf.t, 0, 1) * layout.outDuration);
      }
    },
    [timeMap.layouts]
  );

  const handleDeleteKeyframe = useCallback(
    (segId: string, kfId: string) => {
      const next = segments.map((s) =>
        s.id === segId
          ? { ...s, keyframes: (s.keyframes ?? []).filter((k) => k.id !== kfId) }
          : s
      );
      commitSegments(next);
      invalidateCacheFor(segId);
    },
    [segments, commitSegments, invalidateCacheFor]
  );

  const handleApplyAutoKeyframes = useCallback(
    (segId: string, preset: 'in' | 'pulse') => {
      const target = segments.find((s) => s.id === segId);
      if (!target) return;
      const segCol = getSegmentColor(target, color);
      const nextKfs = buildAutoZoomKeyframes(segCol, preset);
      const next = segments.map((s) =>
        s.id === segId ? { ...s, keyframes: nextKfs } : s
      );
      commitSegments(next);
      invalidateCacheFor(segId);
      const layout = timeMap.layouts.find((l) => l.segmentId === segId);
      if (layout) setOutTime(layout.outStart);
    },
    [segments, color, timeMap.layouts, commitSegments, invalidateCacheFor]
  );

  const handleUpdateLightOnCurrentSegment = useCallback(
    (lightId: string, patch: Partial<LightEffect>) => {
      const targetSeg = selectedSegment ?? currentSegment;
      if (!targetSeg) return;
      const segCol = getSegmentColor(targetSeg, color);
      const nextLights = (segCol.lights ?? []).map((l) =>
        l.id === lightId ? { ...l, ...patch } : l
      );
      handleChangeSegmentColor(targetSeg.id, { ...segCol, lights: nextLights });
    },
    [selectedSegment, currentSegment, color, handleChangeSegmentColor]
  );

  const handleMoveSegment = useCallback(
    (fromIndex: number, toIndex: number) => {
      if (
        fromIndex < 0 ||
        toIndex < 0 ||
        fromIndex >= segments.length ||
        toIndex >= segments.length ||
        fromIndex === toIndex
      ) {
        return;
      }
      const next = [...segments];
      const [moved] = next.splice(fromIndex, 1);
      next.splice(toIndex, 0, moved);
      commitSegments(next);
      setSelectedSegmentId(moved.id);
      const newMap = buildTimeMap(next, 120);
      const movedLayout = newMap.layouts.find((l) => l.segmentId === moved.id);
      if (movedLayout) setOutTime(movedLayout.outStart);
    },
    [segments, commitSegments]
  );

  const handleApplyVelocityPreset = useCallback(
    (presetId: Exclude<VelocityPresetId, 'custom'>) => {
      if (!selectedSegment) return;
      const preset = VELOCITY_PRESETS.find((p) => p.id === presetId);
      if (!preset) return;

      if (presetId === 'normal') {
        handleChangeSegmentSpeed(selectedSegment.id, 1.0);
        return;
      }

      const markerInSeg = impactMarkers.find(
        (m) => m >= selectedSegment.start && m <= selectedSegment.end
      );
      const impactNorm =
        markerInSeg !== undefined
          ? clamp(
              (markerInSeg - selectedSegment.start) /
                Math.max(0.01, selectedSegment.end - selectedSegment.start),
              0.2,
              0.8
            )
          : 0.5;

      const next = segments.map((s) =>
        s.id === selectedSegment.id
          ? {
              ...s,
              useCurve: true,
              curvePreset: presetId,
              curvePoints: preset.build(impactNorm),
            }
          : s
      );
      commitSegments(next);
      invalidateCacheFor(selectedSegment.id);
    },
    [selectedSegment, impactMarkers, segments, commitSegments, invalidateCacheFor, handleChangeSegmentSpeed]
  );

  const ensureClipUploaded = useCallback(
    async (onProgress?: (pct: number) => void, signal?: AbortSignal): Promise<string> => {
      if (!clip) throw new Error('No hay clip cargado.');
      if (clip.serverSourceId) return clip.serverSourceId;

      const existing = inFlightUploadRef.current;
      if (existing && existing.clipId === clip.id) {
        if (onProgress) {
          existing.listeners.add(onProgress);
          onProgress(existing.percent);
        }
        try {
          if (signal) {
            return await new Promise<string>((resolve, reject) => {
              const onAbort = () => reject(new Error('Subida cancelada.'));
              if (signal.aborted) {
                onAbort();
                return;
              }
              signal.addEventListener('abort', onAbort, { once: true });
              existing.promise.then(
                (id) => {
                  signal.removeEventListener('abort', onAbort);
                  resolve(id);
                },
                (err) => {
                  signal.removeEventListener('abort', onAbort);
                  reject(err);
                }
              );
            });
          }
          return await existing.promise;
        } finally {
          if (onProgress) existing.listeners.delete(onProgress);
        }
      }

      const blob: Blob = clip.file ? clip.file : await fetch(clip.url).then((r) => r.blob());
      const uploaded = await uploadClipToServer(blob, clip.name, onProgress, signal);
      setClip((prev) =>
        prev && prev.id === clip.id
          ? {
              ...prev,
              serverSourceId: uploaded.sourceId,
              detectedFps: uploaded.detectedFps || prev.detectedFps,
              width: uploaded.width || prev.width,
              height: uploaded.height || prev.height,
              hasAudio: uploaded.hasAudio,
            }
          : prev
      );
      return uploaded.sourceId;
    },
    [clip]
  );

  const ensureSourceUploaded = useCallback(
    async (clipId: string, onProgress?: (pct: number) => void, signal?: AbortSignal): Promise<string> => {
      if (clip && clip.id === clipId) {
        return ensureClipUploaded(onProgress, signal);
      }
      const target = mediaSources[clipId];
      if (!target) throw new Error('Clip no encontrado.');
      if (target.serverSourceId) return target.serverSourceId;
      const blob: Blob = target.file ? target.file : await fetch(target.url).then((r) => r.blob());
      const uploaded = await uploadClipToServer(blob, target.name, onProgress, signal);
      setMediaSources((prev) =>
        prev[clipId] ? { ...prev, [clipId]: { ...prev[clipId], serverSourceId: uploaded.sourceId } } : prev
      );
      return uploaded.sourceId;
    },
    [clip, mediaSources, ensureClipUploaded]
  );

  const ensureOverlayUploaded = useCallback(
    async (overlayId: string, onProgress?: (pct: number) => void, signal?: AbortSignal): Promise<string> => {
      const target = overlays.find((o) => o.id === overlayId);
      if (!target) throw new Error('Superposición no encontrada.');
      if (target.serverSourceId) return target.serverSourceId;
      const blob: Blob = target.file ? target.file : await fetch(target.url).then((r) => r.blob());
      const uploaded = await uploadClipToServer(blob, target.name, onProgress, signal);
      setOverlays((prev) =>
        prev.map((o) => (o.id === overlayId ? { ...o, serverSourceId: uploaded.sourceId, hasAudio: uploaded.hasAudio } : o))
      );
      return uploaded.sourceId;
    },
    [overlays]
  );

  const ensureAudioUploaded = useCallback(
    async (audioId: string, onProgress?: (pct: number) => void, signal?: AbortSignal): Promise<string> => {
      const target = audioTracks.find((a) => a.id === audioId);
      if (!target) throw new Error('Audio no encontrado.');
      if (target.serverSourceId) return target.serverSourceId;
      const blob: Blob = target.file ? target.file : await fetch(target.url).then((r) => r.blob());
      const uploaded = await uploadClipToServer(blob, target.name, onProgress, signal);
      setAudioTracks((prev) =>
        prev.map((a) => (a.id === audioId ? { ...a, serverSourceId: uploaded.sourceId } : a))
      );
      return uploaded.sourceId;
    },
    [audioTracks]
  );

  // Batch-smooth ALL clips below 0.99× (or needing FPS boost) in one click!
  const handlePreCacheSegment = useCallback(async () => {
    if (!clip) return;
    const targets =
      smoothableSegments.length > 0
        ? smoothableSegments
        : (selectedSegment ?? currentSegment)
          ? [selectedSegment ?? currentSegment!]
          : [];
    if (targets.length === 0) return;

    cacheAbortRef.current?.abort();
    const ac = new AbortController();
    cacheAbortRef.current = ac;
    setIsPlaying(false);
    setIsCachingSegment(true);
    setCacheProgress(1);
    setCacheLabel('Preparando...');

    try {
      for (let i = 0; i < targets.length; i++) {
        if (ac.signal.aborted) break;
        const targetSeg = targets[i];
        const segClipId = targetSeg.sourceClipId || clip.id;
        const segClip = mediaSources[segClipId] || clip;
        const prefix = targets.length > 1 ? `Clip ${i + 1}/${targets.length} · ` : '';

        let sourceId = segClip.serverSourceId;
        if (!sourceId) {
          setCacheLabel(`${prefix}Subiendo...`);
          sourceId = await ensureSourceUploaded(segClipId, (pct) => setCacheProgress(pct), ac.signal);
        }

        setCacheLabel(`${prefix}${engine === 'optical_flow' ? 'Flujo óptico' : 'Suavizando'}`);
        setCacheProgress(Math.round((i / targets.length) * 100));

        const targetAspect = getSegmentAspect(targetSeg, aspect);
        const targetColor = getSegmentColor(targetSeg, color);

        try {
          const status = await startServerRender(
            {
              sourceId,
              segments: [{ ...targetSeg, serverSourceId: sourceId }],
              engine,
              blendStyle,
              flowQuality: 'fast',
              outFps: outputFps,
              resolution: '720p',
              bitrateMbps: 18,
              aspect: targetAspect,
              color: targetColor,
              includeAudio: false,
              isPreview: true,
              filenameBase: 'preview',
            },
            (st) => {
              const overall = Math.round(((i + st.percent / 100) / targets.length) * 100);
              setCacheProgress(overall);
            },
            ac.signal
          );

          if (status.status === 'done' && status.fileUrl && !ac.signal.aborted) {
            setServerPreviews((prev) => {
              const next = new Map(prev);
              next.set(targetSeg.id, status.fileUrl!);
              return next;
            });
          }
        } catch {
          // Fallback to RAM cache for this segment when slow-mo and server unreachable
          if (!isSegmentNativeSpeed(targetSeg)) {
            const built = await buildSegmentPreviewCache({
              clip: segClip,
              segment: targetSeg,
              timeMap,
              aspect: targetAspect,
              color: targetColor,
              engine,
              flowQuality,
              effectiveFps: sourceFpsOverride > 0 ? sourceFpsOverride : segClip.detectedFps,
              impactMarkers,
              signal: ac.signal,
              onProgress: (pct) => {
                const overall = Math.round(((i + pct / 100) / targets.length) * 100);
                setCacheProgress(overall);
              },
            });
            if (built && !ac.signal.aborted) {
              setRamCaches((prev) => {
                const next = new Map(prev);
                next.set(built.segmentId, built);
                return next;
              });
            }
          }
        }
      }

      if (!ac.signal.aborted) {
        const firstLayout = timeMap.layouts.find((l) => l.segmentId === targets[0].id);
        if (firstLayout) setOutTime(firstLayout.outStart);
        setIsPlaying(true);
      }
    } finally {
      if (cacheAbortRef.current === ac) {
        setIsCachingSegment(false);
        setCacheLabel('');
      }
    }
  }, [
    clip,
    mediaSources,
    smoothableSegments,
    selectedSegment,
    currentSegment,
    timeMap,
    aspect,
    color,
    engine,
    blendStyle,
    outputFps,
    flowQuality,
    sourceFpsOverride,
    impactMarkers,
    ensureSourceUploaded,
  ]);

  const handleToggleImpactMarker = useCallback(() => {
    const t = currentSample.srcTime;
    setImpactMarkers((prev) => {
      const existing = prev.findIndex((m) => Math.abs(m - t) < 0.05);
      if (existing >= 0) return prev.filter((_, i) => i !== existing);
      return [...prev, Number(t.toFixed(3))].sort((a, b) => a - b);
    });
  }, [currentSample.srcTime]);

  const handleRemoveImpactMarker = useCallback((t: number) => {
    setImpactMarkers((prev) => prev.filter((m) => Math.abs(m - t) > 0.01));
  }, []);

  const handleSelectSegment = useCallback(
    (id: string) => {
      setSelectedSegmentId(id);
      const layout = timeMap.layouts.find((l) => l.segmentId === id);
      if (layout && (outTime < layout.outStart || outTime > layout.outEnd)) {
        setOutTime(layout.outStart);
      }
    },
    [timeMap.layouts, outTime]
  );

  // Global keyboard shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      if (e.key === 'Escape') {
        setShortcutsOpen(false);
        setIsCropping(false);
        return;
      }

      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) handleRedo();
        else handleUndo();
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        handleRedo();
        return;
      }

      if (!clip || exportOpen) return;

      if (e.code === 'Space') {
        e.preventDefault();
        setIsPlaying((p) => !p);
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        handleStepFrames(e.shiftKey ? -10 : -1);
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        handleStepFrames(e.shiftKey ? 10 : 1);
      } else if (e.key.toLowerCase() === 's') {
        e.preventDefault();
        handleSplitAtPlayhead();
      } else if (e.key.toLowerCase() === 'm') {
        e.preventDefault();
        handleToggleImpactMarker();
      } else if (e.key.toLowerCase() === 'c') {
        e.preventDefault();
        setCompareEnabled((v) => !v);
      } else if (e.key.toLowerCase() === 'l') {
        e.preventDefault();
        setLoopEnabled((v) => !v);
      } else if (e.key.toLowerCase() === 'e') {
        e.preventDefault();
        setIsPlaying(false);
        setExportOpen(true);
      } else if (
        (e.key === 'Delete' || e.key === 'Backspace') &&
        selectedSegment &&
        segments.length > 1
      ) {
        e.preventDefault();
        handleDeleteSegment(selectedSegment.id);
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    clip,
    exportOpen,
    selectedSegment,
    segments.length,
    handleUndo,
    handleRedo,
    handleStepFrames,
    handleSplitAtPlayhead,
    handleToggleImpactMarker,
    handleDeleteSegment,
  ]);

  // Helper so jumping to a specific marker uses output time safely
  const unusedJumpCheck = mapSrcToOutInSegment;
  void unusedJumpCheck;

  return (
    <div className="min-h-screen lg:h-screen flex flex-col bg-[#090B0E] text-[#F1F5F9] overflow-x-hidden select-none">
      <input
        ref={fileInputRef}
        type="file"
        accept="video/*,.mp4,.mov,.webm,.mkv"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) void handleFileSelected(f);
          e.target.value = '';
        }}
      />
      <input
        ref={addClipInputRef}
        type="file"
        accept="video/*,.mp4,.mov,.webm,.mkv"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) void handleAddClipFile(f);
          e.target.value = '';
        }}
      />
      <input
        ref={overlayInputRef}
        type="file"
        accept="video/*,.mp4,.mov,.webm,.mkv"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) void handleAddOverlayFile(f);
          e.target.value = '';
        }}
      />
      <input
        ref={audioInputRef}
        type="file"
        accept="audio/*,video/*,.mp3,.wav,.m4a,.aac,.ogg,.flac,.mp4,.webm"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) void handleAddAudioFile(f);
          e.target.value = '';
        }}
      />

      <TopBar
        activeTab={activeTab}
        onSelectTab={(tab) => {
          if (tab === 'atajos') {
            setShortcutsOpen(true);
            return;
          }
          setActiveTab(tab);
        }}
        hasClip={clip !== null}
        onExportClick={() => {
          setIsPlaying(false);
          setExportOpen(true);
        }}
      />

      {!clip ? (
        <UploadHero
          onFileSelected={(f) => void handleFileSelected(f)}
          onLoadDemo={() => void handleLoadDemo()}
          loadingDemo={loadingDemo}
          demoProgress={demoProgress}
          errorMsg={uploadError}
          savedDraft={savedDraft}
          restoringDraft={restoringDraft}
          onRestoreDraft={() => void handleRestoreDraft()}
          onDiscardDraft={() => void handleDiscardDraft()}
        />
      ) : (
        <div className="flex-1 min-h-0 flex flex-col">
          <div className="flex-1 min-h-0 flex flex-col lg:flex-row">
            <div className="flex-1 min-w-0 min-h-0 flex flex-col">
              <PreviewCanvas
                clip={activeClip ?? clip}
                srcTime={currentSample.srcTime}
                outTime={outTime}
                currentSpeed={currentSample.speed}
                currentSegment={currentSegment}
                effectiveFps={effectiveFps}
                outputFps={outputFps}
                needsFpsBoost={needsFpsBoost}
                isPlaying={isPlaying}
                loopEnabled={loopEnabled}
                muted={muted}
                engine={engine}
                blendStyle={blendStyle}
                flowQuality={flowQuality}
                aspect={currentAspect}
                color={currentColor}
                impactMarkers={impactMarkers}
                compareEnabled={compareEnabled}
                canDeleteSegment={segments.length > 1 && selectedSegment !== null}
                segmentCache={activeSegmentCache}
                previewVideoUrl={activeServerPreviewUrl}
                previewOutStart={activeSegmentOutStart}
                isCachingSegment={isCachingSegment}
                cacheProgress={cacheProgress}
                cacheLabel={cacheLabel}
                smoothableCount={smoothableSegments.length}
                overlays={overlays}
                selectedOverlayId={selectedOverlayId}
                audioTracks={audioTracks}
                onSelectOverlay={setSelectedOverlayId}
                onUpdateOverlay={handleUpdateOverlay}
                isCropping={isCropping}
                onToggleCropMode={(open) => {
                  if (open) {
                    setIsPlaying(false);
                    setEditingLightId(null);
                  }
                  setIsCropping(open);
                }}
                onChangeCrop={(patch: { mode?: AspectRatioMode; cropRect?: CropRect }) => {
                  setAspect((prev) => ({
                    ...prev,
                    ...(patch.mode !== undefined ? { mode: patch.mode } : {}),
                    ...(patch.cropRect !== undefined ? { cropRect: patch.cropRect } : {}),
                  }));
                }}
                editingLightId={editingLightId}
                onUpdateLight={handleUpdateLightOnCurrentSegment}
                nearKeyframe={Boolean(nearKeyframe)}
                hasKeyframes={(currentSegment?.keyframes?.length ?? 0) > 0}
                onToggleKeyframe={handleToggleKeyframe}
                onPreCacheSegment={() => void handlePreCacheSegment()}
                onTogglePlay={() => setIsPlaying((p) => !p)}
                onStepFrames={handleStepFrames}
                onSplit={handleSplitAtPlayhead}
                onDeleteSelected={handleDeleteSelected}
                onToggleImpact={handleToggleImpactMarker}
                onToggleLoop={() => setLoopEnabled((v) => !v)}
                onToggleMute={() => setMuted((v) => !v)}
                onToggleCompare={() => setCompareEnabled((v) => !v)}
                onReplaceClip={() => fileInputRef.current?.click()}
              />

              {activeTab === 'curva' && (
                <div className="shrink-0 border-t border-[#232A35] bg-[#0E1218] p-4 max-h-[320px] overflow-y-auto">
                  <VelocityCurve
                    segment={selectedSegment}
                    srcTime={currentSample.srcTime}
                    impactMarkers={impactMarkers}
                    onChangePoints={(next, preset) => {
                      if (!selectedSegment) return;
                      handleChangeSegmentCurve(selectedSegment.id, next, preset);
                    }}
                    onApplyPreset={handleApplyVelocityPreset}
                    compact
                  />
                </div>
              )}

              {activeTab === 'efectos' && selectedSegment && (() => {
                const selIdx = segments.findIndex((s) => s.id === selectedSegment.id);
                const selColor = getSegmentColor(selectedSegment, color);
                return (
                  <div className="shrink-0 border-t border-[#232A35] bg-[#0E1218] p-4">
                    <div className="max-w-[920px] mx-auto grid grid-cols-1 md:grid-cols-2 gap-5">
                      <div className="flex flex-col gap-3">
                        <span className="text-xs font-medium text-[#E2E8F0]">
                          Color · solo Clip {selIdx + 1}
                        </span>
                        <div className="grid grid-cols-3 sm:grid-cols-6 gap-1.5">
                          {COLOR_PRESETS.map((p) => (
                            <button
                              key={p.id}
                              type="button"
                              onClick={() =>
                                handleChangeSegmentColor(selectedSegment.id, {
                                  ...selColor,
                                  preset: p.id,
                                  ...p.values,
                                })
                              }
                              className={`py-2 px-2 rounded-md border text-xs font-medium cursor-pointer ${
                                selColor.preset === p.id
                                  ? 'border-[#F43F2C] bg-[#F43F2C]/12 text-white'
                                  : 'border-[#232A35] bg-[#141922] text-[#CBD5E1] hover:border-[#344052]'
                              }`}
                            >
                              {p.name}
                            </button>
                          ))}
                        </div>
                      </div>

                      <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 items-center">
                        <div className="flex flex-col gap-1.5">
                          <div className="flex justify-between text-[11px]">
                            <span className="text-[#CBD5E1]">Claridad 4K</span>
                            <span className="font-mono text-[#94A3B8] tabular-nums">
                              {Math.round((selColor.clarity ?? 0) * 100)}%
                            </span>
                          </div>
                          <input
                            type="range"
                            min={0}
                            max={1}
                            step={0.02}
                            value={selColor.clarity ?? 0}
                            onChange={(e) =>
                              handleChangeSegmentColor(selectedSegment.id, {
                                ...selColor,
                                preset: 'custom',
                                clarity: Number(e.target.value),
                              })
                            }
                            className="studio-slider accent-slider"
                          />
                        </div>
                        <div className="flex flex-col gap-1.5">
                          <div className="flex justify-between text-[11px]">
                            <span className="text-[#CBD5E1]">Motion Blur</span>
                            <span className="font-mono text-[#94A3B8] tabular-nums">
                              {Math.round(selColor.motionBlur * 100)}%
                            </span>
                          </div>
                          <input
                            type="range"
                            min={0}
                            max={1}
                            step={0.02}
                            value={selColor.motionBlur}
                            onChange={(e) =>
                              handleChangeSegmentColor(selectedSegment.id, {
                                ...selColor,
                                motionBlur: Number(e.target.value),
                              })
                            }
                            className="studio-slider"
                          />
                        </div>

                        <div className="flex flex-col gap-1.5">
                          <div className="flex justify-between text-[11px]">
                            <span className="text-[#CBD5E1]">Enfoque</span>
                            <span className="font-mono text-[#94A3B8] tabular-nums">
                              {Math.round(selColor.sharpen * 100)}%
                            </span>
                          </div>
                          <input
                            type="range"
                            min={0}
                            max={1}
                            step={0.02}
                            value={selColor.sharpen}
                            onChange={(e) =>
                              handleChangeSegmentColor(selectedSegment.id, {
                                ...selColor,
                                sharpen: Number(e.target.value),
                              })
                            }
                            className="studio-slider"
                          />
                        </div>

                        <div className="flex flex-col gap-1.5">
                          <div className="flex justify-between text-[11px]">
                            <span className="text-[#CBD5E1]">Pulso</span>
                            <span className="font-mono text-[#94A3B8] tabular-nums">
                              {Math.round(selColor.impactPulse * 100)}%
                            </span>
                          </div>
                          <input
                            type="range"
                            min={0}
                            max={1}
                            step={0.02}
                            value={selColor.impactPulse}
                            onChange={(e) =>
                              handleChangeSegmentColor(selectedSegment.id, {
                                ...selColor,
                                impactPulse: Number(e.target.value),
                              })
                            }
                            className="studio-slider accent-slider"
                          />
                        </div>
                      </div>
                    </div>
                  </div>
                );
              })()}
            </div>

            <Inspector
              clip={clip}
              mediaSources={mediaSources}
              engine={engine}
              blendStyle={blendStyle}
              flowQuality={flowQuality}
              sourceFpsOverride={sourceFpsOverride}
              outputFps={outputFps}
              aspect={aspect}
              color={color}
              segments={segments}
              selectedSegment={selectedSegment}
              isCachingSegment={isCachingSegment}
              cacheProgress={cacheProgress}
              cacheLabel={cacheLabel}
              smoothableCount={smoothableSegments.length}
              cachedSegmentIds={cachedSegmentIds}
              overlays={overlays}
              selectedOverlayId={selectedOverlayId}
              audioTracks={audioTracks}
              onAddClip={() => addClipInputRef.current?.click()}
              onDuplicateSegment={handleDuplicateSegment}
              onAddOverlay={() => overlayInputRef.current?.click()}
              onSelectOverlay={setSelectedOverlayId}
              onUpdateOverlay={handleUpdateOverlay}
              onDeleteOverlay={handleDeleteOverlay}
              onAddAudio={() => audioInputRef.current?.click()}
              onUpdateAudio={handleUpdateAudio}
              onDeleteAudio={handleDeleteAudio}
              onChangeEngine={setEngine}
              onChangeBlendStyle={setBlendStyle}
              onChangeFlowQuality={setFlowQuality}
              onChangeSourceFps={setSourceFpsOverride}
              onChangeOutputFps={setOutputFps}
              onChangeAspect={setAspect}
              isCropping={isCropping}
              onToggleCropMode={(open) => {
                if (open) {
                  setIsPlaying(false);
                  setEditingLightId(null);
                }
                setIsCropping(open);
              }}
              editingLightId={editingLightId}
              onChangeEditingLightId={setEditingLightId}
              onChangeSegmentAspect={handleChangeSegmentAspect}
              onChangeSegmentColor={handleChangeSegmentColor}
              onResetSegmentImage={handleResetSegmentImage}
              currentNormT={selectedNormT}
              nearKeyframe={nearSelectedKeyframe}
              onToggleKeyframe={handleToggleKeyframe}
              onJumpToKeyframe={handleJumpToKeyframe}
              onDeleteKeyframe={handleDeleteKeyframe}
              onApplyAutoKeyframes={handleApplyAutoKeyframes}
              onSelectSegment={handleSelectSegment}
              onDeleteSegment={handleDeleteSegment}
              onMoveSegment={handleMoveSegment}
              onChangeSegmentSpeed={handleChangeSegmentSpeed}
              onPreCacheSegment={() => void handlePreCacheSegment()}
              onOpenCurveTab={() => setActiveTab('curva')}
            />
          </div>

          <Timeline
            clip={clip}
            mediaSources={mediaSources}
            filmstripsById={filmstripsById}
            waveformsById={waveformsById}
            outTime={outTime}
            timeMap={timeMap}
            segments={segments}
            selectedSegmentId={selectedSegmentId}
            impactMarkers={impactMarkers}
            filmstrip={filmstrip}
            waveform={waveform}
            hasAudio={hasAudio}
            canUndo={past.length > 0}
            canRedo={future.length > 0}
            cachedSegmentIds={cachedSegmentIds}
            overlays={overlays}
            selectedOverlayId={selectedOverlayId}
            audioTracks={audioTracks}
            onAddClip={() => addClipInputRef.current?.click()}
            onDuplicateSegment={handleDuplicateSegment}
            onSelectOverlay={setSelectedOverlayId}
            onUpdateOverlay={handleUpdateOverlay}
            onDeleteOverlay={handleDeleteOverlay}
            onUpdateAudio={handleUpdateAudio}
            onDeleteAudio={handleDeleteAudio}
            onSeekOut={setOutTime}
            onSelectSegment={handleSelectSegment}
            onUpdateSegmentBounds={handleUpdateSegmentBounds}
            onMoveSegment={handleMoveSegment}
            onSplit={handleSplitAtPlayhead}
            onDeleteSelected={handleDeleteSelected}
            onUndo={handleUndo}
            onRedo={handleRedo}
            onRemoveImpactMarker={handleRemoveImpactMarker}
          />
        </div>
      )}

      {clip && (
        <ExportModal
          open={exportOpen}
          clip={clip}
          mediaSources={mediaSources}
          overlays={overlays}
          audioTracks={audioTracks}
          segments={segments}
          timeMap={timeMap}
          aspect={aspect}
          color={color}
          engine={engine}
          blendStyle={blendStyle}
          flowQuality={flowQuality}
          outputFps={outputFps}
          impactMarkers={impactMarkers}
          onChangeEngine={setEngine}
          onChangeOutputFps={setOutputFps}
          onChangeBlendStyle={setBlendStyle}
          ensureUploaded={ensureClipUploaded}
          ensureSourceUploaded={ensureSourceUploaded}
          ensureOverlayUploaded={ensureOverlayUploaded}
          ensureAudioUploaded={ensureAudioUploaded}
          onEnsureUploaded={(sourceId) =>
            setClip((prev) => (prev ? { ...prev, serverSourceId: sourceId } : prev))
          }
          onClose={() => setExportOpen(false)}
        />
      )}

      <ShortcutsModal open={shortcutsOpen} onClose={() => setShortcutsOpen(false)} />
      <OfflineIndicator />
    </div>
  );
}

export default App;
