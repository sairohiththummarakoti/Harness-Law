"use client";

import { useCallback, useEffect, useState } from "react";
import { AlertCircle, ArrowDownToLine, ExternalLink, FileText, Loader2, RefreshCw } from "lucide-react";

type Doc = {
  file: string; title: string; criterion: string; createdAt: string; papers: number; pages: number; viewUrl: string; downloadUrl: string;
  status?: "ready" | "processing" | "failed"; requestId?: string; folder?: string; progress?: string; error?: string;
};

/** Documents Harness prepared from the applicant's own evidence: one section per EB-1A criterion found.
 * New ones are requested from a folder's menu in the Evidence library ("Create Harness document"). */
export function HarnessDocuments({ userId, isSample, pending = 0 }: { userId: string; isSample: boolean; pending?: number }) {
  const [docs, setDocs] = useState<Doc[] | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [waiting, setWaiting] = useState(pending > 0);

  const load = useCallback(async () => {
    if (isSample) { setDocs([]); return; }
    setLoading(true); setError("");
    try {
      const response = await fetch("/api/evidence/harness-documents", { credentials: "same-origin", headers: { "X-Harness-Account": userId } });
      const body = await response.json().catch(() => ({})) as { documents?: Doc[]; error?: string };
      if (!response.ok) throw new Error(body.error || "Your Harness documents could not be loaded.");
      const list = body.documents ?? [];
      setDocs(list);
      if (list.some(doc => doc.status === "processing")) setWaiting(false);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Your Harness documents could not be loaded.");
    } finally { setLoading(false); }
  }, [userId, isSample]);

  useEffect(() => { void load(); }, [load]);
  useEffect(() => { if (pending > 0) setWaiting(true); }, [pending]);
  const running = waiting || !!docs?.some(doc => doc.status === "processing");
  useEffect(() => {                                      // keep the list fresh while Harness is working
    if (!running) return;
    const timer = window.setInterval(() => void load(), 10000);
    const stop = window.setTimeout(() => setWaiting(false), 120000);
    return () => { window.clearInterval(timer); window.clearTimeout(stop); };
  }, [running, load]);

  return <>
    <div className="page-heading"><div><span className="eyebrow">HARNESS DOCUMENT</span><h1>Harness document</h1>
      <p className="title-subtitle">Petition sections Harness prepared from your evidence. Each one is a draft for attorney review.</p></div>
      <button className="button secondary" onClick={() => void load()} disabled={loading}>{loading ? <Loader2 size={16} className="spin" /> : <RefreshCw size={16} />}Refresh</button></div>
    {error && <div className="notice warning" role="alert"><p>{error}</p></div>}
    {waiting && !docs?.some(doc => doc.status === "processing") && <div className="notice info" role="status"><Loader2 size={16} className="spin" /><p>Request sent. Harness is starting on your folder; it appears below in a moment.</p></div>}
    {docs === null && !error && <div className="panel"><div className="panel-body"><Loader2 size={18} className="spin" /> Loading…</div></div>}
    {docs && docs.length === 0 && !waiting && <div className="panel"><div className="panel-body">
      <FileText size={22} /><h3>No Harness documents yet</h3>
      <p className="field-help">In the Evidence library, open a folder of evidence (papers, awards, press, letters…) and choose <strong>Create Harness document</strong>. Harness sorts each document to its EB-1A criterion and the PDF appears here, usually within a minute or two.</p></div></div>}
    {docs && docs.length > 0 && <div className="panel"><div className="composition-options">{docs.map((doc, i) =>
      <div className="option-row" key={doc.requestId || doc.file || i}>
        <span className="option-label">{doc.status === "processing" ? <Loader2 size={18} className="spin" /> : doc.status === "failed" ? <AlertCircle size={18} /> : <FileText size={18} />}<span><strong>{doc.title}</strong>
          <small>{doc.status === "processing" ? [doc.folder ? `Folder ${doc.folder}` : "", doc.progress || "Preparing…"].filter(Boolean).join(" · ")
            : doc.status === "failed" ? doc.error || "Harness could not prepare this document."
            : [doc.criterion, doc.papers ? `${doc.papers} ${doc.papers === 1 ? "exhibit" : "exhibits"}` : "", doc.pages ? `${doc.pages} pages` : "", doc.createdAt ? new Date(doc.createdAt).toLocaleString() : ""].filter(Boolean).join(" · ")}</small></span></span>
        {(!doc.status || doc.status === "ready") && <span className="inline-actions">
          <a className="button secondary small" href={doc.viewUrl} target="_blank" rel="noreferrer"><ExternalLink size={14} />Open</a>
          <a className="button secondary small" href={doc.downloadUrl}><ArrowDownToLine size={14} />Download</a>
        </span>}
      </div>)}</div></div>}
  </>;
}
