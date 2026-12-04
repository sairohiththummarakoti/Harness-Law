"use client";

import { useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode } from "react";
import { AlertCircle, FileText, Loader2, MessageSquareText, SendHorizontal, Sparkles } from "lucide-react";
import styles from "./evidence-ask.module.css";

type Citation = { n: number; cited: boolean; file_name: string; case: string | null; pages: number[]; section: string; snippet: string; score: number; documentId?: string };
type Turn = { id: number; question: string; status: "pending" | "done" | "error"; answer?: string; found?: boolean; citations?: Citation[]; error?: string };
type Folder = { id: string; name: string };
type Document = { id: string; name: string; sample?: boolean };

/** Same slug the upload path uses for users/<owner>/<folder>/... (lib/evidence-storage.ts storageSlug). */
function folderSlug(name: string): string {
  return name.normalize("NFKD").replace(/[̀-ͯ]/g, "").replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^[._-]+|[._-]+$/g, "").slice(0, 80) || "folder";
}
const SUGGESTIONS = [
  "Which awards or prizes are mentioned, and in which year?",
  "Who wrote recommendation letters, and what are their positions?",
  "Summarize my role in the projects described in these documents.",
];

function AnswerText({ text, onCite }: { text: string; onCite: (n: number) => void }) {
  const parts: ReactNode[] = [];
  text.split(/(\[\d+\])/g).forEach((part, i) => {
    const match = /^\[(\d+)\]$/.exec(part);
    parts.push(match ? <button key={i} type="button" className={styles.cite} onClick={() => onCite(Number(match[1]))} aria-label={`Show source ${match[1]}`}>{match[1]}</button> : part);
  });
  return <p className={styles.answerText}>{parts}</p>;
}

