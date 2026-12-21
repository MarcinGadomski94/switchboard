import { type DragEvent, type KeyboardEvent, type ReactNode, useRef } from 'react';

/** The data type a dragged pin carries (its own, so no folder or crew takes it for an agent). */
const PIN_DRAG_TYPE = 'application/x-switchboard-pin';

/** The pin being dragged (its data is readable on the drop only). */
let dragging: string | null = null;

function sideOf(event: DragEvent<HTMLElement>): 'before' | 'after' {
  const box = event.currentTarget.getBoundingClientRect();
  return event.clientY < box.top + box.height / 2 ? 'before' : 'after';
}

/**
 * D201 · a row of the rail's Pinned list (an agent, a crew, a project) that can be put in
 * another place: dragged above or below another pin (a line shows where), or with Alt+↑ / Alt+↓
 * on the focused row. `prev` / `next` are the pins shown around it.
 */
export function PinRow({ id, prev, next, onMove, children }: { readonly id: string; readonly prev: string | null; readonly next: string | null; readonly onMove: (id: string, target: string, side: 'before' | 'after') => Promise<void>; readonly children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const onKeyDown = (event: KeyboardEvent<HTMLElement>): void => {
    if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || (event.key !== 'ArrowUp' && event.key !== 'ArrowDown')) return;
    event.preventDefault();
    const target = event.key === 'ArrowUp' ? prev : next;
    if (target === null) return;
    const focused = event.target as HTMLElement;
    void onMove(id, target, event.key === 'ArrowUp' ? 'before' : 'after').then(() => {
      // The browser drops the focus of a row it moves: put it back once the new order is drawn.
      const list = ref.current?.parentElement;
      if (!list) return;
      const observer = new MutationObserver(() => {
        observer.disconnect();
        if (document.activeElement === document.body) focused.focus();
      });
      observer.observe(list, { childList: true });
      window.setTimeout(() => observer.disconnect(), 2_000);
    });
  };
  return (
    <div
      ref={ref}
      className="v2-pin-row"
      draggable
      data-testid="v2-pin-row"
      data-pin={id}
      aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown"
      onKeyDown={onKeyDown}
      onDragStart={(event) => {
        dragging = id;
        event.currentTarget.setAttribute('data-dragging', '');
        event.dataTransfer.clearData();
        event.dataTransfer.setData(PIN_DRAG_TYPE, id);
        event.dataTransfer.effectAllowed = 'move';
      }}
      onDragEnd={(event) => {
        dragging = null;
        event.currentTarget.removeAttribute('data-dragging');
      }}
      onDragOver={(event) => {
        if (dragging === null || dragging === id) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = 'move';
        event.currentTarget.setAttribute('data-drop', sideOf(event));
      }}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) event.currentTarget.removeAttribute('data-drop');
      }}
      onDrop={(event) => {
        event.currentTarget.removeAttribute('data-drop');
        if (dragging === null || dragging === id) return;
        event.preventDefault();
        void onMove(dragging, id, sideOf(event));
        dragging = null;
      }}
    >
      {children}
    </div>
  );
}
