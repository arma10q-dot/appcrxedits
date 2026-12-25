import { useRef, useState } from 'react';
import { Upload, Film, Loader2, History, RotateCcw, Trash2 } from 'lucide-react';
import type { SavedDraftMeta } from '../lib/projectAutosave';

interface UploadHeroProps {
  onFileSelected: (file: File) => void;
  onLoadDemo: () => void;
  loadingDemo: boolean;
  demoProgress: number;
  errorMsg: string | null;
  savedDraft?: SavedDraftMeta | null;
  restoringDraft?: boolean;
  onRestoreDraft?: () => void;
  onDiscardDraft?: () => void;
}

export function UploadHero({
  onFileSelected,
  onLoadDemo,
  loadingDemo,
  demoProgress,
  errorMsg,
  savedDraft = null,
  restoringDraft = false,
  onRestoreDraft,
  onDiscardDraft,
}: UploadHeroProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);

  const handleFiles = (files: FileList | null) => {
    if (!files || files.length === 0) return;
    const file = files[0];
    if (!file.type.startsWith('video/')) return;
    onFileSelected(file);
  };

  return (
    <main className="relative flex-1 flex flex-col items-center justify-center px-6 py-12 lg:py-16 overflow-hidden">
      {/* Background image at 70% opacity (reduced by 30%) */}
      <img
        src="/assets/aistudio/_074707C3-0C7C-4392-98C9-EBC5C5493D25__1d0b8897.png"
        alt=""
        aria-hidden="true"
        className="pointer-events-none select-none absolute inset-0 w-full h-full object-cover opacity-70"
      />
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 bg-gradient-to-b from-[#090B0E]/45 via-[#090B0E]/25 to-[#090B0E]/75"
      />

      <div className="relative z-10 w-full max-w-[960px] flex flex-col gap-10">
        <div className="flex flex-col gap-4 max-w-2xl">
          <div className="flex items-center gap-3">
            <img
              src="/assets/aistudio/1798145209327_f66dcc43.png"
              alt="Smooth Editing Crxz"
              className="w-10 h-10 rounded-lg object-cover border border-[#232A35]"
            />
            <div>
              <div className="text-sm font-bold text-[#F1F5F9] tracking-tight">Smooth Editing Crxz</div>
              <p className="text-xs font-medium text-[#CBD5E1] tracking-wide">
                60 · 120 · 240 FPS · Calidad 4K · Exportación MP4 sin marcas
              </p>
            </div>
          </div>
          <h1
            className="text-[clamp(2rem,4vw,3.25rem)] font-bold tracking-[-0.03em] leading-[1.08] text-[#F1F5F9] drop-shadow-sm"
            style={{ textWrap: 'balance' }}
          >
            Cámara lenta fluida al milisegundo para tus clips
          </h1>
          <p className="text-[15px] leading-relaxed text-[#CBD5E1] max-w-[60ch]">
            Importa varios clips a 60, 120 o 240 FPS, agrega superposiciones y audio extra, aplica
            color calidad 4K y exporta en MP4 H.264 ultra fluido.
          </p>
        </div>

        {savedDraft && onRestoreDraft && (
          <div className="rounded-xl border border-[#22D3EE]/40 bg-[#0D1A24]/90 backdrop-blur-sm p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-start gap-3 min-w-0">
              <div className="w-9 h-9 rounded-lg bg-[#0E7490]/30 border border-[#22D3EE]/35 flex items-center justify-center text-[#67E8F9] shrink-0">
                <History className="w-4 h-4" aria-hidden="true" />
              </div>
              <div className="min-w-0">
                <div className="text-sm font-semibold text-[#F1F5F9]">
                  Edición guardada automáticamente
                </div>
                <p className="text-xs text-[#CBD5E1] truncate mt-0.5">
                  {savedDraft.clip.name} · {savedDraft.segments.length}{' '}
                  {savedDraft.segments.length === 1 ? 'clip' : 'clips'}
                  {savedDraft.segments.some((s) => (s.keyframes?.length ?? 0) > 0)
                    ? ' · con fotogramas clave'
                    : ''}
                  {' · '}
                  {new Date(savedDraft.savedAt).toLocaleTimeString('es', {
                    hour: '2-digit',
                    minute: '2-digit',
                  })}
                </p>
              </div>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              {onDiscardDraft && (
                <button
                  type="button"
                  disabled={restoringDraft}
                  onClick={onDiscardDraft}
                  className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-md border border-[#334155] text-[#CBD5E1] hover:text-white hover:bg-[#1B2533] disabled:opacity-50 cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Descartar</span>
                </button>
              )}
              <button
                type="button"
                disabled={restoringDraft}
                onClick={onRestoreDraft}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-md bg-[#22D3EE] text-[#041016] hover:bg-[#67E8F9] disabled:opacity-60 cursor-pointer"
              >
                {restoringDraft ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                ) : (
                  <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
                )}
                <span>{restoringDraft ? 'Restaurando...' : 'Continuar editando'}</span>
              </button>
            </div>
          </div>
        )}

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
          className={`rounded-xl border border-dashed p-10 lg:p-12 transition-colors backdrop-blur-sm flex flex-col items-center text-center gap-6 ${
            dragging
              ? 'border-[#F43F2C] bg-[#F43F2C]/12'
              : 'border-[#334155]/80 bg-[#10141A]/75 hover:border-[#475569]'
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

        <div className="grid grid-cols-1 md:grid-cols-3 gap-6 pt-2 border-t border-white/10">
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
