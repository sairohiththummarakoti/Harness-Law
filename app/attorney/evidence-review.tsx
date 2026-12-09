"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { Check, ChevronLeft, ChevronRight, Download, Highlighter, MessageSquare, Search, Send, Trash2, ZoomIn, ZoomOut } from "lucide-react";
import { CRITERIA, type Evidence } from "@/lib/model";
import type { EvidenceAnnotationRecord, EvidenceReviewRecord, EvidenceReviewStatus, PortalCaseItem } from "@/lib/attorney/portal";
import styles from "./attorney.module.css";

const REVIEW_STATUS_LABELS: { value: EvidenceReviewStatus; label: string }[] = [
  { value: "not_reviewed", label: "Not reviewed" },
  { value: "under_review", label: "Under review" },
  { value: "accepted", label: "Accepted" },
  { value: "needs_clarification", label: "Needs clarification" },
  { value: "rejected", label: "Rejected" },
  { value: "superseded", label: "Superseded" },
];

const COLORS: { id: EvidenceAnnotationRecord["color"]; hex: string }[] = [
  { id: "blue", hex: "#788d9b" },
  { id: "red", hex: "#a47672" },
  { id: "green", hex: "#788d79" },
  { id: "amber", hex: "#ac9673" },
  { id: "violet", hex: "#928897" },
];

