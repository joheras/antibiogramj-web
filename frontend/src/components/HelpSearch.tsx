import { useRef, useState } from "react";

interface Hit { el: HTMLElement; title: string; text: string; at: number }

/** Lower case without accents, character by character: positions are those of the original text. */
const plain = (s: string) => [...s].map((c) => c.normalize("NFD")[0].toLowerCase()[0]).join("");

/** Text of a block without that of the blocks inside it (a list item with its own list), which are found apart. */
const ownText = (el: Element): string => [...el.childNodes]
  .map((n) => (n instanceof Element ? (n.matches("ul, ol") ? "" : n.matches("td") ? `${n.textContent} ` : n.matches(".step-num") ? `${n.textContent}. ` : n.textContent) : n.textContent) ?? "")
  .join("").replace(/\s+/g, " ").trim();

/** Blocks of the page with all the words, those whose heading has them first. */
function search(root: HTMLElement, query: string): Hit[] {
  const words = plain(query).split(/\s+/).filter(Boolean);
  const inTitle: Hit[] = [], inText: Hit[] = [];
  let section = "", heading = "";
  for (const el of root.querySelectorAll<HTMLElement>("h2, h3, summary, p, li, dd, tbody tr, figcaption")) {
    const text = ownText(el), isHeading = el.matches("h2, h3, summary");
    if (el.matches("h2")) { section = text; heading = ""; } else if (isHeading) heading = text;
    const title = heading ? `${section} › ${heading}` : section, body = plain(text), where = plain(title);
    if (!text || !words.every((w) => body.includes(w) || where.includes(w)) || !words.some((w) => body.includes(w))) continue;
    const at = Math.min(...words.map((w) => body.indexOf(w)).filter((i) => i >= 0));
    (isHeading ? inTitle : inText).push({ el, title, text: isHeading ? "" : text, at });
  }
  return [...inTitle, ...inText];
}

const MAX = 12;

/** Search in the text of the help page, which is all in ``root``. ``onGo`` shows a block. */
export default function HelpSearch({ root, onGo }: { root: React.RefObject<HTMLElement>; onGo: (el: HTMLElement) => void }) {
  const [query, setQuery] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const hits = query.trim().length > 1 && root.current ? search(root.current, query) : null;
  const go = (h: Hit) => { setQuery(""); onGo(h.el); };
  return (
    <form className="help-search" role="search" onSubmit={(e) => { e.preventDefault(); if (hits?.length) go(hits[0]); }}>
      <input ref={input} type="search" value={query} placeholder="Search the help: zone, ESBL, backup…" aria-label="Search the help"
        onChange={(e) => setQuery(e.target.value)} onKeyDown={(e) => { if (e.key === "Escape") setQuery(""); }} />
      {hits && (
        <div className="help-hits card">
          <p className="muted small" role="status">{!hits.length ? "Nothing found. Try one shorter word." : hits.length > MAX ? `First ${MAX} of ${hits.length} results` : `${hits.length} result${hits.length === 1 ? "" : "s"}`}</p>
          <ul>
            {hits.slice(0, MAX).map((h, i) => {
              const from = Math.max(0, h.text.lastIndexOf(" ", Math.max(0, h.at - 40)) + 1);
              return (
                <li key={i}><button type="button" onClick={() => go(h)}>
                  <b>{h.title}</b>
                  {h.text && <span className="muted small">{from ? "… " : ""}{h.text.slice(from, from + 130)}{h.text.length > from + 130 ? "…" : ""}</span>}
                </button></li>
              );
            })}
          </ul>
        </div>
      )}
    </form>
  );
}
