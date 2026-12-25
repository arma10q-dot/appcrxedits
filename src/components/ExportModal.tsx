import { useEffect, useMemo, useRef, useState } from 'react';
import { X, Download, CheckCircle2, AlertCircle, Loader2 } from 'lucide-react';
import type {
  AspectSettings,
  AudioTrackItem,
  BlendStyle,
  ClipInfo,
  ClipSegment,
  ColorSettings,
  EngineMode,
  ExportConfig,
  ExportProgress,
  FlowQuality,
  OutputFpsOption,
  OverlayItem,
  TimeMap,
} from '../types';
import {
  downloadVideoVerified,
  startServerRender,
  uploadClipToServer,
  type ServerAudioPayload,
  type ServerOverlayPayload,
  type ServerSegmentPayload,
} from '../lib/serverApi';
import { exportSlowMoVideo } from '../lib/exporter';
import { computeAspectDimensions } from '../lib/mediaUtils';
import { formatBytes, formatShortTime } from '../lib/timeMath';

interface ExportModalProps {
  open: boolean;
  clip: ClipInfo;
  mediaSources?: Record<string, ClipInfo>;
  overlays?: OverlayItem[];
  audioTracks?: AudioTrackItem[];
  segments: ClipSegment[];
  timeMap: TimeMap;
  aspect: AspectSettings;
  color: ColorSettings;
  engine: EngineMode;
  blendStyle: BlendStyle;
  flowQuality: FlowQuality;
  outputFps: OutputFpsOption;
  impactMarkers: number[];
  onChangeEngine?: (e: EngineMode) => void;
  onChangeOutputFps?: (fps: OutputFpsOption) => void;
  onChangeBlendStyle?: (b: BlendStyle) => void;
  ensureUploaded?: (onProgress?: (pct: number) => void, signal?: AbortSignal) => Promise<string>;
  ensureSourceUploaded?: (clipId: string, onProgress?: (pct: number) => void, signal?: AbortSignal) => Promise<string>;
  ensureOverlayUploaded?: (overlayId: string, onProgress?: (pct: number) => void, signal?: AbortSignal) => Promise<string>;
  ensureAudioUploaded?: (audioId: string, onProgress?: (pct: number) => void, signal?: AbortSignal) => Promise<string>;
  onEnsureUploaded?: (sourceId: string) => void;
  onClose: () => void;
}

