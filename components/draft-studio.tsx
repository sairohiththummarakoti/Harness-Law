"use client";

import { useRef, useState, type ComponentPropsWithRef, type ReactNode } from "react";
import { Maximize2, Minimize2, Feather, Search, Wand2, X } from "lucide-react";
import type { Evidence } from "@/lib/model";
import styles from "./draft-studio.module.css";

export function DraftTextArea({ value, className, ...props }: ComponentPropsWithRef<"textarea"> & { value: string }) {
  return <div className={`${styles.writingSurface} ${className ?? ""}`}>
    <div aria-hidden="true" className={styles.textMeasure}>{value + " "}</div>
    <textarea {...props} value={value} rows={1} />
  </div>;
}

export function DraftFrame({ children, title, compact = false }: { children: ReactNode; title: string; compact?: boolean }) {
  const frame = useRef<HTMLDialogElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  const [expanded, setExpanded] = useState(false);
  function resize(full: boolean) {
    const dialog = frame.current;
    if (!dialog) return;
    dialog.close();
    if (full) dialog.showModal();
    else dialog.show();
    setExpanded(full);
    toggle.current?.focus();
  }
  return <dialog open ref={frame} className={`${styles.frame} ${compact ? styles.compact : ""}`} aria-label={title}
    onClickCapture={event => {
      if (expanded && event.target instanceof Element && event.target.closest("[data-open-evidence]")) resize(false);
    }}
    onCancel={event => { event.preventDefault(); resize(false); }}>
    <header className={styles.frameHead}>{!compact && <strong>{title}</strong>}
      <button ref={toggle} title={expanded ? "Exit full screen" : "Full screen"} aria-label={expanded ? "Exit full screen" : "Full screen"} type="button" onClick={() => resize(!expanded)} aria-pressed={expanded}>
        {expanded ? <Minimize2 size={16}/> : <Maximize2 size={16}/>} {!compact && (expanded ? "Exit full screen" : "Full screen")}
      </button>
    </header>{children}
  </dialog>;
}

export function WritingTools({ text, editable, documents, onReplace, onInsert, covered, onToolOpen }: {
  text: string; editable: boolean; documents: Evidence[]; covered?: boolean; onToolOpen?: () => void;
  onReplace: (text: string) => void; onInsert: (document: Evidence, page: number) => void;
}) {
  const [tool, setTool] = useState<"rewrite" | "humanize" | "citations" | null>(null);
  const [preview, setPreview] = useState<{ original: string; value: string } | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");
  const [page, setPage] = useState("1");
  const request = useRef(0);
  function choose(next: typeof tool) {
    if (next) onToolOpen?.();
    request.current++;
    setTool(next); setPreview(null); setPending(false); setError("");
  }
  async function generate() {
    const id = ++request.current;
    setPending(true); setError(""); setPreview(null);
    try {
      const res = await fetch("/api/draft/rewrite", { method: "POST", headers: {"Content-Type":"application/json"}, body: JSON.stringify({ mode: tool, text }) });
      const data = await res.json() as { suggestion?: string; error?: string };
      if (!res.ok || !data.suggestion) throw new Error(data.error || "Suggestion unavailable.");
      if (id === request.current) setPreview({ original: text, value: data.suggestion });
    } catch (e) { if (id === request.current) setError(e instanceof Error ? e.message : "Suggestion unavailable."); }
    finally { if (id === request.current) setPending(false); }
  }
  const matches = documents.filter(d => d.status === "ready" && (d.exhibit + " " + d.name + " " + d.excerpt).toLowerCase().includes(query.trim().toLowerCase()));
  return <section className={styles.tools} aria-label="Writing tools">
    <div className={styles.toolRow}>
      <button type="button" disabled={!editable} title="AI rewriter" aria-label="AI rewriter" aria-pressed={!covered && tool === "rewrite"} onClick={() => choose(!covered && tool === "rewrite" ? null : "rewrite")}><Wand2 size={15}/><span>AI rewriter</span></button>
      <button type="button" title="Citation finder" aria-label="Citation finder" aria-pressed={!covered && tool === "citations"} onClick={() => choose(!covered && tool === "citations" ? null : "citations")}><Search size={15}/><span>Citation finder</span></button>
      <button type="button" disabled={!editable} title="Humanizer" aria-label="Humanizer" aria-pressed={!covered && tool === "humanize"} onClick={() => choose(!covered && tool === "humanize" ? null : "humanize")}><Feather size={15}/><span>Humanizer</span></button>
    </div>
    {tool && !covered && <div className={styles.panel}>
      <button className={styles.close} type="button" onClick={() => choose(null)} aria-label="Close writing tool"><X size={16}/></button>
      {tool === "citations" ? <>
        <label>Find a case exhibit<input value={query} onChange={e => setQuery(e.target.value)} placeholder="Search exhibit, filename or excerpt" /></label>
        <label>Page<input type="number" min="1" step="1" value={page} onChange={e => setPage(e.target.value)} /></label>
        <ul>{matches.map(d => <li key={d.id}><span><strong>{d.exhibit}</strong> · {d.name} · v{d.version}</span><button type="button" disabled={!editable || !Number.isInteger(+page) || +page < 1 || +page > (d.pages || 10000)} onClick={() => onInsert(d, +page)}>Insert</button></li>)}</ul>
        {!matches.length && <p>No matching exhibits are ready to cite.</p>}
      </> : <>
        <strong>{tool === "rewrite" ? "Rewrite for clarity" : "Make the wording more natural"}</strong>
        <p>Generate a suggestion with OpenAI using this section’s text. Review it before applying.</p>
        <button type="button" disabled={!editable || pending || !text.trim()} onClick={generate}>{pending ? "Generating…" : "Generate suggestion"}</button>
        {error && <p role="alert">{error}</p>}
        {preview && <><p className={styles.preview}>{preview.value}</p>
          {preview.original !== text && <p>The section has changed. Generate a fresh suggestion.</p>}
          <button type="button" disabled={!editable || preview.original !== text} onClick={() => { onReplace(preview.value); choose(null); }}>Use suggestion</button></>}
      </>}
    </div>}
  </section>;
}