export function EvidenceAsk({ userId, isSample, canSearchAll, folders, documents, onOpenDocument }: {
  userId: string; isSample: boolean; canSearchAll: boolean; folders: Folder[]; documents: Document[]; onOpenDocument: (documentId: string) => void;
}) {
  const [question, setQuestion] = useState("");
  const [folder, setFolder] = useState("");
  const [scope, setScope] = useState<"mine" | "all">("mine");
  const [turns, setTurns] = useState<Turn[]>([]);
  const [highlight, setHighlight] = useState<string | null>(null);
  const nextId = useRef(1);
  const busy = turns.some(turn => turn.status === "pending");
  const ownDocuments = documents.filter(document => !document.sample);
  const folderOptions = Array.from(new Map(folders.map(item => [folderSlug(item.name), item.name])).entries());

  async function ask(text: string) {
    const trimmed = text.trim();
    if (!trimmed || busy || isSample) return;
    const id = nextId.current++;
    setTurns(current => [...current, { id, question: trimmed, status: "pending" }]);
    setQuestion("");
    try {
      const response = await fetch("/api/evidence/ask", {
        method: "POST", credentials: "same-origin",
        headers: { "Content-Type": "application/json", "X-Harness-Account": userId },
        body: JSON.stringify({ question: trimmed, folder: folder || undefined, scope: canSearchAll ? scope : undefined }),
      });
      const body = await response.json().catch(() => ({})) as { answer?: string; found?: boolean; citations?: Citation[]; error?: string };
      if (!response.ok) throw new Error(body.error || "The question could not be answered. Please retry.");
      setTurns(current => current.map(turn => turn.id === id ? { ...turn, status: "done", answer: body.answer, found: body.found, citations: body.citations ?? [] } : turn));
    } catch (failure) {
      setTurns(current => current.map(turn => turn.id === id ? { ...turn, status: "error", error: failure instanceof Error ? failure.message : "The question could not be answered." } : turn));
    }
  }
  function submit(event: FormEvent) { event.preventDefault(); void ask(question); }
  function onKey(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === "Enter" && !event.shiftKey) { event.preventDefault(); void ask(question); }
  }
  function showSource(turnId: number, n: number) {
    const key = `${turnId}-${n}`;
    setHighlight(key);
    document.getElementById(`ask-source-${key}`)?.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }

  return <section className={styles.ask} aria-labelledby="ask-heading">
    <div className="page-heading"><div><span className="eyebrow">ASK YOUR EVIDENCE</span><h1 id="ask-heading">Ask your evidence</h1><p className="title-subtitle">Answers come only from the documents in your library, and every statement links to its source.</p></div></div>

    {isSample ? <div className="notice info"><MessageSquareText size={20} /><p>Asking questions works on your own uploaded documents. Sign in to your workspace and upload evidence to try it.</p></div>
      : !ownDocuments.length && <div className="notice info"><FileText size={20} /><p>Upload evidence first. New files can be asked about a few minutes after upload, once text extraction finishes.</p></div>}

    <div className={styles.thread} aria-live="polite">
      {!turns.length && !isSample && <div className={styles.empty}>
        <Sparkles size={22} aria-hidden="true" />
        <p>Try a question like:</p>
        <div className={styles.suggestions}>{SUGGESTIONS.map(item => <button key={item} type="button" className={styles.suggestion} disabled={busy || !ownDocuments.length} onClick={() => void ask(item)}>{item}</button>)}</div>
      </div>}
      {turns.map(turn => <article key={turn.id} className={styles.turn}>
        <p className={styles.question}>{turn.question}</p>
        {turn.status === "pending" && <p className={styles.pending}><Loader2 className="spin" size={16} />Searching your documents…</p>}
        {turn.status === "error" && <div className="notice warning" role="alert"><AlertCircle size={18} /><div><p>{turn.error}</p><button className="link-button" type="button" disabled={busy} onClick={() => void ask(turn.question)}>Try again</button></div></div>}
        {turn.status === "done" && <div className={styles.answer}>
          <AnswerText text={turn.answer || ""} onCite={n => showSource(turn.id, n)} />
          {turn.found && !!turn.citations?.length && <div className={styles.sources}>
            <h3>Sources</h3>
            <ol>{turn.citations.map(c => {
              const key = `${turn.id}-${c.n}`;
              const opened = c.documentId && ownDocuments.some(document => document.id === c.documentId);
              return <li key={key} id={`ask-source-${key}`} className={`${styles.source} ${c.cited ? styles.cited : ""} ${highlight === key ? styles.highlight : ""}`}>
                <span className={styles.sourceNumber}>{c.n}</span>
                <div className={styles.sourceBody}>
                  <strong>{c.file_name}</strong>
                  <small>{[c.case && `Folder: ${c.case}`, c.pages.length ? `Page ${c.pages.join(", ")}` : null, c.section || null].filter(Boolean).join(" · ")}</small>
                  <p>{c.snippet}</p>
                  {opened && <button className="link-button" type="button" onClick={() => onOpenDocument(c.documentId!)}>Open document</button>}
                </div>
              </li>;
            })}</ol>
          </div>}
        </div>}
      </article>)}
    </div>

    <form className={styles.composer} onSubmit={submit}>
      <div className={styles.filters}>
        <label><span>Folder</span><select className="select" value={folder} onChange={e => setFolder(e.target.value)} disabled={isSample}><option value="">All folders</option>{folderOptions.map(([slug, name]) => <option key={slug} value={slug}>{name}</option>)}</select></label>
        {canSearchAll && <label><span>Search</span><select className="select" value={scope} onChange={e => setScope(e.target.value as "mine" | "all")}><option value="mine">My documents</option><option value="all">All users (admin)</option></select></label>}
      </div>
      <div className={styles.inputRow}>
        <label className="sr-only" htmlFor="ask-question">Your question</label>
        <textarea id="ask-question" className="textarea" rows={2} maxLength={2000} placeholder="Ask about your evidence…" value={question} onChange={e => setQuestion(e.target.value)} onKeyDown={onKey} disabled={isSample} />
        <button className="button primary" type="submit" disabled={busy || isSample || !question.trim()}>{busy ? <Loader2 className="spin" size={16} /> : <SendHorizontal size={16} />}Ask</button>
      </div>
      <p className="field-help">Answers are a research aid, not legal advice. Check each statement against its source.</p>
    </form>
  </section>;
}