export default function EvidenceReviewSystem({
  caseItem,
  reviews,
  annotations,
  busy,
  onPortalAction,
  initialObjectId,
}: {
  caseItem: PortalCaseItem;
  reviews: EvidenceReviewRecord[];
  annotations: EvidenceAnnotationRecord[];
  busy: boolean;
  onPortalAction: (payload: Record<string, unknown>, successMsg: string) => Promise<boolean>;
  initialObjectId?: string;
}) {
  const docs = caseItem.state.documents.filter(d => !d.sample);
  const [selectedDocId, setSelectedDocId] = useState(initialObjectId || docs[0]?.id || "");
  useEffect(() => {
    if (initialObjectId) setSelectedDocId(initialObjectId);
  }, [initialObjectId]);
  const doc: Evidence | undefined = docs.find(d => d.id === selectedDocId || d.objectId === selectedDocId) ?? docs[0];
  const objectId = doc ? (doc.objectId || doc.id) : "";

  const existingReview = reviews.find(r => r.caseId === caseItem.caseId && r.objectId === objectId);
  const docAnnotations = annotations.filter(a => a.caseId === caseItem.caseId && a.objectId === objectId);

  // PDF viewer state
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const pdfDocRef = useRef<{ numPages: number; getPage: (n: number) => Promise<unknown>; destroy?: () => Promise<void> } | null>(null);
  const renderTaskRef = useRef<{ cancel: () => void; promise: Promise<unknown> } | null>(null);
  const [pdfVersion, setPdfVersion] = useState(0);
  const [viewerMode, setViewerMode] = useState<"canvas" | "embed">("canvas");
  const [pageNum, setPageNum] = useState(1);
  const [numPages, setNumPages] = useState(1);
  const [scale, setScale] = useState(1.1);
  const [pageText, setPageText] = useState("");
  const [searchQuery, setSearchQuery] = useState("");
  const [previewError, setPreviewError] = useState("");
  const [loadingDoc, setLoadingDoc] = useState(false);

  // Annotation composer
  const [annColor, setAnnColor] = useState<EvidenceAnnotationRecord["color"]>("violet");
  const [annKind, setAnnKind] = useState<EvidenceAnnotationRecord["kind"]>("highlight");
  const [annQuote, setAnnQuote] = useState("");
  const [annComment, setAnnComment] = useState("");

  // Right panel intelligence form
  const [reviewStatus, setReviewStatus] = useState<EvidenceReviewStatus>(existingReview?.reviewStatus ?? "not_reviewed");
  const [roleTier, setRoleTier] = useState<"primary" | "supporting">(existingReview?.roleTier ?? "primary");
  const [criteria, setCriteria] = useState<string[]>(existingReview?.associatedCriteria ?? doc?.associations.map(a => a.criterion) ?? []);
  const [aiStatus, setAiStatus] = useState<"pending" | "accepted" | "rejected">(existingReview?.aiSuggestionStatus ?? "pending");
  const [extractedVerified, setExtractedVerified] = useState<boolean>(existingReview?.extractedVerified ?? false);
  const [weaknesses, setWeaknesses] = useState(existingReview?.weaknesses ?? "");
  const [missingProof, setMissingProof] = useState(existingReview?.missingProof ?? "");
  const [requestDocMsg, setRequestDocMsg] = useState("");

  useEffect(() => {
    const rev = reviews.find(r => r.caseId === caseItem.caseId && r.objectId === objectId);
    setReviewStatus(rev?.reviewStatus ?? "not_reviewed");
    setRoleTier(rev?.roleTier ?? "primary");
    setCriteria(rev?.associatedCriteria ?? doc?.associations.map(a => a.criterion) ?? []);
    setAiStatus(rev?.aiSuggestionStatus ?? "pending");
    setExtractedVerified(rev?.extractedVerified ?? false);
    setWeaknesses(rev?.weaknesses ?? "");
    setMissingProof(rev?.missingProof ?? "");
    setAnnQuote("");
    setAnnComment("");
    setRequestDocMsg("");
    setPageNum(1);
    setNumPages(1);
    setPageText("");
    setPreviewError("");
  }, [objectId, caseItem.caseId]);

  const inlineUrl = doc
    ? `/api/attorney/evidence?caseId=${encodeURIComponent(caseItem.caseId)}&objectId=${encodeURIComponent(objectId)}&inline=1`
    : "";
  const downloadUrl = doc
    ? `/api/attorney/evidence?caseId=${encodeURIComponent(caseItem.caseId)}&objectId=${encodeURIComponent(objectId)}`
    : "";

  const isPdf = doc ? /\.pdf$/i.test(doc.name) || doc.kind === "PDF" : false;
  const isImage = doc ? /\.(png|jpe?g|webp)$/i.test(doc.name) : false;

  // 1. Fetch PDF bytes and parse document once per document URL
  useEffect(() => {
    if (!doc || !isPdf || !inlineUrl) {
      pdfDocRef.current = null;
      return;
    }
    let cancelled = false;
    const abort = new AbortController();
    setLoadingDoc(true);
    setPreviewError("");
    pdfDocRef.current = null;
    (async () => {
      try {
        const res = await fetch(inlineUrl, { credentials: "same-origin", cache: "no-store", signal: abort.signal });
        if (!res.ok) {
          let detail = `HTTP ${res.status}`;
          try {
            const j = await res.json() as { error?: string };
            if (j?.error) detail = j.error;
          } catch { /* ignore */ }
          throw new Error(detail);
        }
        const buf = await res.arrayBuffer();
        if (cancelled) return;
        const pdfjs = await import("pdfjs-dist");
        pdfjs.GlobalWorkerOptions.workerSrc = "/form-import-pdf/6.5.438/pdf.worker.mjs";
        const loadingTask = pdfjs.getDocument({ data: new Uint8Array(buf) });
        const pdf = await loadingTask.promise;
        if (cancelled) {
          void (pdf as unknown as { destroy?: () => Promise<void> }).destroy?.();
          return;
        }
        pdfDocRef.current = pdf as unknown as typeof pdfDocRef.current;
        setNumPages(pdf.numPages);
        setPdfVersion(v => v + 1);
      } catch (err) {
        if (!cancelled && !(err instanceof DOMException && err.name === "AbortError")) {
          const msg = err instanceof Error ? err.message : "Could not load PDF.";
          setPreviewError(`${msg} — switched to Browser PDF view.`);
          setViewerMode("embed");
        }
      } finally {
        if (!cancelled) setLoadingDoc(false);
      }
    })();
    return () => {
      cancelled = true;
      abort.abort();
      const prev = pdfDocRef.current;
      pdfDocRef.current = null;
      if (prev?.destroy) void prev.destroy();
    };
  }, [doc, inlineUrl, isPdf]);

  // 2. Render current page on canvas (cancels any prior in-flight render task)
  useEffect(() => {
    const pdf = pdfDocRef.current;
    if (!isPdf || viewerMode !== "canvas" || !pdf || pdfVersion === 0) return;
    let cancelled = false;
    (async () => {
      try {
        renderTaskRef.current?.cancel();
      } catch { /* ignore */ }
      try {
        setLoadingDoc(true);
        const safePage = Math.min(Math.max(1, pageNum), pdf.numPages);
        const page = await pdf.getPage(safePage) as {
          getViewport: (opts: { scale: number }) => { width: number; height: number };
          render: (opts: unknown) => { cancel: () => void; promise: Promise<unknown> };
          getTextContent: () => Promise<{ items: Array<{ str?: string }> }>;
        };
        if (cancelled) return;
        const viewport = page.getViewport({ scale });
        const canvas = canvasRef.current;
        if (canvas) {
          const ctx = canvas.getContext("2d");
          if (ctx) {
            canvas.width = viewport.width;
            canvas.height = viewport.height;
            const task = page.render({ canvasContext: ctx, viewport, canvas });
            renderTaskRef.current = task;
            await task.promise;
          }
        }
        if (cancelled) return;
        const textContent = await page.getTextContent();
        if (!cancelled) {
          setPageText(textContent.items.map(i => (typeof i.str === "string" ? i.str : "")).join(" "));
          setPreviewError("");
        }
      } catch (err) {
        const name = err && typeof err === "object" && "name" in err ? String((err as { name: unknown }).name) : "";
        if (!cancelled && name !== "RenderingCancelledException") {
          setPreviewError("Canvas render failed. Switched to Browser PDF view.");
          setViewerMode("embed");
        }
      } finally {
        if (!cancelled) setLoadingDoc(false);
      }
    })();
    return () => {
      cancelled = true;
      try { renderTaskRef.current?.cancel(); } catch { /* ignore */ }
    };
  }, [isPdf, pageNum, scale, pdfVersion, viewerMode]);

  if (!docs.length || !doc) {
    return (
      <div className={styles.card}>
        <div className={styles.cardBody}>
          <small style={{ color: "var(--at-muted)" }}>No evidence documents have been uploaded to this case yet.</small>
        </div>
      </div>
    );
  }

  const aiSuggestedCriteria = doc.associations.filter(a => a.status === "proposed").map(a => a.criterion);
  const searchMatches = searchQuery.trim() && pageText
    ? pageText.toLowerCase().split(searchQuery.trim().toLowerCase()).length - 1
    : 0;

  function toggleCriterion(id: string) {
    setCriteria(prev => prev.includes(id) ? prev.filter(c => c !== id) : [...prev, id]);
  }

  function saveAssessment(override?: Partial<{ reviewStatus: EvidenceReviewStatus; aiSuggestionStatus: "pending" | "accepted" | "rejected"; associatedCriteria: string[] }>) {
    void onPortalAction({
      action: "save_evidence_review",
      caseId: caseItem.caseId,
      objectId,
      reviewStatus: override?.reviewStatus ?? reviewStatus,
      roleTier,
      associatedCriteria: override?.associatedCriteria ?? criteria,
      aiSuggestionStatus: override?.aiSuggestionStatus ?? aiStatus,
      extractedVerified,
      weaknesses,
      missingProof,
    }, "Evidence assessment saved.");
  }

  async function submitAnnotation(e: FormEvent) {
    e.preventDefault();
    if (!await onPortalAction({
      action: "add_annotation",
      caseId: caseItem.caseId,
      objectId,
      page: pageNum,
      color: annColor,
      kind: annKind,
      quote: annQuote,
      comment: annComment,
    }, "Annotation saved.")) return;
    setAnnQuote("");
    setAnnComment("");
  }

  async function sendAdditionalDocRequest(e: FormEvent) {
    e.preventDefault();
    if (!requestDocMsg.trim()) return;
    if (!await onPortalAction({
      action: "send_message",
      caseId: caseItem.caseId,
      body: `[Document Request · ${doc?.name}] ${requestDocMsg.trim()}`,
    }, "Additional document request sent to applicant.")) return;
    setRequestDocMsg("");
  }

  return (
    <div className={styles.reviewShell}>
      {/* LEFT PANEL: Evidence list */}
      <aside className={styles.reviewPanel} aria-label="Evidence list">
        <div className={styles.reviewPanelHead}>
          <h3>Evidence List ({docs.length})</h3>
        </div>
        <div className={styles.reviewScroll}>
          {docs.map(item => {
            const itemObjId = item.objectId || item.id;
            const rev = reviews.find(r => r.caseId === caseItem.caseId && r.objectId === itemObjId);
            const st = rev?.reviewStatus ?? "not_reviewed";
            const stLabel = REVIEW_STATUS_LABELS.find(s => s.value === st)?.label ?? "Not reviewed";
            const itemCriteria = rev?.associatedCriteria.length ? rev.associatedCriteria : item.associations.map(a => a.criterion);
            const active = item.id === doc.id;
            return (
              <button
                key={item.id}
                type="button"
                className={`${styles.docItem} ${active ? styles.docItemActive : ""}`}
                onClick={() => setSelectedDocId(item.id)}
              >
                <strong>{item.name}</strong>
                <small>{item.kind} · {new Date(item.uploadedAt).toLocaleDateString()}</small>
                <div className={styles.row} style={{ marginTop: 4 }}>
                  <span className={st === "accepted" ? styles.pillGreen : st === "rejected" ? styles.pillRed : st === "needs_clarification" ? styles.pillAmber : styles.pill}>{stLabel}</span>
                  {itemCriteria.map(c => <span key={c} className={styles.pillCyan}>{c}</span>)}
                </div>
              </button>
            );
          })}
        </div>
      </aside>

      {/* CENTER PANEL: Document viewer + annotations */}
      <section className={styles.reviewPanel} aria-label="Document viewer">
        <div className={styles.viewerToolbar}>
          <div className={styles.row}>
            <strong style={{ fontSize: 13 }}>{doc.name}</strong>
            {isPdf && (
              <>
                <button type="button" className={styles.btnSecondary} onClick={() => setViewerMode(m => m === "canvas" ? "embed" : "canvas")}>
                  {viewerMode === "canvas" ? "Browser PDF" : "Canvas View"}
                </button>
                {viewerMode === "canvas" && (
                  <>
                    <button type="button" className={styles.btnSecondary} disabled={pageNum <= 1} onClick={() => setPageNum(p => Math.max(1, p - 1))} aria-label="Previous page"><ChevronLeft size={14} /></button>
                    <span style={{ fontSize: 12, fontWeight: 600 }}>Page {pageNum} of {numPages}</span>
                    <button type="button" className={styles.btnSecondary} disabled={pageNum >= numPages} onClick={() => setPageNum(p => Math.min(numPages, p + 1))} aria-label="Next page"><ChevronRight size={14} /></button>
                    <button type="button" className={styles.btnSecondary} onClick={() => setScale(s => Math.max(0.6, +(s - 0.15).toFixed(2)))} aria-label="Zoom out"><ZoomOut size={14} /></button>
                    <span style={{ fontSize: 12 }}>{Math.round(scale * 100)}%</span>
                    <button type="button" className={styles.btnSecondary} onClick={() => setScale(s => Math.min(2, +(s + 0.15).toFixed(2)))} aria-label="Zoom in"><ZoomIn size={14} /></button>
                  </>
                )}
              </>
            )}
          </div>
          <div className={styles.row}>
            <div className={styles.row} style={{ gap: 4 }}>
              <Search size={13} />
              <input
                className={styles.input}
                style={{ width: 150, padding: "4px 8px" }}
                placeholder="Search text…"
                value={searchQuery}
                onChange={e => setSearchQuery(e.target.value)}
              />
              {searchQuery.trim() && <span className={styles.pillCyan}>{searchMatches} match(es)</span>}
            </div>
            <a className={styles.btnSecondary} href={downloadUrl}><Download size={13} /> Download</a>
          </div>
        </div>

        <div className={styles.viewerCanvasWrap}>
          {isPdf && (
            <>
              {loadingDoc && <small style={{ color: "var(--at-muted)" }}>Rendering page {pageNum}…</small>}
              {previewError && (
                <div className={styles.errorBox}>
                  {previewError}
                  {doc.excerpt && (
                    <pre style={{ marginTop: 8, padding: 10, background: "var(--at-surface)", color: "var(--at-text)", border: "1px solid var(--border-subtle)", whiteSpace: "pre-wrap", fontSize: 12.5 }}>
                      {doc.excerpt}
                    </pre>
                  )}
                </div>
              )}
              {viewerMode === "canvas" ? (
                <canvas ref={canvasRef} style={{ maxWidth: "100%", border: "1px solid var(--border-subtle)", background: "#fff" }} />
              ) : (
                <iframe
                  src={inlineUrl}
                  title={doc.name}
                  style={{ width: "100%", height: "640px", border: "1px solid var(--border-subtle)", background: "#fff" }}
                />
              )}
            </>
          )}
          {isImage && <img src={inlineUrl} alt={doc.name} style={{ maxWidth: "100%", maxHeight: 520, border: "1px solid var(--at-border)" }} />}
          {!isPdf && !isImage && (
            <div className={styles.card} style={{ width: "100%" }}>
              <div className={styles.cardBody}>
                <strong>Extracted / Stored Preview</strong>
                <pre style={{ whiteSpace: "pre-wrap", fontSize: 13, margin: 0 }}>{doc.excerpt || "Preview not available for this file type. Use Download to open the original document."}</pre>
              </div>
            </div>
          )}

          {/* Highlighting, Annotations & Comments */}
          <div className={styles.card} style={{ width: "100%" }}>
            <div className={styles.cardHead}>
              <h3><Highlighter size={14} style={{ display: "inline", marginRight: 5 }} /> Annotations &amp; Highlights ({docAnnotations.length})</h3>
              <div className={styles.row}>
                {COLORS.map(c => (
                  <button
                    key={c.id}
                    type="button"
                    aria-label={`Color ${c.id}`}
                    onClick={() => setAnnColor(c.id)}
                    style={{
                      width: 18, height: 18, borderRadius: 2, background: c.hex, cursor: "pointer",
                      border: annColor === c.id ? "2px solid var(--at-text)" : "1px solid transparent",
                    }}
                  />
                ))}
              </div>
            </div>
            <div className={styles.cardBody}>
              <form onSubmit={submitAnnotation} style={{ display: "grid", gap: 8 }}>
                <div className={styles.row}>
                  <select className={styles.select} style={{ width: 140 }} value={annKind} onChange={e => setAnnKind(e.target.value as EvidenceAnnotationRecord["kind"])}>
                    <option value="highlight">Highlight</option>
                    <option value="comment">Comment</option>
                    <option value="note">Note</option>
                  </select>
                  <input className={styles.input} style={{ flex: 1 }} placeholder={`Highlighted quote from page ${pageNum}…`} value={annQuote} onChange={e => setAnnQuote(e.target.value)} />
                </div>
                <div className={styles.row}>
                  <input className={styles.input} style={{ flex: 1 }} placeholder="Attorney comment or annotation…" value={annComment} onChange={e => setAnnComment(e.target.value)} />
                  <button type="submit" className={styles.btnSecondary} disabled={busy}>Add</button>
                </div>
              </form>
              {docAnnotations.map(a => (
                <div key={a.id} className={`${styles.annCard} ${a.color === "blue" ? styles.annBlue : a.color === "red" ? styles.annRed : a.color === "green" ? styles.annGreen : a.color === "amber" ? styles.annAmber : styles.annViolet}`}>
                  <div className={styles.row} style={{ justifyContent: "space-between" }}>
                    <span style={{ fontSize: 11, fontWeight: 700, color: "var(--at-muted)" }}>{a.kind.toUpperCase()} · Page {a.page}</span>
                    <button type="button" className={styles.btnSecondary} style={{ padding: "2px 6px" }} onClick={() => void onPortalAction({ action: "delete_annotation", annotationId: a.id }, "Annotation removed.")} aria-label="Delete annotation"><Trash2 size={12} /></button>
                  </div>
                  {a.quote && <em style={{ fontSize: 12 }}>“{a.quote}”</em>}
                  {a.comment && <span style={{ fontSize: 13 }}>{a.comment}</span>}
                </div>
              ))}
            </div>
          </div>
        </div>
      </section>

      {/* RIGHT PANEL: Evidence intelligence */}
      <aside className={styles.reviewPanel} aria-label="Evidence intelligence">
        <div className={styles.reviewPanelHead}>
          <h3>Evidence Intelligence</h3>
          <span className={styles.pillAmber}>AI = Advisory only</span>
        </div>
        <div className={styles.reviewScroll}>
          {/* Verification status */}
          <label style={{ display: "grid", gap: 4, fontSize: 12, fontWeight: 700 }}>
            Attorney Review Status
            <select className={styles.select} value={reviewStatus} onChange={e => setReviewStatus(e.target.value as EvidenceReviewStatus)}>
              {REVIEW_STATUS_LABELS.map(s => <option key={s.value} value={s.value}>{s.label}</option>)}
            </select>
          </label>

          {/* Primary vs Supporting */}
          <div style={{ display: "grid", gap: 4 }}>
            <span style={{ fontSize: 12, fontWeight: 700 }}>Evidence Role</span>
            <div className={styles.row}>
              <button type="button" className={roleTier === "primary" ? styles.btnToggleActive : styles.btnSecondary} onClick={() => setRoleTier("primary")}>Primary Evidence</button>
              <button type="button" className={roleTier === "supporting" ? styles.btnToggleActive : styles.btnSecondary} onClick={() => setRoleTier("supporting")}>Supporting</button>
            </div>
          </div>

          {/* Suggested EB-1A criteria */}
          <div className={styles.listRow} style={{ flexDirection: "column" }}>
            <strong>Suggested EB-1A Criteria (AI Recommendation)</strong>
            <small>{aiSuggestedCriteria.length ? aiSuggestedCriteria.join(", ") : "No automated suggestions yet"} · Status: {aiStatus}</small>
            <div className={styles.row}>
              <button type="button" className={styles.btnSecondary} disabled={busy} onClick={() => {
                setAiStatus("accepted");
                const merged = [...new Set([...criteria, ...aiSuggestedCriteria])];
                setCriteria(merged);
                saveAssessment({ aiSuggestionStatus: "accepted", associatedCriteria: merged });
              }}><Check size={12} /> Accept Mapping</button>
              <button type="button" className={styles.btnSecondary} disabled={busy} onClick={() => {
                setAiStatus("rejected");
                saveAssessment({ aiSuggestionStatus: "rejected" });
              }}>Reject</button>
            </div>
          </div>

          {/* Change associated criteria */}
          <div style={{ display: "grid", gap: 4 }}>
            <span style={{ fontSize: 12, fontWeight: 700 }}>Associated EB-1A Criteria</span>
            <div className={styles.row}>
              {CRITERIA.map(c => (
                <button
                  key={c.id}
                  type="button"
                  className={criteria.includes(c.id) ? styles.btnToggleActive : styles.btnSecondary}
                  style={{ padding: "3px 7px", fontSize: 11 }}
                  onClick={() => toggleCriterion(c.id)}
                >
                  {c.id}
                </button>
              ))}
            </div>
          </div>

          {/* AI-extracted information + verification */}
          <div className={styles.listRow} style={{ flexDirection: "column" }}>
            <strong>AI-Extracted Information</strong>
            <small>{doc.excerpt ? doc.excerpt.slice(0, 240) : "Extraction pending / not yet run."}</small>
            <label className={styles.row} style={{ fontSize: 12, fontWeight: 600 }}>
              <input type="checkbox" checked={extractedVerified} onChange={e => setExtractedVerified(e.target.checked)} />
              Verified against original document
            </label>
          </div>

          {/* Weaknesses & missing proof */}
          <label style={{ display: "grid", gap: 4, fontSize: 12, fontWeight: 700 }}>
            Attorney Assessment &amp; Weaknesses
            <textarea className={styles.textarea} rows={2} value={weaknesses} onChange={e => setWeaknesses(e.target.value)} placeholder="Record evidentiary weaknesses or gaps…" />
          </label>
          <label style={{ display: "grid", gap: 4, fontSize: 12, fontWeight: 700 }}>
            Missing Supporting Information
            <textarea className={styles.textarea} rows={2} value={missingProof} onChange={e => setMissingProof(e.target.value)} placeholder="Specify missing corroborating proof…" />
          </label>

          <button type="button" className={styles.btnPrimary} disabled={busy} onClick={() => saveAssessment()}>
            Save Attorney Assessment
          </button>

          {/* Request additional documents */}
          <form onSubmit={sendAdditionalDocRequest} style={{ display: "grid", gap: 6, borderTop: "1px solid var(--at-border)", paddingTop: 10 }}>
            <span style={{ fontSize: 12, fontWeight: 700 }}><MessageSquare size={12} style={{ display: "inline", marginRight: 4 }} />Request Additional Documents</span>
            <input className={styles.input} value={requestDocMsg} onChange={e => setRequestDocMsg(e.target.value)} placeholder="Ask applicant for missing pages/exhibits…" />
            <button type="submit" className={styles.btnSecondary} disabled={busy || !requestDocMsg.trim()}><Send size={12} /> Send Request</button>
          </form>
        </div>
      </aside>
    </div>
  );
}
