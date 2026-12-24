import { X } from 'lucide-react';

interface ShortcutsModalProps {
  open: boolean;
  onClose: () => void;
}

const SHORTCUTS: { keys: string; desc: string }[] = [
  { keys: 'Espacio', desc: 'Reproducir o pausar el clip' },
  { keys: '← / →', desc: 'Retroceder o avanzar 1 fotograma exacto' },
  { keys: 'Shift + ← / →', desc: 'Retroceder o avanzar 10 fotogramas' },
  { keys: 'S', desc: 'Dividir el clip justo en el fotograma actual' },
  { keys: 'Supr / Retroceso', desc: 'Borrar por completo el clip seleccionado' },
  { keys: 'Ctrl + Z / Ctrl + Y', desc: 'Deshacer o rehacer cortes y borrados' },
  { keys: 'M', desc: 'Añadir o quitar marcador de impacto (Headshot)' },
  { keys: 'C', desc: 'Comparar antes y después' },
  { keys: 'L', desc: 'Activar o desactivar repetición en bucle' },
  { keys: 'E', desc: 'Abrir exportación MP4' },
];

export function ShortcutsModal({ open, onClose }: ShortcutsModalProps) {
  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 bg-black/70 backdrop-blur-[2px] flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="shortcuts-title"
      onClick={onClose}
    >
      <div
        className="w-full max-w-[440px] rounded-xl border border-[#2A3342] bg-[#10141A] shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-5 py-4 border-b border-[#1D232E] flex items-center justify-between">
          <h2 id="shortcuts-title" className="text-base font-semibold text-[#F1F5F9]">
            Atajos de teclado
          </h2>
          <button
            type="button"
            onClick={onClose}
            className="w-8 h-8 rounded-md flex items-center justify-center text-[#94A3B8] hover:text-white hover:bg-[#1B222D] cursor-pointer"
          >
            <X className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>

        <div className="divide-y divide-[#1D232E] px-5 py-2">
          {SHORTCUTS.map((s) => (
            <div key={s.keys} className="py-2.5 flex items-center justify-between gap-4">
              <span className="text-xs text-[#CBD5E1]">{s.desc}</span>
              <kbd className="font-mono text-[11px] text-[#F1F5F9] bg-[#181F29] border border-[#2A3342] px-2 py-0.5 rounded whitespace-nowrap shrink-0">
                {s.keys}
              </kbd>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
