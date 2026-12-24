import type {
  AspectSettings,
  BlendStyle,
  ClipSegment,
  ColorSettings,
  EngineMode,
  FlowQuality,
  OutputFpsOption,
} from '../types';

export interface ServerUploadResult {
  sourceId: string;
  width: number;
  height: number;
  duration: number;
  detectedFps: number;
  hasAudio: boolean;
  codec: string;
}

export interface ServerJobStatus {
  id: string;
  status: 'queued' | 'running' | 'done' | 'error' | 'cancelled';
  percent: number;
  phase: string;
  etaSeconds: number | null;
  error?: string;
  outputSizeBytes?: number;
  outputFilename?: string;
  fileUrl?: string;
}

export interface ServerRenderPayload {
  sourceId: string;
  segments: ClipSegment[];
  engine: EngineMode;
  blendStyle: BlendStyle;
  flowQuality: FlowQuality;
  outFps: OutputFpsOption;
  resolution: 'original' | '720p' | '1080p' | '1440p';
  bitrateMbps: number;
  aspect: AspectSettings;
  color: ColorSettings;
  includeAudio?: boolean;
  isPreview?: boolean;
  filenameBase?: string;
}

const CHUNK_SIZE = 3 * 1024 * 1024; // 3 MB chunks safely bypass proxy body size limits

async function readErrorMessage(res: Response, fallback: string): Promise<string> {
  const text = await res.text().catch(() => '');
  if (!text) return `${fallback} (HTTP ${res.status})`;
  try {
    const parsed = JSON.parse(text) as { error?: string };
    return parsed.error || `${fallback} (HTTP ${res.status})`;
  } catch {
    return `${fallback} (HTTP ${res.status})`;
  }
}

/**
 * Chunked upload with automatic retry and live progress callback.
 * Handles 100MB-500MB BlueStacks recordings cleanly through Cloud Run / iframe proxies!
 */
