import { useEffect, useRef, useState } from 'react';
import { Upload, Film, Loader2, Download } from 'lucide-react';
import {
  downloadVideoVerified,
  fetchRecentExports,
  type RecentExportItem,
} from '../lib/serverApi';
import { formatBytes } from '../lib/timeMath';

interface UploadHeroProps {
  onFileSelected: (file: File) => void;
  onLoadDemo: () => void;
  loadingDemo: boolean;
  demoProgress: number;
  errorMsg: string | null;
}

export function UploadHero({
  onFileSelected,
  onLoadDemo,
  loadingDemo,
  demoProgress,
  errorMsg,
}: UploadHeroProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const [recentExports, setRecentExports] = useState<RecentExportItem[]>([]);
  const [downloadingId, setDownloadingId] = useState<string | null>(null);
  const [downloadPct, setDownloadPct] = useState(0);
  const [downloadErr, setDownloadErr] = useState<string | null>(null);

  useEffect(() => {
    void fetchRecentExports().then(setRecentExports);
  }, []);

  const handleRecoverDownload = async (item: RecentExportItem) => {
    setDownloadErr(null);
    setDownloadingId(item.id);
    setDownloadPct(1);
    try {
      await downloadVideoVerified(item.fileUrl, item.filename, (pct) => setDownloadPct(pct));
    } catch (err) {
      setDownloadErr(err instanceof Error ? err.message : 'No se pudo descargar el archivo.');
    } finally {
      setDownloadingId(null);
    }
  };

  const handleFiles = (files: FileList | null) => {
    if (!files || files.length === 0) return;
    const file = files[0];
    if (!file.type.startsWith('video/')) return;
    onFileSelected(file);
  };

  return (
    <main className="flex-1 flex flex-col items-center justify-center px-6 py-12 lg:py-16">
      <div className="w-full max-w-[960px] flex flex-col gap-10">
        <div className="flex flex-col gap-4 max-w-2xl">
          <p className="text-xs font-medium text-[#94A3B8] tracking-wide">
            60 FPS · 120 FPS · 240 FPS · Exportación MP4 sin marcas de agua
          </p>
          <h1
            className="text-[clamp(2rem,4vw,3.25rem)] font-bold tracking-[-0.03em] leading-[1.08] text-[#F1F5F9]"
            style={{ textWrap: 'balance' }}
          >
            Cámara lenta fluida al milisegundo para tus clips de Free Fire
          </h1>
          <p className="text-[15px] leading-relaxed text-[#94A3B8] max-w-[60ch]">
            Importa tu video grabado a 60, 120 o 240 FPS. Corta justo donde decidas, aplica cámara
            lenta con mezcla suave sin efecto agua y exporta en MP4 H.264 verificado.
          </p>
        </div>

        <div
          onDragOver={(e) => {
            e.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragging(false);
            handleFiles(e.dataTransfer.files);
          }}
          className={`rounded-xl border border-dashed p-10 lg:p-12 transition-colors flex flex-col items-center text-center gap-6 ${
            dragging
              ? 'border-[#F43F2C] bg-[#F43F2C]/8'
              : 'border-[#2D3645] bg-[#10141A] hover:border-[#3E495C]'
          }`}
        >
          <input
            ref={inputRef}
            type="file"
            accept="video/*,.mp4,.mov,.webm,.mkv"
            className="hidden"
            onChange={(e) => handleFiles(e.target.files)}
          />

          <div className="w-12 h-12 rounded-lg bg-[#171D26] border border-[#232A35] flex items-center justify-center text-[#F1F5F9]">
            <Upload className="w-5 h-5" aria-hidden="true" />
          </div>

          <div className="flex flex-col gap-1.5">
            <h2 className="text-lg font-semibold text-[#F1F5F9]">
              Arrastra tu clip aquí o selecciónalo desde tu dispositivo
            </h2>
            <p className="text-sm text-[#94A3B8]">
              Compatible con MP4, MOV y WebM. Todo se procesa localmente sin subir tus videos.
            </p>
          </div>

          {errorMsg && (
            <p className="text-sm font-medium text-[#FCA5A5]">{errorMsg}</p>
          )}

          <div className="flex flex-wrap items-center justify-center gap-3">
            <button
              type="button"
              onClick={() => inputRef.current?.click()}
              disabled={loadingDemo}
              className="px-5 py-2.5 text-sm font-semibold rounded-md bg-[#F43F2C] text-white hover:bg-[#FF5542] transition-colors cursor-pointer whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#F43F2C]"
            >
              Seleccionar clip
            </button>

            <button
              type="button"
              onClick={onLoadDemo}
              disabled={loadingDemo}
              className="inline-flex items-center gap-2 px-5 py-2.5 text-sm font-medium rounded-md border border-[#2D3645] bg-[#151A22] text-[#E2E8F0] hover:bg-[#1B222D] transition-colors cursor-pointer whitespace-nowrap shrink-0 disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#F43F2C]"
            >
              {loadingDemo ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                  <span className="tabular-nums">Generando práctica {demoProgress}%</span>
                </>
              ) : (
                <>
                  <Film className="w-4 h-4" aria-hidden="true" />
                  <span>Probar con clip de práctica</span>
                </>
              )}
            </button>
          </div>
        </div>

        {recentExports.length > 0 && (
          <div className="flex flex-col gap-2 pt-1">
            <div className="flex items-center justify-between text-xs text-[#94A3B8]">
              <span className="font-medium text-[#E2E8F0]">Exportaciones listas para recuperar</span>
              {downloadErr && <span className="text-[#FCA5A5]">{downloadErr}</span>}
            </div>
            <div className="flex flex-col divide-y divide-[#1D232E] border border-[#232A35] rounded-lg bg-[#10141A] overflow-hidden">
              {recentExports.map((item) => {
                const isBusy = downloadingId === item.id;
                return (
                  <div
                    key={item.id}
                    className="px-4 py-2.5 flex items-center justify-between gap-4 text-xs"
                  >
                    <div className="min-w-0 flex items-center gap-3">
                      <span className="font-mono text-[#E2E8F0] truncate">{item.filename}</span>
                      <span className="font-mono text-[#64748B] tabular-nums shrink-0">
                        {formatBytes(item.sizeBytes)}
                      </span>
                    </div>
                    <button
                      type="button"
                      disabled={downloadingId !== null}
                      onClick={() => void handleRecoverDownload(item)}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-[#F43F2C]/15 text-[#FF8575] hover:bg-[#F43F2C]/25 font-medium shrink-0 cursor-pointer disabled:opacity-60"
                    >
                      {isBusy ? (
                        <>
                          <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                          <span className="tabular-nums">{downloadPct}%</span>
                        </>
                      ) : (
                        <>
                          <Download className="w-3.5 h-3.5" aria-hidden="true" />
                          <span>Descargar MP4</span>
                        </>
                      )}
                    </button>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        <div className="grid grid-cols-1 md:grid-cols-3 gap-6 pt-2 border-t border-[#1D232E]">
          <div className="flex flex-col gap-1.5 pt-4">
            <h3 className="text-sm font-semibold text-[#F1F5F9]">Mezcla suave sin deformaciones</h3>
            <p className="text-xs leading-relaxed text-[#94A3B8]">
              Funde cuadros vecinos con enfoque nítido en estilos Seda, Nítida o Cine para evitar
              el efecto agua en bordes rápidos o números del HUD.
            </p>
          </div>
          <div className="flex flex-col gap-1.5 pt-4">
            <h3 className="text-sm font-semibold text-[#F1F5F9]">Corte exacto por fotograma</h3>
            <p className="text-xs leading-relaxed text-[#94A3B8]">
              Avanza de 1 en 1 cuadro, divide con la tecla S, elimina tramos vacíos y fija el
              marcador de impacto justo donde cae el disparo.
            </p>
          </div>
          <div className="flex flex-col gap-1.5 pt-4">
            <h3 className="text-sm font-semibold text-[#F1F5F9]">Exportación fotograma a fotograma</h3>
            <p className="text-xs leading-relaxed text-[#94A3B8]">
              Renderizado determinista a 30, 60 o 120 FPS en MP4 H.264 con hasta 50 Mbps y formato
              vertical 9:16 listo para TikTok o Reels.
            </p>
          </div>
        </div>
      </div>
    </main>
  );
}
