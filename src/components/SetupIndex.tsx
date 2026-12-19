'use client';

import { useEffect, useRef, useState } from 'react';

type Item = { id: string; title: string };

/**
 * Índice de Setup: salta de una sección a otra y resalta la que se está viendo.
 * Las secciones se leen de la página: todo elemento con `id` y `data-setup-title` dentro de
 * `#setup-content`, así que una sección nueva sale sola al ponerle esos dos atributos.
 * Pantalla ancha: columna fija a la izquierda. Estrecha: barra fija arriba con desplazamiento lateral.
 */
export default function SetupIndex() {
  const [items, setItems] = useState<Item[]>([]);
  const [active, setActive] = useState('');
  // Tras pulsar una sección, se deja marcada esa hasta que termina el desplazamiento.
  const lockUntil = useRef(0);
  const nav = useRef<HTMLElement>(null);

  useEffect(() => {
    const content = document.getElementById('setup-content');
    if (!content) return;
    const scroller = content.closest('main');
    const sections = () => [...content.querySelectorAll<HTMLElement>('[data-setup-title]')].filter((el) => el.offsetHeight > 0);

    const track = () => {
      if (Date.now() < lockUntil.current) return;
      const list = sections();
      if (!list.length) return;
      const atEnd = scroller && scroller.scrollTop > 0 && scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 4;
      const line = (scroller?.getBoundingClientRect().top ?? 0) + 140;
      const current = atEnd ? list[list.length - 1] : (list.filter((el) => el.getBoundingClientRect().top <= line).pop() ?? list[0]);
      setActive(current.id);
    };
    const read = () => {
      const next = sections().map((el) => ({ id: el.id, title: el.dataset.setupTitle ?? '' }));
      setItems((prev) => (JSON.stringify(prev) === JSON.stringify(next) ? prev : next));
      track();
    };

    const raf = requestAnimationFrame(read);
    // Hay secciones que aparecen después (estado de la conexión, tarjetas que cargan datos).
    const observer = new MutationObserver(read);
    observer.observe(content, { childList: true, subtree: true });
    scroller?.addEventListener('scroll', track, { passive: true });
    // Fin del desplazamiento, o el usuario se mueve por su cuenta: se vuelve a seguir la posición.
    const unlock = () => (lockUntil.current = 0);
    const events = ['scrollend', 'wheel', 'touchstart'] as const;
    events.forEach((e) => scroller?.addEventListener(e, unlock, { passive: true }));
    return () => {
      events.forEach((e) => scroller?.removeEventListener(e, unlock));
      cancelAnimationFrame(raf);
      observer.disconnect();
      scroller?.removeEventListener('scroll', track);
    };
  }, []);

  // En la barra horizontal, la sección actual se mantiene a la vista.
  useEffect(() => {
    const box = nav.current;
    const el = box?.querySelector<HTMLElement>('[aria-current="true"]');
    if (box && el && box.scrollWidth > box.clientWidth) box.scrollTo({ left: el.offsetLeft - 32, behavior: 'smooth' });
  }, [active]);

  const go = (id: string) => {
    lockUntil.current = Date.now() + 4000;
    setActive(id);
    document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  return (
    <aside className="sticky top-0 z-10 -mx-8 -mt-8 mb-6 border-b border-gray-200 bg-white xl:static xl:m-0 xl:border-0 xl:bg-transparent">
      <nav
        ref={nav}
        aria-label="Secciones de Setup"
        className="flex gap-1 overflow-x-auto px-8 py-2 xl:sticky xl:top-8 xl:max-h-[calc(100vh-5rem)] xl:flex-col xl:overflow-y-auto xl:p-0"
      >
        <p className="hidden px-3 pb-1 text-[10px] font-semibold uppercase tracking-wider text-gray-400 xl:block">En esta página</p>
        {items.map((x) => (
          <button
            key={x.id}
            type="button"
            aria-current={active === x.id}
            onClick={() => go(x.id)}
            className={`shrink-0 whitespace-nowrap rounded-md px-3 py-1.5 text-left text-[13px] transition-colors xl:whitespace-normal ${
              active === x.id ? 'bg-indigo-50 font-semibold text-indigo-700' : 'text-gray-600 hover:bg-gray-100 hover:text-gray-900'
            }`}
          >
            {x.title}
          </button>
        ))}
      </nav>
    </aside>
  );
}