export async function uploadClipToServer(
  fileOrBlob: File | Blob,
  filename: string,
  onProgress?: (percent: number) => void,
  signal?: AbortSignal
): Promise<ServerUploadResult> {
  const totalSize = fileOrBlob.size;

  const initRes = await fetch('/api/upload/init', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ filename, totalSize }),
    signal,
  });
  if (!initRes.ok) {
    throw new Error(await readErrorMessage(initRes, 'No se pudo iniciar la subida'));
  }
  const { uploadId } = (await initRes.json()) as { uploadId: string };

  let offset = 0;
  while (offset < totalSize) {
    if (signal?.aborted) throw new Error('Subida cancelada.');
    const end = Math.min(totalSize, offset + CHUNK_SIZE);
    const chunk = fileOrBlob.slice(offset, end);

    let uploaded = false;
    let lastErr: Error | null = null;

    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const chunkRes = await fetch(`/api/upload/chunk/${uploadId}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/octet-stream' },
          body: chunk,
          signal,
        });
        if (!chunkRes.ok) {
          throw new Error(await readErrorMessage(chunkRes, 'Error enviando parte del video'));
        }
        uploaded = true;
        break;
      } catch (err) {
        if (signal?.aborted) throw new Error('Subida cancelada.');
        lastErr = err instanceof Error ? err : new Error(String(err));
        await new Promise((r) => setTimeout(r, 400 * (attempt + 1)));
      }
    }

    if (!uploaded) {
      throw lastErr || new Error('Error enviando fragmento del video.');
    }

    offset = end;
    onProgress?.(Math.min(99, Math.round((offset / Math.max(1, totalSize)) * 100)));
  }

  const completeRes = await fetch(`/api/upload/complete/${uploadId}`, {
    method: 'POST',
    signal,
  });
  if (!completeRes.ok) {
    throw new Error(await readErrorMessage(completeRes, 'No se pudo analizar el video'));
  }

  onProgress?.(100);
  return completeRes.json() as Promise<ServerUploadResult>;
}

export async function startServerRender(
  payload: ServerRenderPayload,
  onProgress: (status: ServerJobStatus) => void,
  signal?: AbortSignal
): Promise<ServerJobStatus> {
  const startRes = await fetch('/api/render', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    signal,
  });
  if (!startRes.ok) {
    throw new Error(await readErrorMessage(startRes, 'No se pudo iniciar el renderizado'));
  }

  const { jobId } = (await startRes.json()) as { jobId: string };

  const onAbort = () => {
    fetch(`/api/jobs/${jobId}/cancel`, { method: 'POST' }).catch(() => {});
  };
  signal?.addEventListener('abort', onAbort, { once: true });

  try {
    while (true) {
      if (signal?.aborted) {
        return {
          id: jobId,
          status: 'cancelled',
          percent: 0,
          phase: 'Cancelado.',
          etaSeconds: null,
        };
      }

      const pollRes = await fetch(`/api/jobs/${jobId}`, { cache: 'no-store' });
      if (!pollRes.ok) {
        throw new Error('Se perdió el estado del renderizado.');
      }
      const status = (await pollRes.json()) as ServerJobStatus;
      onProgress(status);

      if (status.status === 'done' || status.status === 'error' || status.status === 'cancelled') {
        return status;
      }

      await new Promise((r) => setTimeout(r, 250));
    }
  } finally {
    signal?.removeEventListener('abort', onAbort);
  }
}

export interface RecentExportItem {
  id: string;
  filename: string;
  sizeBytes: number;
  createdAt: number;
  fileUrl: string;
}

export async function fetchRecentExports(): Promise<RecentExportItem[]> {
  try {
    const res = await fetch('/api/recent-exports', { cache: 'no-store' });
    if (!res.ok) return [];
    const data = (await res.json()) as { exports?: RecentExportItem[] };
    return Array.isArray(data.exports) ? data.exports : [];
  } catch {
    return [];
  }
}

const DOWNLOAD_CHUNK_SIZE = 3 * 1024 * 1024; // 3 MB chunks safely bypass Cloud Run 32 MB response cap

/**
 * Downloads an MP4 via verified HTTP Range chunks, checks the `ftyp` magic box,
 * verifies exact final byte count, and only then saves to the user's computer.
 * Prevents saving a 404 JSON or truncated proxy response as a corrupt `.mp4`!
 */
export async function downloadVideoVerified(
  fileUrl: string,
  filename: string,
  onProgress?: (percent: number) => void,
  signal?: AbortSignal
): Promise<void> {
  const chunks: ArrayBuffer[] = [];
  let offset = 0;
  let totalBytes = -1;

  while (totalBytes === -1 || offset < totalBytes) {
    if (signal?.aborted) throw new Error('Descarga cancelada.');
    const end =
      totalBytes === -1
        ? offset + DOWNLOAD_CHUNK_SIZE - 1
        : Math.min(totalBytes - 1, offset + DOWNLOAD_CHUNK_SIZE - 1);

    let chunkBuf: ArrayBuffer | null = null;
    let lastErr: Error | null = null;

    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const res = await fetch(fileUrl, {
          headers: { Range: `bytes=${offset}-${end}` },
          cache: 'no-store',
          signal,
        });
        if (!res.ok) {
          throw new Error(await readErrorMessage(res, 'No se pudo descargar el video'));
        }
        const ct = (res.headers.get('content-type') || '').toLowerCase();
        if (!ct.includes('video/')) {
          throw new Error('El servidor no devolvió un archivo MP4 válido.');
        }

        const cr = res.headers.get('content-range');
        if (cr) {
          const m = /bytes\s+\d+-\d+\/(\d+)/i.exec(cr);
          if (m) totalBytes = parseInt(m[1], 10);
        } else if (totalBytes === -1) {
          const cl = res.headers.get('content-length');
          if (cl) totalBytes = parseInt(cl, 10);
        }

        const ab = await res.arrayBuffer();
        if (ab.byteLength === 0) {
          throw new Error('Fragmento vacío durante la descarga.');
        }
        chunkBuf = ab;
        break;
      } catch (err) {
        if (signal?.aborted) throw new Error('Descarga cancelada.');
        lastErr = err instanceof Error ? err : new Error(String(err));
        await new Promise((r) => setTimeout(r, 400 * (attempt + 1)));
      }
    }

    if (!chunkBuf) {
      throw lastErr || new Error('Error descargando fragmento del video.');
    }

    // Validate genuine MP4 header on the very first chunk (`ftyp` at byte offset 4..7)
    if (offset === 0) {
      const head = new Uint8Array(chunkBuf, 0, Math.min(12, chunkBuf.byteLength));
      const boxType =
        head.length >= 8
          ? String.fromCharCode(head[4], head[5], head[6], head[7])
          : '';
      if (boxType !== 'ftyp') {
        throw new Error('El archivo recibido no tiene una cabecera MP4 válida.');
      }
    }

    chunks.push(chunkBuf);
    offset += chunkBuf.byteLength;

    if (totalBytes === -1) {
      totalBytes = offset;
    }
    onProgress?.(Math.min(99, Math.round((offset / Math.max(1, totalBytes)) * 100)));
  }

  if (offset !== totalBytes) {
    throw new Error('La descarga quedó incompleta. Vuelve a intentarlo.');
  }

  const blob = new Blob(chunks, { type: 'video/mp4' });
  const blobUrl = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = blobUrl;
  a.download = filename.endsWith('.mp4') ? filename : `${filename}.mp4`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(blobUrl), 60_000);
  onProgress?.(100);
}
