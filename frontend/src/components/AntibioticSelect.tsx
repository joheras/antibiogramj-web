// Searchable antibiotic picker (ARIA 1.2 combobox): type part of the name, the code printed on the disk or the
// disk content; accents and case are ignored. The options are a prop, so the caller decides what can be chosen
// (the catalogue, custom antibiotics, a blank disk…).
import { useEffect, useId, useMemo, useRef, useState } from "react";
import type { Antibiotic } from "../api";
import "./AntibioticSelect.css";

export interface AntibioticOption<T extends string | number = number> {
  value: T;
  name: string;
  /** Code printed on the disk, e.g. "CTX". */
  code?: string;
  /** Disk content, e.g. "5 µg". */
  content?: string;
  /** Heading of the option in the full list, e.g. the drug class. */
  group?: string;
  /** More text to search in (synonyms…), not shown. */
  keywords?: string;
}

/** Options for every antibiotic of a list (the catalogue), grouped by drug class. */
export function antibioticOptions(antibiotics: Antibiotic[]): AntibioticOption<number>[] {
  return [...antibiotics]
    .sort((a, b) => a.drug_class.localeCompare(b.drug_class) || a.name.localeCompare(b.name))
    .map((a) => ({ value: a.id, name: a.name, code: a.code, content: a.disk_content, group: a.drug_class }));
}

interface Props<T extends string | number> {
  options: AntibioticOption<T>[];
  value: T | null;
  onChange: (value: T) => void;
  placeholder?: string;
  "aria-label"?: string;
  disabled?: boolean;
}

/** Lower case without accents, so that "cefotaxima" finds "Cefotaxime" and "µg" finds "ug". */
export function fold(s: string): string {
  return s.normalize("NFKD").replace(/\p{Diacritic}/gu, "").replace(/µ|μ/g, "u").toLowerCase();
}

/** The code, unless it only repeats the name (antibiotics without a printed code). */
const shownCode = (o: AntibioticOption<string | number>) => (o.code && !fold(o.code).startsWith(fold(o.name)) ? o.code : "");
const label = (o: AntibioticOption<string | number>) =>
  [o.name, o.content].filter(Boolean).join(" ") + (shownCode(o) ? ` (${shownCode(o)})` : "");

/** Options matching every word of the query, best first: code, then start of the name, then anywhere. */
export function searchOptions<T extends string | number>(options: AntibioticOption<T>[], query: string): AntibioticOption<T>[] {
  const words = fold(query).split(/\s+/).filter(Boolean);
  if (!words.length) return options;
  const scored: { o: AntibioticOption<T>; score: number; i: number }[] = [];
  options.forEach((o, i) => {
    const code = fold(o.code ?? ""), name = fold(o.name);
    const all = [name, code, fold(o.content ?? ""), fold(o.group ?? ""), fold(o.keywords ?? "")].join(" ");
    if (!words.every((w) => all.includes(w))) return;
    const q = words.join(" ");
    const score = code === q || code.split(" ")[0] === q ? 0 : code.startsWith(q) ? 1 : name.startsWith(q) ? 2
      : name.split(/[\s/-]+/).some((p) => p.startsWith(words[0])) ? 3 : 4;
    scored.push({ o, score, i });
  });
  return scored.sort((a, b) => a.score - b.score || a.i - b.i).map((x) => x.o);
}

