import { useId, useRef, type KeyboardEvent } from 'react';
import { panelId } from '../lib/tabs';

export interface TabItem {
  id: string;
  label: string;
  /** Número exibido ao lado (ex.: pendentes). */
  count?: number;
}

export interface TabsProps {
  label: string;
  tabs: TabItem[];
  selected: string;
  onSelect: (id: string) => void;
}

/** Abas acessíveis (padrão WAI-ARIA): setas ←/→, Home e End trocam de aba. */
export function Tabs({ label, tabs, selected, onSelect }: TabsProps) {
  const baseId = useId();
  const refs = useRef<(HTMLButtonElement | null)[]>([]);

  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    let next = -1;
    if (event.key === 'ArrowRight') next = (index + 1) % tabs.length;
    else if (event.key === 'ArrowLeft') next = (index - 1 + tabs.length) % tabs.length;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = tabs.length - 1;
    if (next < 0) return;
    event.preventDefault();
    const tab = tabs[next];
    if (tab) {
      onSelect(tab.id);
      refs.current[next]?.focus();
    }
  };

  return (
    <div className="tabs" role="tablist" aria-label={label}>
      {tabs.map((tab, index) => {
        const active = tab.id === selected;
        return (
          <button
            key={tab.id}
            ref={(el) => {
              refs.current[index] = el;
            }}
            type="button"
            role="tab"
            id={tabId(baseId, tab.id)}
            aria-selected={active}
            aria-controls={active ? panelId(tab.id) : undefined}
            tabIndex={active ? 0 : -1}
            className={active ? 'tabs__tab tabs__tab--active' : 'tabs__tab'}
            onClick={() => onSelect(tab.id)}
            onKeyDown={(e) => onKeyDown(e, index)}
          >
            {tab.label}
            {tab.count !== undefined && tab.count > 0 && <span className="tabs__count">{tab.count}</span>}
          </button>
        );
      })}
    </div>
  );
}

function tabId(base: string, id: string) {
  return `${base}-tab-${id}`;
}