export function ExportModal({
  open,
  clip,
  mediaSources,
  overlays = [],
  audioTracks = [],
  segments,
  timeMap,
  aspect,
  color,
  engine,
  blendStyle,
  flowQuality,
  outputFps,
  impactMarkers,
  onChangeEngine,
  onChangeOutputFps,
  onChangeBlendStyle,
  ensureUploaded,
  ensureSourceUploaded,
  ensureOverlayUploaded,
  ensureAudioUploaded,
  onEnsureUploaded,
  onClose,
}: ExportModalProps) {
  const [config, setConfig] = useState<ExportConfig>({
    fps: outputFps,
    resolution: 'original',
    bitrateMbps: 32,
    includeAudio: false,
    engine,
    blendStyle,
    flowQuality,
  });
  const [progress, setProgress] = useState<ExportProgress | null>(null);
  const [downloadingPct, setDownloadingPct] = useState<number | null>(null);
  const [downloadErr, setDownloadErr] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const prevOpenRef = useRef(false);

  // Every time the Export modal is opened fresh, clear any previous finished export
  // and sync the latest editor engine, blend style, quality, and FPS!
  useEffect(() => {
    const justOpened = open && !prevOpenRef.current;
    prevOpenRef.current = open;
    if (justOpened) {
      setProgress(null);
      setDownloadingPct(null);
      setDownloadErr(null);
      setConfig((prev) => ({
        ...prev,
        engine,
        blendStyle,
        flowQuality,
        fps: outputFps,
        includeAudio: clip.hasAudio,
      }));
    }
  }, [open, engine, blendStyle, flowQuality, outputFps, clip.hasAudio]);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  const dims = useMemo(
    () => computeAspectDimensions(clip.width, clip.height, aspect.mode, config.resolution, aspect.cropRect),
    [clip.width, clip.height, aspect.mode, config.resolution, aspect.cropRect]
  );

  const megapixels = useMemo(
    () => ((dims.width * dims.height) / 1_000_000).toFixed(1),
    [dims.width, dims.height]
  );

  const estBytes = useMemo(
    () => Math.round((config.bitrateMbps * 1_000_000 * timeMap.totalOutDuration) / 8),
    [config.bitrateMbps, timeMap.totalOutDuration]
  );

  if (!open) return null;

  const isRunning =
    progress?.phase === 'preparing' ||
    progress?.phase === 'rendering' ||
    progress?.phase === 'encoding';

  const handleStart = async () => {
    const ac = new AbortController();
    abortRef.current = ac;

    setProgress({
      phase: 'preparing',
      currentFrame: 0,
      totalFrames: Math.round(timeMap.totalOutDuration * config.fps),
      percent: 2,
      etaSeconds: null,
      message:
        config.engine === 'optical_flow'
          ? 'Preparando motor de flujo óptico...'
          : 'Preparando motor de mezcla suave...',
    });

    try {
      // Ensure primary clip and all extra clips/overlays/audio are uploaded
      let sourceId = clip.serverSourceId;
      if (!sourceId) {
        const onUploadProgress = (pct: number) => {
          setProgress({
            phase: 'preparing',
            currentFrame: 0,
            totalFrames: Math.round(timeMap.totalOutDuration * config.fps),
            percent: Math.max(1, Math.min(99, pct)),
            etaSeconds: null,
            message: `Subiendo clip principal... ${pct}%`,
          });
        };
        onUploadProgress(1);

        if (ensureUploaded) {
          sourceId = await ensureUploaded(onUploadProgress, ac.signal);
        } else {
          const blob: Blob = clip.file ? clip.file : await fetch(clip.url).then((r) => r.blob());
          const uploaded = await uploadClipToServer(blob, clip.name, onUploadProgress, ac.signal);
          sourceId = uploaded.sourceId;
        }
        onEnsureUploaded?.(sourceId);
      }

      // Resolve per-segment serverSourceId for multi-clip timelines
      const resolvedSegments: ServerSegmentPayload[] = [];
      for (const seg of segments) {
        const segClipId = seg.sourceClipId || clip.id;
        let segServerId =
          segClipId === clip.id
            ? sourceId
            : mediaSources?.[segClipId]?.serverSourceId;
        if (!segServerId && ensureSourceUploaded && segClipId !== clip.id) {
          const segName = mediaSources?.[segClipId]?.name || 'clip';
          segServerId = await ensureSourceUploaded(
            segClipId,
            (pct) =>
              setProgress({
                phase: 'preparing',
                currentFrame: 0,
                totalFrames: Math.round(timeMap.totalOutDuration * config.fps),
                percent: Math.max(1, Math.min(99, pct)),
                etaSeconds: null,
                message: `Subiendo ${segName}... ${pct}%`,
              }),
            ac.signal
          );
        }
        resolvedSegments.push({ ...seg, serverSourceId: segServerId || sourceId });
      }

      // Upload overlays
      const overlayPayloads: ServerOverlayPayload[] = [];
      for (const ov of overlays) {
        let ovServerId = ov.serverSourceId;
        if (!ovServerId && ensureOverlayUploaded) {
          ovServerId = await ensureOverlayUploaded(
            ov.id,
            (pct) =>
              setProgress({
                phase: 'preparing',
                currentFrame: 0,
                totalFrames: Math.round(timeMap.totalOutDuration * config.fps),
                percent: Math.max(1, Math.min(99, pct)),
                etaSeconds: null,
                message: `Subiendo superposición... ${pct}%`,
              }),
            ac.signal
          );
        }
        if (ovServerId) {
          overlayPayloads.push({
            serverSourceId: ovServerId,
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
        }
      }

      // Upload extra audio tracks
      const audioPayloads: ServerAudioPayload[] = [];
      for (const tr of audioTracks) {
        let trServerId = tr.serverSourceId;
        if (!trServerId && ensureAudioUploaded) {
          trServerId = await ensureAudioUploaded(
            tr.id,
            (pct) =>
              setProgress({
                phase: 'preparing',
                currentFrame: 0,
                totalFrames: Math.round(timeMap.totalOutDuration * config.fps),
                percent: Math.max(1, Math.min(99, pct)),
                etaSeconds: null,
                message: `Subiendo audio... ${pct}%`,
              }),
            ac.signal
          );
        }
        if (trServerId) {
          audioPayloads.push({
            serverSourceId: trServerId,
            timelineStart: tr.timelineStart,
            srcStart: tr.srcStart,
            srcEnd: tr.srcEnd,
            volume: tr.volume,
            muted: tr.muted,
          });
        }
      }

      const finalStatus = await startServerRender(
        {
          sourceId,
          segments: resolvedSegments,
          engine: config.engine,
          blendStyle: config.blendStyle,
          flowQuality: config.flowQuality,
          outFps: config.fps,
          resolution: config.resolution,
          bitrateMbps: config.bitrateMbps,
          aspect: {
            mode: aspect.mode,
            blurFill: aspect.blurFill,
            cropOffsetX: aspect.cropOffsetX,
            cropOffsetY: aspect.cropOffsetY,
            zoom: aspect.zoom,
            cropRect: aspect.cropRect,
          },
          color,
          includeAudio: config.includeAudio,
          overlays: overlayPayloads,
          audioTracks: audioPayloads,
          isPreview: false,
          filenameBase: clip.name,
        },
        (st) => {
          setProgress({
            phase:
              st.status === 'done'
                ? 'done'
                : st.status === 'error'
                  ? 'error'
                  : st.status === 'cancelled'
                    ? 'cancelled'
                    : st.percent >= 95
                      ? 'encoding'
                      : 'rendering',
            currentFrame: Math.round((st.percent / 100) * Math.round(timeMap.totalOutDuration * config.fps)),
            totalFrames: Math.round(timeMap.totalOutDuration * config.fps),
            percent: st.percent,
            etaSeconds: st.etaSeconds,
            message: st.phase || 'Procesando...',
            outputUrl: st.fileUrl,
            outputFormat: 'MP4 (H.264)',
            outputSizeBytes: st.outputSizeBytes,
            outputFilename: st.outputFilename,
          });
        },
        ac.signal
      );

      if (finalStatus.status === 'error') {
        throw new Error(finalStatus.error || 'Error en el servidor de video.');
      }
    } catch (err) {
      if (ac.signal.aborted) {
        setProgress({
          phase: 'cancelled',
          currentFrame: 0,
          totalFrames: 0,
          percent: 0,
          etaSeconds: null,
          message: 'Exportación cancelada.',
        });
        return;
      }

      // Only fall back to browser WebCodecs if server is genuinely unreachable
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes('Failed to fetch')) {
        await exportSlowMoVideo({
          clip,
          segments,
          timeMap,
          aspect,
          color,
          impactMarkers,
          config,
          signal: ac.signal,
          onProgress: (p) => setProgress(p),
        });
        return;
      }

      setProgress({
        phase: 'error',
        currentFrame: 0,
        totalFrames: 0,
        percent: 0,
        etaSeconds: null,
        message: msg,
      });
    }
  };

  const handleCancel = () => {
    abortRef.current?.abort();
  };

  const handleClose = () => {
    if (isRunning) return;
    onClose();
  };

  const handleVerifiedDownload = async () => {
    if (!progress?.outputUrl) return;
    setDownloadErr(null);
    setDownloadingPct(1);
    try {
      await downloadVideoVerified(
        progress.outputUrl,
        progress.outputFilename ?? 'freefire_slowmo.mp4',
        (pct) => setDownloadingPct(pct)
      );
      setDownloadingPct(null);
    } catch (err) {
      setDownloadingPct(null);
      setDownloadErr(
        err instanceof Error ? err.message : 'No se pudo descargar el archivo MP4.'
      );
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/70 backdrop-blur-[2px] flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="export-title"
      onClick={handleClose}
    >
      <div
        className="w-full max-w-[560px] rounded-xl border border-[#2A3342] bg-[#10141A] shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-5 py-4 border-b border-[#1D232E] flex items-center justify-between gap-4">
          <div>
            <h2 id="export-title" className="text-base font-semibold text-[#F1F5F9]">
              Exportar cámara lenta
            </h2>
            <p className="text-xs text-[#94A3B8] mt-0.5 tabular-nums">
              {dims.width}×{dims.height} ({megapixels} MP) · {config.fps} FPS · {formatShortTime(timeMap.totalOutDuration)} · MP4 H.264
            </p>
          </div>
          <button
            type="button"
            onClick={handleClose}
            disabled={isRunning}
            className="w-8 h-8 rounded-md flex items-center justify-center text-[#94A3B8] hover:text-white hover:bg-[#1B222D] disabled:opacity-40 cursor-pointer"
          >
            <X className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>

        <div className="p-5 flex flex-col gap-5">
          {progress?.phase === 'done' && progress.outputUrl ? (
            <div className="flex flex-col gap-4">
              <div className="flex items-start gap-2.5 text-sm text-[#E2E8F0]">
                <CheckCircle2 className="w-5 h-5 text-[#22C55E] shrink-0 mt-0.5" aria-hidden="true" />
                <div>
                  <div className="font-semibold">Video listo para descargar</div>
                  <div className="text-xs text-[#94A3B8] mt-0.5 tabular-nums">
                    {progress.outputFormat} · {formatBytes(progress.outputSizeBytes ?? 0)}
                  </div>
                </div>
              </div>

              <video
                src={progress.outputUrl}
                controls
                loop
                playsInline
                autoPlay
                className="w-full max-h-[280px] rounded-lg border border-[#232A35] bg-black"
              />

              {downloadErr && (
                <p className="text-xs text-[#FCA5A5]">{downloadErr}</p>
              )}

              <div className="flex items-center justify-end gap-2">
                <button
                  type="button"
                  disabled={downloadingPct !== null}
                  onClick={() => {
                    setDownloadErr(null);
                    setProgress(null);
                  }}
                  className="px-4 py-2 text-xs font-medium rounded-md border border-[#2D3645] text-[#E2E8F0] hover:bg-[#1B222D] disabled:opacity-50 cursor-pointer"
                >
                  Exportar de nuevo
                </button>
                <button
                  type="button"
                  disabled={downloadingPct !== null}
                  onClick={() => void handleVerifiedDownload()}
                  className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold rounded-md bg-[#F43F2C] text-white hover:bg-[#FF5542] disabled:opacity-70 cursor-pointer"
                >
                  {downloadingPct !== null ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                      <span className="tabular-nums">Descargando {downloadingPct}%</span>
                    </>
                  ) : (
                    <>
                      <Download className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>Descargar MP4</span>
                    </>
                  )}
                </button>
              </div>
            </div>
          ) : (
            <>
              {/* Engine selector right inside export */}
              <div className="flex flex-col gap-2">
                <span className="text-xs font-medium text-[#E2E8F0]">Interpolación de cámara lenta</span>
                <div className="grid grid-cols-3 gap-1.5">
                  {(
                    [
                      { id: 'frame_blend', label: 'Mezcla suave' },
                      { id: 'optical_flow', label: 'Flujo óptico' },
                      { id: 'exact', label: 'Sin interpolación' },
                    ] as { id: EngineMode; label: string }[]
                  ).map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      disabled={isRunning}
                      onClick={() => {
                        setConfig({ ...config, engine: opt.id });
                        onChangeEngine?.(opt.id);
                      }}
                      className={`py-2 px-2 rounded-md border text-xs font-medium transition-colors cursor-pointer disabled:opacity-50 ${
                        config.engine === opt.id
                          ? 'border-[#F43F2C] bg-[#F43F2C]/12 text-white'
                          : 'border-[#232A35] bg-[#141922] text-[#CBD5E1] hover:border-[#344052]'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>

                {config.engine === 'frame_blend' && (
                  <div className="grid grid-cols-3 gap-1.5 mt-0.5">
                    {(
                      [
                        { id: 'seda', label: 'Estilo: Seda' },
                        { id: 'nitida', label: 'Estilo: Nítida' },
                        { id: 'cine', label: 'Estilo: Cine' },
                      ] as { id: BlendStyle; label: string }[]
                    ).map((b) => (
                      <button
                        key={b.id}
                        type="button"
                        disabled={isRunning}
                        onClick={() => {
                          setConfig({ ...config, blendStyle: b.id });
                          onChangeBlendStyle?.(b.id);
                        }}
                        className={`py-1.5 px-2 rounded-md border text-[11px] font-medium transition-colors cursor-pointer disabled:opacity-50 ${
                          config.blendStyle === b.id
                            ? 'border-[#3B475C] bg-[#1D2531] text-white'
                            : 'border-[#1E2530] bg-[#0F141C] text-[#94A3B8] hover:text-white'
                        }`}
                      >
                        {b.label}
                      </button>
                    ))}
                  </div>
                )}

                {config.engine === 'exact' && (
                  <p className="text-[11px] text-[#FBBF24]">
                    Sin interpolación los fotogramas se repetirán en cámara lenta. Usa «Mezcla
                    suave» para movimiento fluido sin efecto agua.
                  </p>
                )}
              </div>

              {/* Output FPS */}
              <div className="flex flex-col gap-2">
                <span className="text-xs font-medium text-[#E2E8F0]">FPS de salida</span>
                <div className="grid grid-cols-4 gap-1.5">
                  {([30, 60, 120, 240] as OutputFpsOption[]).map((fps) => (
                    <button
                      key={fps}
                      type="button"
                      disabled={isRunning}
                      onClick={() => {
                        setConfig({ ...config, fps });
                        if (fps >= 60) onChangeOutputFps?.(fps);
                      }}
                      className={`py-2 rounded-md border text-xs font-medium tabular-nums cursor-pointer disabled:opacity-50 ${
                        config.fps === fps
                          ? 'border-[#F43F2C] bg-[#F43F2C]/12 text-white'
                          : 'border-[#232A35] bg-[#141922] text-[#CBD5E1] hover:border-[#344052]'
                      }`}
                    >
                      {fps} FPS
                    </button>
                  ))}
                </div>
                {config.fps === 240 && (
                  <p className="text-[11px] text-[#94A3B8]">
                    240 FPS es ideal para CapCut, VLC o cámaras lentas; si el reproductor básico de
                    Windows no lo abre, exporta en 60 o 120 FPS.
                  </p>
                )}
              </div>

              {/* Resolution */}
              <div className="flex flex-col gap-2">
                <span className="text-xs font-medium text-[#E2E8F0]">Resolución</span>
                <div className="grid grid-cols-5 gap-1.5">
                  {(
                    [
                      { id: 'original', label: 'Original' },
                      { id: '720p', label: '720p' },
                      { id: '1080p', label: '1080p' },
                      { id: '1440p', label: '1440p' },
                      { id: '2160p', label: '4K' },
                    ] as { id: ExportConfig['resolution']; label: string }[]
                  ).map((r) => (
                    <button
                      key={r.id}
                      type="button"
                      disabled={isRunning}
                      onClick={() => setConfig({ ...config, resolution: r.id })}
                      className={`py-2 rounded-md border text-xs font-medium cursor-pointer disabled:opacity-50 ${
                        config.resolution === r.id
                          ? 'border-[#F43F2C] bg-[#F43F2C]/12 text-white'
                          : 'border-[#232A35] bg-[#141922] text-[#CBD5E1] hover:border-[#344052]'
                      }`}
                    >
                      {r.label}
                    </button>
                  ))}
                </div>
                <p className="text-[11px] text-[#64748B]">
                  {config.resolution === 'original'
                    ? 'Original conserva el 100% de los megapíxeles reales de tu clip sin reducir calidad.'
                    : `Saldrá en ${dims.width}×${dims.height} (${megapixels} MP).`}
                </p>
              </div>

              {/* Bitrate + Audio */}
              <div className="flex flex-col gap-2">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-medium text-[#E2E8F0]">Calidad</span>
                  <span className="font-mono text-[#94A3B8] tabular-nums">
                    ~{formatBytes(estBytes)} estimados
                  </span>
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5">
                  {(
                    [
                      { mbps: 18, label: 'Alta (18M)' },
                      { mbps: 32, label: 'Ultra (32M)' },
                      { mbps: 50, label: 'Máxima (50M)' },
                      { mbps: 80, label: 'Estudio (80M)' },
                    ] as { mbps: 18 | 32 | 50 | 80; label: string }[]
                  ).map((b) => (
                    <button
                      key={b.mbps}
                      type="button"
                      disabled={isRunning}
                      onClick={() => setConfig({ ...config, bitrateMbps: b.mbps })}
                      className={`py-2 px-2 rounded-md border text-xs font-medium cursor-pointer disabled:opacity-50 ${
                        config.bitrateMbps === b.mbps
                          ? 'border-[#F43F2C] bg-[#F43F2C]/12 text-white'
                          : 'border-[#232A35] bg-[#141922] text-[#CBD5E1] hover:border-[#344052]'
                      }`}
                    >
                      {b.label}
                    </button>
                  ))}
                </div>

                {(clip.hasAudio || overlays.some((o) => o.hasAudio && !o.muted) || audioTracks.some((a) => !a.muted)) && (
                  <label className="mt-1 flex items-center justify-between text-xs text-[#CBD5E1] cursor-pointer">
                    <span>Conservar audio (silencia clips &lt; 0.5×)</span>
                    <input
                      type="checkbox"
                      checked={config.includeAudio}
                      disabled={isRunning}
                      onChange={(e) =>
                        setConfig({ ...config, includeAudio: e.target.checked })
                      }
                      className="accent-[#F43F2C] w-4 h-4 cursor-pointer"
                    />
                  </label>
                )}
              </div>

              {progress && (
                <div className="flex flex-col gap-2 pt-2 border-t border-[#1D232E]">
                  <div className="flex items-center justify-between text-xs">
                    <span className="inline-flex items-center gap-2 text-[#E2E8F0]">
                      {isRunning && (
                        <Loader2 className="w-3.5 h-3.5 animate-spin text-[#F43F2C]" aria-hidden="true" />
                      )}
                      {progress.phase === 'error' && (
                        <AlertCircle className="w-3.5 h-3.5 text-[#EF4444]" aria-hidden="true" />
                      )}
                      <span>{progress.message}</span>
                    </span>
                    <span className="font-mono text-[#94A3B8] tabular-nums">
                      {progress.percent}%
                    </span>
                  </div>
                  <div className="w-full h-1.5 rounded-full bg-[#1C232E] overflow-hidden">
                    <div
                      className={`h-full transition-all duration-200 ${
                        progress.phase === 'error' ? 'bg-[#EF4444]' : 'bg-[#F43F2C]'
                      }`}
                      style={{ width: `${progress.percent}%` }}
                    />
                  </div>
                  {isRunning && progress.etaSeconds !== null && (
                    <div className="flex justify-end font-mono text-[11px] text-[#64748B] tabular-nums">
                      Restante ~{Math.max(1, Math.round(progress.etaSeconds))}s
                    </div>
                  )}
                </div>
              )}

              <div className="flex items-center justify-end gap-2 pt-1">
                {isRunning ? (
                  <button
                    type="button"
                    onClick={handleCancel}
                    className="px-4 py-2 text-xs font-medium rounded-md border border-[#3A4558] text-[#E2E8F0] hover:bg-[#1B222D] cursor-pointer"
                  >
                    Cancelar
                  </button>
                ) : (
                  <>
                    <button
                      type="button"
                      onClick={handleClose}
                      className="px-4 py-2 text-xs font-medium rounded-md border border-[#2D3645] text-[#CBD5E1] hover:bg-[#1B222D] cursor-pointer"
                    >
                      Cerrar
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleStart()}
                      className="px-5 py-2 text-xs font-semibold rounded-md bg-[#F43F2C] text-white hover:bg-[#FF5542] cursor-pointer"
                    >
                      Iniciar exportación
                    </button>
                  </>
                )}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