export default function AntibioticSelect<T extends string | number>({
  options, value, onChange, placeholder = "Search antibiotic…", disabled, ...rest
}: Props<T>) {
  const id = useId();
  const listId = `${id}-list`;
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);

  const selected = options.find((o) => o.value === value) ?? null;
  const results = useMemo(() => searchOptions(options, query), [options, query]);
  const grouped = !query.trim();

  // Open on the chosen option, so that the arrows continue from it.
  const openList = () => {
    if (open) return;
    setQuery("");
    setActive(Math.max(0, options.findIndex((o) => o.value === value)));
    setOpen(true);
  };
  const choose = (o: AntibioticOption<T> | undefined) => {
    if (!o) return;
    onChange(o.value);
    setOpen(false);
    setQuery("");
    // Typing again replaces the shown name with a new search.
    requestAnimationFrame(() => { if (document.activeElement === inputRef.current) inputRef.current?.select(); });
  };

  useEffect(() => {
    if (!open) return;
    listRef.current?.querySelector<HTMLElement>(`[data-index="${active}"]`)?.scrollIntoView({ block: "nearest" });
  }, [open, active, results]);

  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    const last = results.length - 1;
    switch (e.key) {
      case "ArrowDown":
        e.preventDefault();
        if (!open) openList(); else setActive((a) => Math.min(last, a + 1));
        break;
      case "ArrowUp":
        e.preventDefault();
        if (!open) openList(); else setActive((a) => Math.max(0, a - 1));
        break;
      case "PageDown": if (open) { e.preventDefault(); setActive((a) => Math.min(last, a + 8)); } break;
      case "PageUp": if (open) { e.preventDefault(); setActive((a) => Math.max(0, a - 8)); } break;
      case "Home": if (open && e.ctrlKey) { e.preventDefault(); setActive(0); } break;
      case "End": if (open && e.ctrlKey) { e.preventDefault(); setActive(last); } break;
      case "Enter":
        if (open) { e.preventDefault(); choose(results[active]); }
        else { e.preventDefault(); openList(); }
        break;
      case "Escape":
        if (open) { e.preventDefault(); e.stopPropagation(); setOpen(false); setQuery(""); }
        break;
      case "Tab":
        setOpen(false);
        setQuery("");
        break;
    }
  };

  let lastGroup: string | undefined;
  return (
    <div className={`combo ${open ? "open" : ""}`}>
      <div className="combo-field">
        <input
          ref={inputRef}
          role="combobox"
          aria-label={rest["aria-label"] ?? "Antibiotic"}
          aria-expanded={open}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={open && results[active] ? `${id}-o${active}` : undefined}
          autoComplete="off" spellCheck={false} enterKeyHint="search"
          disabled={disabled}
          className={selected || open ? "" : "empty"}
          placeholder={open ? (selected ? label(selected) : placeholder) : "— choose antibiotic —"}
          value={open ? query : selected ? label(selected) : ""}
          onFocus={openList}
          onClick={openList}
          onBlur={() => { setOpen(false); setQuery(""); }}
          onChange={(e) => { setQuery(e.target.value); setActive(0); if (!open) setOpen(true); }}
          onKeyDown={onKeyDown}
        />
        <span className="combo-caret" aria-hidden>▾</span>
      </div>
      {open && (
        <ul id={listId} ref={listRef} role="listbox" className="combo-list" aria-label="Antibiotics"
          // Keep the focus in the input while choosing with the mouse or a finger.
          onMouseDown={(e) => e.preventDefault()}>
          {results.length === 0 && <li className="combo-empty">No antibiotic matches “{query}”</li>}
          {results.map((o, i) => {
            const heading = grouped && o.group && o.group !== lastGroup ? o.group : null;
            lastGroup = o.group;
            return [
              heading && <li key={`g-${heading}`} role="presentation" className="combo-group">{heading}</li>,
              <li
                key={String(o.value)} id={`${id}-o${i}`} data-index={i} role="option"
                aria-selected={o.value === value}
                className={`${i === active ? "active" : ""} ${o.value === value ? "chosen" : ""}`}
                onMouseMove={() => { if (i !== active) setActive(i); }}
                onClick={() => choose(o)}
              >
                <span className="combo-name">{o.name}{o.content && <span className="muted"> {o.content}</span>}</span>
                {shownCode(o) && <span className="combo-code">{shownCode(o)}</span>}
                {!grouped && o.group && <span className="combo-meta">{o.group}</span>}
              </li>,
            ];
          })}
        </ul>
      )}
    </div>
  );
}
