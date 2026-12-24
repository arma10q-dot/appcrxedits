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
  AspectSettings,
  BlendStyle,
  ClipInfo,
  ClipSegment,
  ColorSettings,
  EngineMode,
  FlowQuality,
  OutputFpsOption,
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

function makeDefaultSegment(start: number, end: number): ClipSegment {
  return {
    id: `seg-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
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
  const cacheAbortRef = useRef<AbortController | null>(null);

  const [activeTab, setActiveTab] = useState<WorkspaceTab>('editor');
  const [clip, setClip] = useState<ClipInfo | null>(null);
  const [loadingDemo, setLoadingDemo] = useState(false);
  const [demoProgress, setDemoProgress] = useState(0);
  const [uploadError, setUploadError] = useState<string | null>(null);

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
  });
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

  const effectiveFps = clip
    ? sourceFpsOverride > 0
      ? sourceFpsOverride
      : clip.detectedFps
    : 60;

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
  }, [engine, blendStyle, flowQuality, sourceFpsOverride, outputFps, aspect.mode, aspect.blurFill]);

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

      // Start with ONE single untouched 1.00x clip — exact original quality!
      const initialSeg = makeDefaultSegment(0, newClip.duration);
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
      }).catch(() => {});

      extractWaveformPeaks(sourceForAudio, 260)
        .then(({ peaks, hasAudio: detectedAudio }) => {
          setWaveform(peaks);
          setHasAudio(detectedAudio);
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
      const clamped = clamp(speed, 0.05, 4.0);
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
        prev.map((s) => (s.id === id ? { ...s, ...patch } : s))
      );
      invalidateCacheFor(id);
    },
    [invalidateCacheFor]
  );

  const handleChangeSegmentColor = useCallback(
    (id: string, nextColor: ColorSettings) => {
      setSegments((prev) =>
        prev.map((s) => (s.id === id ? { ...s, color: cloneColorSettings(nextColor) } : s))
      );
      invalidateCacheFor(id);
    },
    [invalidateCacheFor]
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
              color: cloneColorSettings(DEFAULT_COLOR_SETTINGS),
            }
          : s
      );
      commitSegments(next);
      invalidateCacheFor(id);
    },
    [segments, commitSegments, invalidateCacheFor]
  );

  const handleCopyImageToAllSegments = useCallback(
    (id: string) => {
      const src = segments.find((s) => s.id === id);
      if (!src) return;
      const srcColor = cloneColorSettings(src.color);
      const next = segments.map((s) => ({
        ...s,
        zoom: src.zoom ?? 1,
        cropOffsetX: src.cropOffsetX ?? 0,
        cropOffsetY: src.cropOffsetY ?? 0,
        color: cloneColorSettings(srcColor),
      }));
      commitSegments(next);
      invalidateCacheFor();
    },
    [segments, commitSegments, invalidateCacheFor]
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

  // Generate real native ffmpeg MP4 preview of selected slow-motion or FPS-boosted clip
  const handlePreCacheSegment = useCallback(async () => {
    const targetSeg = selectedSegment ?? currentSegment;
    if (!clip || !targetSeg) return;
    if (isSegmentNativeSpeed(targetSeg) && outputFps <= effectiveFps + 4) return;

    cacheAbortRef.current?.abort();
    const ac = new AbortController();
    cacheAbortRef.current = ac;
    setIsPlaying(false);
    setIsCachingSegment(true);
    setCacheProgress(1);
    setCacheLabel('Preparando...');

    const layout = timeMap.layouts.find((l) => l.segmentId === targetSeg.id);

    try {
      let sourceId = clip.serverSourceId;
      if (!sourceId) {
        setCacheLabel('Subiendo clip...');
        sourceId = await ensureClipUploaded((pct) => setCacheProgress(pct), ac.signal);
      }

      setCacheLabel(engine === 'optical_flow' ? 'Flujo óptico...' : 'Mezcla suave...');
      setCacheProgress(2);

      const targetAspect = getSegmentAspect(targetSeg, aspect);
      const targetColor = getSegmentColor(targetSeg, color);

      const status = await startServerRender(
        {
          sourceId,
          segments: [targetSeg],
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
        (st) => setCacheProgress(st.percent),
        ac.signal
      );

      if (status.status === 'done' && status.fileUrl && !ac.signal.aborted) {
        setServerPreviews((prev) => {
          const next = new Map(prev);
          next.set(targetSeg.id, status.fileUrl!);
          return next;
        });
        if (layout) setOutTime(layout.outStart);
        setIsPlaying(true);
        return;
      }
    } catch {
      // Fall back to in-browser RAM cache only for slow-mo when server unreachable
      if (!isSegmentNativeSpeed(targetSeg)) {
        try {
          setCacheLabel('Suavizando en navegador...');
          const targetAspect = getSegmentAspect(targetSeg, aspect);
          const targetColor = getSegmentColor(targetSeg, color);
          const built = await buildSegmentPreviewCache({
            clip,
            segment: targetSeg,
            timeMap,
            aspect: targetAspect,
            color: targetColor,
            engine,
            flowQuality,
            effectiveFps,
            impactMarkers,
            signal: ac.signal,
            onProgress: (pct) => setCacheProgress(pct),
          });
          if (built && !ac.signal.aborted) {
            setRamCaches((prev) => {
              const next = new Map(prev);
              next.set(built.segmentId, built);
              return next;
            });
            setOutTime(built.outStart);
          }
        } catch {
          // ignore
        }
      }
    } finally {
      if (cacheAbortRef.current === ac) {
        setIsCachingSegment(false);
        setCacheLabel('');
      }
    }
  }, [
    clip,
    selectedSegment,
    currentSegment,
    timeMap,
    aspect,
    color,
    engine,
    blendStyle,
    outputFps,
    flowQuality,
    effectiveFps,
    impactMarkers,
    ensureClipUploaded,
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
    <div className="min-h-screen lg:h-screen flex flex-col bg-[#090B0E] text-[#F1F5F9] overflow-x-hidden">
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
        />
      ) : (
        <div className="flex-1 min-h-0 flex flex-col">
          <div className="flex-1 min-h-0 flex flex-col lg:flex-row">
            <div className="flex-1 min-w-0 min-h-0 flex flex-col">
              <PreviewCanvas
                clip={clip}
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
                aspect={getSegmentAspect(currentSegment, aspect)}
                color={getSegmentColor(currentSegment, color)}
                impactMarkers={impactMarkers}
                compareEnabled={compareEnabled}
                canDeleteSegment={segments.length > 1 && selectedSegment !== null}
                segmentCache={activeSegmentCache}
                previewVideoUrl={activeServerPreviewUrl}
                previewOutStart={activeSegmentOutStart}
                isCachingSegment={isCachingSegment}
                cacheProgress={cacheProgress}
                cacheLabel={cacheLabel}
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
                        <div className="grid grid-cols-4 gap-1.5">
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

                      <div className="grid grid-cols-3 gap-4 items-center">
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
              cachedSegmentIds={cachedSegmentIds}
              onChangeEngine={setEngine}
              onChangeBlendStyle={setBlendStyle}
              onChangeFlowQuality={setFlowQuality}
              onChangeSourceFps={setSourceFpsOverride}
              onChangeOutputFps={setOutputFps}
              onChangeAspect={setAspect}
              onChangeSegmentAspect={handleChangeSegmentAspect}
              onChangeSegmentColor={handleChangeSegmentColor}
              onResetSegmentImage={handleResetSegmentImage}
              onCopyImageToAllSegments={handleCopyImageToAllSegments}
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
