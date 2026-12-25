/**
 * Basic client-side deterrence against casual inspection:
 * blocks the browser context menu (right-click) and common view-source / DevTools shortcuts.
 * Note: browsers do not allow web apps to completely disable DevTools from the browser menu.
 */
export function initContentGuard(): () => void {
  const isEditable = (target: EventTarget | null): boolean => {
    if (!(target instanceof HTMLElement)) return false;
    const tag = target.tagName;
    return tag === 'INPUT' || tag === 'TEXTAREA' || target.isContentEditable;
  };

  const onContextMenu = (e: MouseEvent) => {
    if (!isEditable(e.target)) {
      e.preventDefault();
    }
  };

  const onKeyDown = (e: KeyboardEvent) => {
    const key = e.key.toLowerCase();
    const ctrlOrMeta = e.ctrlKey || e.metaKey;

    // F12
    if (e.key === 'F12') {
      e.preventDefault();
      e.stopPropagation();
      return;
    }

    // Ctrl+U / Cmd+U (view source), Ctrl+S / Cmd+S (save page), Ctrl+P / Cmd+P (print)
    if (ctrlOrMeta && !e.shiftKey && !e.altKey && (key === 'u' || key === 's' || key === 'p')) {
      e.preventDefault();
      e.stopPropagation();
      return;
    }

    // Ctrl+Shift+I / J / C / K (DevTools / Console / Inspector)
    if (ctrlOrMeta && e.shiftKey && (key === 'i' || key === 'j' || key === 'c' || key === 'k')) {
      e.preventDefault();
      e.stopPropagation();
      return;
    }

    // macOS Cmd+Option+I / J / C / U
    if (e.metaKey && e.altKey && (key === 'i' || key === 'j' || key === 'c' || key === 'u')) {
      e.preventDefault();
      e.stopPropagation();
    }
  };

  const onDragStart = (e: DragEvent) => {
    if (e.target instanceof HTMLImageElement) {
      e.preventDefault();
    }
  };

  document.addEventListener('contextmenu', onContextMenu, { capture: true });
  document.addEventListener('keydown', onKeyDown, { capture: true });
  document.addEventListener('dragstart', onDragStart, { capture: true });

  return () => {
    document.removeEventListener('contextmenu', onContextMenu, { capture: true });
    document.removeEventListener('keydown', onKeyDown, { capture: true });
    document.removeEventListener('dragstart', onDragStart, { capture: true });
  };
}
