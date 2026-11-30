import { useState, type ReactNode } from "react";
import { DEFAULT_ORDER, parseOrder, type ResultsOrder, type SortKey } from "../results";

const STORAGE_KEY = "antibiogramj.resultsOrder";

/** Order of the result tables, shared by the experiment and plate pages and remembered in this browser. */
export function useResultsOrder(): [ResultsOrder, (o: ResultsOrder) => void] {
  const [order, setOrder] = useState<ResultsOrder>(() => {
    try { return parseOrder(localStorage.getItem(STORAGE_KEY)); } catch { return DEFAULT_ORDER; }
  });
  const set = (o: ResultsOrder) => {
    setOrder(o);
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(o)); } catch { /* storage blocked */ }
  };
  return [order, set];
}

/** Column header that sorts the table: first click ascending, second descending, third back to the default order. */
export function SortTh({ k, order, onOrder, className, title, children }: {
  k: SortKey; order: ResultsOrder; onOrder: (o: ResultsOrder) => void; className?: string; title?: string; children: ReactNode;
}) {
  const active = order.key === k;
  const next = (): ResultsOrder => !active ? { ...order, key: k, desc: false }
    : !order.desc ? { ...order, desc: true } : { ...order, key: "default", desc: false };
  return (
    <th className={[className, "sortable", active ? "sorted" : ""].filter(Boolean).join(" ")} title={title}
      aria-sort={active ? (order.desc ? "descending" : "ascending") : "none"}>
      <button type="button" onClick={() => onOrder(next())}>
        {children}<span className="sort-mark" aria-hidden>{active ? (order.desc ? "▼" : "▲") : "↕"}</span>
      </button>
    </th>
  );
}

/** Group by class and back to the default order, above a results table. */
export function OrderBar({ order, onOrder }: { order: ResultsOrder; onOrder: (o: ResultsOrder) => void }) {
  return (
    <div className="order-bar small">
      <label className="check">
        <input type="checkbox" checked={order.group} onChange={(e) => onOrder({ ...order, group: e.target.checked })} /> Group by antibiotic class
      </label>
      {order.key !== "default" && <button type="button" className="link" onClick={() => onOrder({ ...order, key: "default", desc: false })}>Plate and disk order</button>}
      <span className="muted">Click a column header to sort.</span>
    </div>
  );
}
