"use client";

import { useCallback, useEffect, useState } from "react";
import { ArrowDownToLine, ExternalLink, FileText, Loader2, RefreshCw } from "lucide-react";

type Doc = { file: string; title: string; criterion: string; createdAt: string; papers: number; pages: number; viewUrl: string; downloadUrl: string };

/** Documents Harness prepared from the applicant's own evidence, e.g. the authorship section. */
export function HarnessDocuments({ userId, isSample }: { userId: string; isSample: boolean }) {
  const [docs, setDocs] = useState<Doc[] | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  const load = useCallback(async () => {
    if (isSample) { setDocs([]); return; }
    setLoading(true); setError("");
    try {
      const response = await fetch("/api/evidence/harness-documents", { credentials: "same-origin", headers: { "X-Harness-Account": userId } });
      const body = await response.json().catch(() => ({})) as { documents?: Doc[]; error?: string };
      if (!response.ok) throw new Error(body.error || "Your Harness documents could not be loaded.");
      setDocs(body.documents ?? []);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Your Harness documents could not be loaded.");
    } finally { setLoading(false); }
  }, [userId, isSample]);

  useEffect(() => { void load(); }, [load]);

  return <>
    <div className="page-heading"><div><span className="eyebrow">HARNESS DOCUMENT</span><h1>Harness document</h1>
      <p className="title-subtitle">Petition sections Harness prepared from your evidence. Each one is a draft for attorney review.</p></div>
      <button className="button secondary" onClick={() => void load()} disabled={loading}>{loading ? <Loader2 size={16} className="spin" /> : <RefreshCw size={16} />}Refresh</button></div>
    {error && <div className="notice warning" role="alert"><p>{error}</p></div>}
    {docs === null && !error && <div className="panel"><div className="panel-body"><Loader2 size={18} className="spin" /> Loading…</div></div>}
    {docs && docs.length === 0 && <div className="panel"><div className="panel-body">
      <FileText size={22} /><h3>No Harness documents yet</h3>
      <p className="field-help">When Harness prepares a section from your uploaded evidence, it appears here as a PDF you can open or download.</p></div></div>}
    {docs && docs.length > 0 && <div className="panel"><div className="composition-options">{docs.map(doc =>
      <div className="option-row" key={doc.file}>
        <span className="option-label"><FileText size={18} /><span><strong>{doc.title}</strong>
          <small>{[doc.criterion, doc.papers ? `${doc.papers} papers` : "", doc.pages ? `${doc.pages} pages` : "", doc.createdAt ? new Date(doc.createdAt).toLocaleString() : ""].filter(Boolean).join(" · ")}</small></span></span>
        <span className="inline-actions">
          <a className="button secondary small" href={doc.viewUrl} target="_blank" rel="noreferrer"><ExternalLink size={14} />Open</a>
          <a className="button secondary small" href={doc.downloadUrl}><ArrowDownToLine size={14} />Download</a>
        </span>
      </div>)}</div></div>}
  </>;
}
