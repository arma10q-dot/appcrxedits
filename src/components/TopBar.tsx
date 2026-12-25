import { Download } from 'lucide-react';
import type { WorkspaceTab } from '../types';
import { PWAInstallButton } from './PWAInstallButton';

interface TopBarProps {
  activeTab: WorkspaceTab;
  onSelectTab: (tab: WorkspaceTab) => void;
  hasClip: boolean;
  onExportClick: () => void;
}

const NAV_ITEMS: { id: WorkspaceTab; label: string }[] = [
  { id: 'editor', label: 'Editor' },
  { id: 'curva', label: 'Curva' },
  { id: 'efectos', label: 'Efectos' },
  { id: 'atajos', label: 'Atajos' },
];

export function TopBar({ activeTab, onSelectTab, hasClip, onExportClick }: TopBarProps) {
  return (
    <header className="h-14 shrink-0 border-b border-[#232A35] bg-[#0B0E13] px-5 lg:px-6 flex items-center justify-between gap-8">
      <button
        type="button"
        onClick={() => onSelectTab('editor')}
        className="flex items-center gap-2.5 text-[16px] font-bold tracking-tight text-[#F1F5F9] whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#F43F2C] rounded"
      >
        <img
          src="/assets/aistudio/1798145209327_f66dcc43.png"
          alt="Smooth Editing Crxz"
          className="w-8 h-8 rounded-lg object-cover shrink-0 border border-[#2A3342]"
        />
        <span>Smooth Editing Crxz</span>
      </button>

      <nav className="hidden sm:flex items-center gap-6" aria-label="Navegación principal">
        {NAV_ITEMS.map((item) => {
          const active = activeTab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => onSelectTab(item.id)}
              className={`relative py-1.5 text-sm font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#F43F2C] rounded ${
                active ? 'text-[#F1F5F9]' : 'text-[#94A3B8] hover:text-[#E2E8F0]'
              }`}
            >
              {item.label}
              {active && (
                <span
                  aria-hidden="true"
                  className="absolute inset-x-0 -bottom-[13px] h-[2px] bg-[#F43F2C]"
                />
              )}
            </button>
          );
        })}
      </nav>

      <div className="flex items-center gap-2 shrink-0">
        <PWAInstallButton />
        <button
          type="button"
          onClick={onExportClick}
          disabled={!hasClip}
          className={`inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold rounded-md transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#F43F2C] ${
            hasClip
              ? 'bg-[#F43F2C] text-white hover:bg-[#FF5542] cursor-pointer'
              : 'bg-[#1B212B] text-[#64748B] cursor-not-allowed'
          }`}
        >
          <Download className="w-3.5 h-3.5" aria-hidden="true" />
          <span>Exportar video</span>
        </button>
      </div>
    </header>
  );
}
