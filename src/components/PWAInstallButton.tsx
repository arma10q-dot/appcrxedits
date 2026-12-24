import { useState } from 'react';
import { Download, Smartphone, X } from 'lucide-react';
import { usePWAInstall } from '../hooks/usePWAInstall';

export function PWAInstallButton() {
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [showGuide, setShowGuide] = useState(false);

  // Hide completely when already running as an installed standalone app
  if (isInstalled) return null;

  if (isInstallable) {
    return (
      <button
        type="button"
        onClick={() => void install()}
        className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-md border border-[#2D3645] bg-[#141922] text-[#E2E8F0] hover:bg-[#1C2430] hover:text-white transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#F43F2C]"
      >
        <Download className="w-3.5 h-3.5" aria-hidden="true" />
        <span>Instalar app</span>
      </button>
    );
  }

  return (
    <>
      <button
        type="button"
        onClick={() => setShowGuide(true)}
        className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-md border border-[#2D3645] bg-[#141922] text-[#E2E8F0] hover:bg-[#1C2430] hover:text-white transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#F43F2C]"
      >
        <Smartphone className="w-3.5 h-3.5" aria-hidden="true" />
        <span>Instalar app</span>
      </button>

      {showGuide && (
        <div
          className="fixed inset-0 z-50 bg-black/70 backdrop-blur-[2px] flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="install-guide-title"
          onClick={() => setShowGuide(false)}
        >
          <div
            className="w-full max-w-[420px] rounded-xl border border-[#2A3342] bg-[#10141A] p-5 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between gap-3 pb-3 border-b border-[#1D232E]">
              <h2 id="install-guide-title" className="text-sm font-semibold text-[#F1F5F9]">
                Instalar Cámara Lenta FF como app
              </h2>
              <button
                type="button"
                onClick={() => setShowGuide(false)}
                className="w-7 h-7 rounded-md flex items-center justify-center text-[#94A3B8] hover:text-white hover:bg-[#1B222D] cursor-pointer"
              >
                <X className="w-4 h-4" aria-hidden="true" />
              </button>
            </div>

            {isIOS ? (
              <ol className="mt-4 flex flex-col gap-2.5 text-xs leading-relaxed text-[#CBD5E1] list-decimal list-inside">
                <li>
                  Toca el botón <strong className="text-white">Compartir</strong> en la barra de
                  Safari.
                </li>
                <li>
                  Desliza y elige <strong className="text-white">Añadir a pantalla de inicio</strong>.
                </li>
                <li>
                  Confirma en <strong className="text-white">Añadir</strong> y la tendrás como app.
                </li>
              </ol>
            ) : (
              <ol className="mt-4 flex flex-col gap-2.5 text-xs leading-relaxed text-[#CBD5E1] list-decimal list-inside">
                <li>
                  Abre el menú de <strong className="text-white">Chrome o Edge</strong> (tres
                  puntos arriba a la derecha).
                </li>
                <li>
                  Selecciona{' '}
                  <strong className="text-white">
                    Instalar Cámara Lenta FF
                  </strong>{' '}
                  (o <strong className="text-white">Aplicaciones → Instalar</strong>).
                </li>
                <li>
                  En celular Android también verás{' '}
                  <strong className="text-white">Añadir a pantalla de inicio</strong>.
                </li>
              </ol>
            )}

            <div className="mt-5 flex justify-end">
              <button
                type="button"
                onClick={() => setShowGuide(false)}
                className="px-4 py-2 text-xs font-semibold rounded-md bg-[#F43F2C] text-white hover:bg-[#FF5542] cursor-pointer"
              >
                Entendido
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
