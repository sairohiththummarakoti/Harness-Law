"use client";

import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import {
  Bold, Check, CheckCircle2, Download, Eraser, FileText, FolderOpen, History, ArrowLeft, Italic, List, Lock,
  MessageSquare, PanelLeft, Plus, Quote, Scale, Send, Share2, ShieldCheck, Type, Underline, Unlock, X,
} from "lucide-react";
import { CRITERIA, type CaseState, type Claim } from "@/lib/model";
import { DraftFrame, DraftTextArea, WritingTools } from "./draft-studio";
import styles from "./grammarly-draft-editor.module.css";

export interface DraftCommentItem {
  id: string;
  targetId: string;
  authorName: string;
  status: string;
  note: string;
  createdAt: number;
}

export interface DraftPageEntry {
  key: string;
  target: string;
  label: string;
  criterionId: string;
  claim: Claim;
}

type DrawerTab = "comments" | "score" | "history" | null;

interface GrammarlyDraftEditorProps {
  role: "petitioner" | "attorney";
  caseState: CaseState;
  comments: DraftCommentItem[];
  busy?: boolean;
  saveFeedback?: string;
  onSaveClaimEdit: (target: string, claimId: string, text: string) => void | Promise<void>;
  onChangeAccess?: (access: "read_comment" | "edit") => void;
  onPostComment?: (claimId: string, note: string) => Promise<boolean>;
  onApproveClaim?: (claimId: string, approve: boolean) => void | Promise<void>;
  onToggleLock?: (target: string, claimId: string, locked: boolean) => void;
  onMarkApplicantReviewed?: (target: string, claimId: string) => void;
  onAddManualSection?: (criterion: string, text: string) => void;
  onOpenEvidence?: (sourceId: string) => void;
  onChooseCriteria?: () => void;
  onBack?: () => void;
  onChooseSections?: () => void;
  onDownload?: () => void;
}

export function GrammarlyDraftEditor({
  role,
  caseState,
  comments,
  busy = false,
  saveFeedback = "",
  onSaveClaimEdit,
  onChangeAccess,
  onPostComment,
  onApproveClaim,
  onToggleLock,
  onMarkApplicantReviewed,
  onAddManualSection,
  onOpenEvidence,
  onBack, onChooseCriteria, onChooseSections, onDownload,
}: GrammarlyDraftEditorProps) {
  const entries = useMemo<DraftPageEntry[]>(() => {
    const out: DraftPageEntry[] = [];
    if (caseState.composition?.claims?.length) {
      caseState.composition.claims.forEach((claim, idx) => {
        const crit = claim.id.split("-")[0] || "COMP";
        const info = CRITERIA.find(c => c.id === crit);
        out.push({
          key: `composition:${claim.id}`,
          target: "composition",
          label: info ? `${info.shortTitle} · §${idx + 1}` : `Draft Section ${idx + 1}`,
          criterionId: crit,
          claim,
        });
      });
    }
    for (const [cid, run] of Object.entries(caseState.runs || {})) {
      const info = CRITERIA.find(c => c.id === cid);
      for (const claim of run.result?.claims || []) {
        out.push({
          key: `${cid}:${claim.id}`,
          target: cid,
          label: `${cid} · ${info?.shortTitle || cid}`,
          criterionId: cid,
          claim,
        });
      }
    }
    return out;
  }, [caseState]);

  const [sidebarOpen, setSidebarOpen] = useState(true);
  useEffect(() => { if (window.matchMedia("(max-width: 760px)").matches) setSidebarOpen(false); }, []);
  const [drawer, setDrawer] = useState<DrawerTab>(null);
  const [selectedKey, setSelectedKey] = useState<string>(entries[0]?.key || "");
  const [draftText, setDraftText] = useState("");
  const [dirty, setDirty] = useState(false);
  const [commentDrafts, setCommentDrafts] = useState<Record<string, string>>({});
  const [newCrit, setNewCrit] = useState(caseState.criteria[0] || "C05");
  const [showNewPage, setShowNewPage] = useState(false);
  const [showSlashMenu, setShowSlashMenu] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  const pendingPage = useRef<{criterion: string; known: Set<string>} | null>(null);
  function addPage(text: string) {
    if (!onAddManualSection || !caseState.criteria.includes(newCrit)) return;
    if (active && dirty && !window.confirm("Discard unsaved edits and open a new page?")) return;
    pendingPage.current = { criterion: newCrit, known: new Set(entries.map(entry => entry.key)) };
    onAddManualSection(newCrit, text);
  }
  useEffect(() => {
    const pending = pendingPage.current;
    if (!pending) return;
    const created = entries.find(entry => entry.target === pending.criterion && !pending.known.has(entry.key));
    if (created) { pendingPage.current = null; setSelectedKey(created.key); }
  }, [entries]);

  const active = entries.find(e => e.key === selectedKey) ?? entries[0] ?? null;

  useEffect(() => {
    if (!dirty) return;
    const preventLoss = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ""; };
    window.addEventListener("beforeunload", preventLoss);
    return () => window.removeEventListener("beforeunload", preventLoss);
  }, [dirty]);

  useEffect(() => {
    if (active) {
      setDraftText(active.claim.text);
      setDirty(false);
    } else {
      setDraftText("");
      setDirty(false);
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active?.key, active?.claim.text]);

  const draftAccess = caseState.attorneyDraftAccess ?? "read_comment";
  const attorneyCanEdit = draftAccess === "edit";
  const canEdit = active
    ? !active.claim.locked && (role === "petitioner" || attorneyCanEdit)
    : !!onAddManualSection && caseState.criteria.length > 0;

  const overallScore = useMemo(() => {
    if (!entries.length) return 0;
    const ready = entries.filter(e => e.claim.supportStatus === "supported" && e.claim.reviewStatus !== "unreviewed").length;
    return Math.round((ready / entries.length) * 100);
  }, [entries]);

  const characters = Array.from(draftText).length;
  const pageNumber = active ? entries.indexOf(active) + 1 : 1;

  const commentKey = active?.key ?? "";
  const commentText = commentDrafts[commentKey] ?? "";
  const activeComments = useMemo(() => {
    if (!active) return comments;
    const matching = comments.filter(c => c.targetId === active.claim.id);
    return matching;
  }, [comments, active]);

  function applyFormat(prefix: string, suffix = "") {
    if (!canEdit) return;
    const el = textareaRef.current;
    if (!el) return;
    const start = el.selectionStart ?? draftText.length;
    const end = el.selectionEnd ?? draftText.length;
    const selected = draftText.slice(start, end) || "text";
    const next = draftText.slice(0, start) + prefix + selected + suffix + draftText.slice(end);
    setDraftText(next);
    requestAnimationFrame(() => { el.focus(); el.setSelectionRange(start + prefix.length, start + prefix.length + selected.length); });
    setDirty(true);
    setShowSlashMenu(false);
  }

  function insertTextAtCursor(snippet: string) {
    if (!canEdit) return;
    const el = textareaRef.current;
    const start = el?.selectionStart ?? draftText.length;
    const cleaned = draftText.slice(0, start).endsWith("/") ? draftText.slice(0, start - 1) : draftText.slice(0, start);
    const tail = draftText.slice(el?.selectionEnd ?? start);
    const sep = cleaned && !cleaned.endsWith("\n") && !cleaned.endsWith(" ") ? " " : "";
    setDraftText(`${cleaned}${sep}${snippet}${tail}`);
    const caret = cleaned.length + sep.length + snippet.length;
    requestAnimationFrame(() => { el?.focus(); el?.setSelectionRange(caret, caret); });
    setDirty(true);
    setShowSlashMenu(false);
  }

  function handleTextareaChange(value: string) {
    setDraftText(value);
    setDirty(true);
    if (value.endsWith("/")) setShowSlashMenu(true);
    else if (showSlashMenu) setShowSlashMenu(false);
  }

  async function handleCommentSubmit(e: FormEvent) {
    e.preventDefault();
    if (!active || !commentText.trim() || !onPostComment) return;
    if (await onPostComment(active.claim.id, commentText.trim())) setCommentDrafts(prev => prev[commentKey] === commentText ? { ...prev, [commentKey]: "" } : prev);
  }

  return (
    <DraftFrame compact title="Case draft">
    <div className={`${styles.shell} ${!sidebarOpen ? styles.shellCollapsed : ""}`}>
      {/* LEFT SIDEBAR: Pages / Draft Sections */}
      {sidebarOpen && (
        <aside className={styles.pagesRail} aria-label="Draft pages">
          {onBack && <button type="button" className={styles.backBtn} title="Back to workspace" aria-label="Back to workspace" onClick={() => { if (!dirty || window.confirm("Leave this page and discard unsaved edits?")) onBack(); }}><ArrowLeft size={17}/> Back</button>}
          <div className={styles.docHeaderRow}>
            <FileText size={15} />
            <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
              {caseState.name || "Untitled case draft"}
            </span>
          </div>

          <div className={styles.pagesLabel}>Pages</div>
          <div className={styles.pagesList}>
            {entries.length === 0 ? (
              <div style={{ padding: "8px 10px", fontSize: 12, color: "#6b7280" }}>
                No draft pages yet.
              </div>
            ) : (
              entries.map(entry => (
                <button
                  key={entry.key}
                  type="button"
                  className={`${styles.pageItem} ${active?.key === entry.key ? styles.pageItemActive : ""}`}
                  aria-current={active?.key === entry.key ? "page" : undefined}
                  onClick={() => { if (!dirty || active?.key === entry.key || window.confirm("Discard unsaved edits to this section?")) setSelectedKey(entry.key); }}
                >
                  <span style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0 }}>
                    <FileText size={13} />
                    <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{entry.label}</span>
                  </span>
                  <span className={styles.pageItemSub}>r{entry.claim.revision}</span>
                </button>
              ))
            )}
          </div>

          {role === "petitioner" && onAddManualSection && (
            <>
              <button
                type="button"
                className={styles.newPageBtn}
                onClick={() => caseState.criteria.length ? setShowNewPage(s => !s) : onChooseCriteria?.()}
              >
                <Plus size={14} /> New page
              </button>
              {showNewPage && (
                <div style={{ padding: 8, background: "#ffffff", borderRadius: 6, border: "1px solid #e5e7eb", display: "grid", gap: 6 }}>
                  <select
                    value={newCrit}
                    onChange={e => setNewCrit(e.target.value)}
                    style={{ padding: "5px 6px", fontSize: 12, borderRadius: 4, border: "1px solid #d1d5db" }}
                  >
                    {CRITERIA.filter(c => caseState.criteria.includes(c.id)).map(c => (
                      <option key={c.id} value={c.id}>{c.id} · {c.shortTitle}</option>
                    ))}
                  </select>
                  <button
                    type="button"
                    className={styles.savePrimaryBtn}
                    style={{ justifyContent: "center" }}
                    onClick={() => {
                      const crit = CRITERIA.find(c => c.id === newCrit);
                      addPage(
                        `Evidence supporting ${crit?.shortTitle || newCrit}`,
                      );
                      setShowNewPage(false);
                    }}
                  >
                    Add Section
                  </button>
                </div>
              )}
            </>
          )}
          {onChooseSections && <button type="button" className={styles.chooseBtn} onClick={() => { if (!dirty || window.confirm("Leave this page and discard unsaved edits?")) onChooseSections(); }}><FolderOpen size={16}/>Choose sections</button>}
        </aside>
      )}

      {/* CENTER: Grammarly-style Document Canvas */}
      <div className={styles.centerCol}>
        <header className={styles.topBar}>
          <div className={styles.topLeft}>
            <button
              type="button"
              className={styles.iconBtn}
              onClick={() => setSidebarOpen(o => !o)}
              title="Show or hide draft sections"
              aria-expanded={sidebarOpen}
              aria-label="Show or hide draft sections"
            >
              <PanelLeft size={16} />
            </button>
            <FileText size={15} color="#6b7280" />
            <span className={styles.docTitleText}>{active?.label || caseState.name || "Untitled case draft"}</span>
          </div>

          <div className={styles.topRight}>
            <button
              type="button"
              className={styles.scorePill}
              onClick={() => setDrawer(d => d === "score" ? null : "score")}
              title="View readiness & review score"
            >
              <Scale size={13} /> {entries.length ? `${overallScore}%` : "--"} Overall score
            </button>

            {role === "petitioner" && onChangeAccess ? (
              <label className={styles.accessControl}>
                <Share2 size={14} /> Attorney access
                <select value={draftAccess} aria-label="Attorney draft access" onChange={e => onChangeAccess(e.target.value === "edit" ? "edit" : "read_comment")}>
                  <option value="read_comment">Read and comment</option>
                  <option value="edit">Edit and comment</option>
                </select>
              </label>
            ) : (
              <span className={`${styles.sharePill} ${attorneyCanEdit ? styles.sharePillEdit : styles.sharePillRead}`}>
                <Share2 size={13} />
                {attorneyCanEdit ? "Access: Read, comment & edit" : "Access: Read & comment only"}
              </span>
            )}

            <button
              type="button"
              className={styles.iconBtn}
              onClick={() => setDrawer(d => d === "comments" ? null : "comments")}
              title="Comments & feedback"
              aria-label="Comments"
            >
              <MessageSquare size={16} />
            </button>

            {onDownload && (
              <button type="button" className={styles.iconBtn} onClick={onDownload} title="Download working draft" aria-label="Download working draft">
                <Download size={16} />
              </button>
            )}
          </div>
        </header>

        <div className={styles.canvasScroll}>
          {active ? (
            <div className={styles.canvasInner}>
              <h1 className={styles.sectionHeadingInput}>{active.label}</h1>

              <div className={styles.metaChips}>
                <span className={styles.statusBadge}>Revision {active.claim.revision}</span>
                <span className={`${styles.statusBadge} ${active.claim.supportStatus === "supported" ? styles.statusBadgeGreen : styles.statusBadgeAmber}`}>
                  {active.claim.supportStatus.replace("_", " ")}
                </span>
                <span className={`${styles.statusBadge} ${active.claim.reviewStatus === "attorney_reviewed" ? styles.statusBadgeGreen : ""}`}>
                  {active.claim.reviewStatus.replace("_", " ")}
                </span>
                {active.claim.locked && (
                  <span className={styles.statusBadge}><Lock size={11} /> Locked</span>
                )}
                {role === "attorney" && !attorneyCanEdit && (
                  <span className={`${styles.statusBadge} ${styles.statusBadgeAmber}`}>
                    Read-only (petitioner disabled attorney edits)
                  </span>
                )}
              </div>

              <DraftTextArea
                aria-label="Draft section text"
                ref={textareaRef}
                className={styles.editorTextarea}
                value={draftText}
                readOnly={!canEdit}
                onChange={e => handleTextareaChange(e.target.value)}
                placeholder="Start typing or insert using /"
              />

              {active.claim.citations.length > 0 && (
                <div className={styles.citationStrip}>
                  {active.claim.citations.map((cit, idx) => {
                    const doc = caseState.documents.find(d => d.id === cit.sourceId);
                    return (
                      <button
                        key={`${cit.sourceId}-${idx}`}
                        type="button"
                        className={styles.citationChip}
                        data-open-evidence
                        onClick={() => onOpenEvidence?.(cit.sourceId)}
                      >
                        <Quote size={11} /> Exhibit {doc?.exhibit || cit.sourceId} · p.{cit.page}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          ) : (
            <div className={styles.canvasInner}>
              <h1 className={styles.sectionHeadingInput}>Untitled page</h1>
              {!caseState.criteria.length && onChooseCriteria && <button type="button" className={styles.actionChip} onClick={onChooseCriteria}>Choose a criterion to start writing</button>}
              {onAddManualSection && caseState.criteria.length > 0 ? <DraftTextArea ref={textareaRef} aria-label="New draft text" className={styles.editorTextarea}
                placeholder="Start typing your first page..." value={draftText} onChange={e => handleTextareaChange(e.target.value)} /> : <p>No draft sections yet.</p>}
              {onAddManualSection && caseState.criteria.length > 0 && <label>Criterion <select value={newCrit} onChange={e => setNewCrit(e.target.value)}>{CRITERIA.filter(c => caseState.criteria.includes(c.id)).map(c => <option key={c.id} value={c.id}>{c.shortTitle}</option>)}</select>
              <button type="button" className={styles.savePrimaryBtn} disabled={!draftText.trim()} onClick={() => addPage(draftText.trim())}>Save first page</button></label>}
            </div>
          )}
        </div>

              {showSlashMenu && canEdit && (
                <div style={{ display: "flex", gap: 6, flexWrap: "wrap", padding: 8, background: "#f9fafb", border: "1px solid #e5e7eb", borderRadius: 6 }}>
                  <button type="button" className={styles.actionChip} onClick={() => insertTextAtCursor("Under Kazarian v. USCIS, 596 F.3d 1115 (9th Cir. 2010), ")}>+ Kazarian Standard</button>
                  <button type="button" className={styles.actionChip} onClick={() => insertTextAtCursor("8 C.F.R. § 204.5(h)(3)")}>+ 8 C.F.R. Citation</button>
                </div>
              )}

        {/* Bottom Floating Grammarly Pill Bar */}
        <footer className={styles.bottomBar}>
          <span className={styles.documentStatus}>
            <span>Page {pageNumber} of {Math.max(1, entries.length)}</span>
            <span>{characters.toLocaleString()} characters</span>
          </span>

          <div className={styles.pillBar} role="toolbar" aria-label="Formatting">
            <button type="button" className={styles.fmtBtn} disabled={!canEdit} aria-expanded={showSlashMenu} onClick={() => setShowSlashMenu(open => !open)} title="Writing blocks">/</button>
            <button type="button" className={styles.fmtBtn} disabled={!canEdit} onClick={() => applyFormat("## ", "")} title="Heading"><Type size={14} /></button>
            <button type="button" className={styles.fmtBtn} disabled={!canEdit} onClick={() => applyFormat("**", "**")} title="Bold"><Bold size={14} /></button>
            <button type="button" className={styles.fmtBtn} disabled={!canEdit} onClick={() => applyFormat("*", "*")} title="Italic"><Italic size={14} /></button>
            <button type="button" className={styles.fmtBtn} disabled={!canEdit} onClick={() => applyFormat("__", "__")} title="Underline"><Underline size={14} /></button>
            <button type="button" className={styles.fmtBtn} disabled={!canEdit} onClick={() => applyFormat("\n• ", "")} title="Bullet"><List size={14} /></button>
            <button type="button" className={styles.fmtBtn} disabled={!canEdit} onClick={() => { if (active) { setDraftText(active.claim.text); setDirty(false); } }} title="Reset unsaved edits"><Eraser size={14} /></button>
          </div>

          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <span aria-live="polite">{busy ? "Saving..." : dirty ? "Unsaved edits" : saveFeedback}</span>
            {canEdit && active && dirty && (
              <button
                type="button"
                className={styles.savePrimaryBtn}
                disabled={busy || !draftText.trim()}
                onClick={() => {
                  void onSaveClaimEdit(active.target, active.claim.id, draftText);
                }}
              >
                <Check size={14} /> Save edit
              </button>
            )}
          </div>
        </footer>
      </div>

      {/* RIGHT ASSISTANT DRAWER + VERTICAL ICON RAIL */}
      <div className={styles.rightContainer}>
        {drawer && (
          <aside className={styles.sideDrawer} aria-label="Draft assistant drawer">
            <div className={styles.drawerTitle}>
              <span>
                {drawer === "comments" ? `Comments (${activeComments.length})`
                  : drawer === "score" ? "Review & Approval"
                  : "Revision History"}
              </span>
              <button type="button" className={styles.iconBtn} onClick={() => setDrawer(null)} aria-label="Close panel">
                <X size={15} />
              </button>
            </div>

            {drawer === "comments" && (
              <>
                {activeComments.length === 0 ? (
                  <p style={{ fontSize: 12.5, color: "#6b7280", margin: 0 }}>
                    No comments on this section yet.
                  </p>
                ) : (
                  activeComments.map(c => (
                    <div key={c.id} className={styles.commentCard}>
                      <div style={{ display: "flex", justifyContent: "space-between", gap: 6 }}>
                        <strong>{c.authorName}</strong>
                        <span style={{ fontSize: 11, color: "#6b7280" }}>
                          {new Date(c.createdAt * 1000).toLocaleDateString()}
                        </span>
                      </div>
                      <span style={{ fontSize: 11, color: "#0d8a6d", fontWeight: 600 }}>{c.status.replace("_", " ")}</span>
                      <p style={{ margin: 0 }}>{c.note}</p>
                    </div>
                  ))
                )}

                {onPostComment && active && (
                  <form onSubmit={handleCommentSubmit} style={{ display: "grid", gap: 8, marginTop: 6 }}>
                    <textarea
                      className={styles.commentInput}
                      rows={3}
                      value={commentText}
                      onChange={e => { const value = e.target.value; setCommentDrafts(prev => ({ ...prev, [commentKey]: value })); }}
                      placeholder="Leave feedback or revision comment on this section…"
                    />
                    <button type="submit" className={styles.savePrimaryBtn} disabled={busy || !commentText.trim()}>
                      <Send size={13} /> Post Comment
                    </button>
                  </form>
                )}
              </>
            )}

            {drawer === "score" && active && (
              <div style={{ display: "grid", gap: 10 }}>
                <div className={styles.commentCard}>
                  <strong>Overall Readiness: {overallScore}%</strong>
                  <span>Support: {active.claim.supportStatus.replace("_", " ")}</span>
                  <span>Review: {active.claim.reviewStatus.replace("_", " ")}</span>
                </div>
                {role === "attorney" && onApproveClaim && (
                  <div style={{ display: "grid", gap: 6 }}>
                    <button type="button" className={styles.savePrimaryBtn} disabled={busy} onClick={() => void onApproveClaim(active.claim.id, true)}>
                      <CheckCircle2 size={14} /> Approve &amp; Lock
                    </button>
                    <button type="button" className={styles.sharePill} disabled={busy} onClick={() => void onApproveClaim(active.claim.id, false)}>
                      Request Revision
                    </button>
                  </div>
                )}
                {role === "petitioner" && (
                  <div style={{ display: "grid", gap: 6 }}>
                    {onMarkApplicantReviewed && (
                      <button
                        type="button"
                        className={styles.savePrimaryBtn}
                        disabled={active.claim.reviewStatus === "applicant_reviewed"}
                        onClick={() => onMarkApplicantReviewed(active.target, active.claim.id)}
                      >
                        <Check size={14} /> Mark Applicant Reviewed
                      </button>
                    )}
                    {onToggleLock && (
                      <button
                        type="button"
                        className={styles.sharePill}
                        onClick={() => onToggleLock(active.target, active.claim.id, !active.claim.locked)}
                      >
                        {active.claim.locked ? <><Unlock size={13} /> Unlock Section</> : <><Lock size={13} /> Lock Section</>}
                      </button>
                    )}
                  </div>
                )}
              </div>
            )}

            {drawer === "history" && active && (
              <div style={{ display: "grid", gap: 8 }}>
                {active.claim.history.length === 0 ? (
                  <p style={{ fontSize: 12.5, color: "#6b7280", margin: 0 }}>No previous revisions yet.</p>
                ) : (
                  active.claim.history.map((h, i) => (
                    <div key={`${h.revision}-${i}`} className={styles.commentCard}>
                      <strong>Rev {h.revision} · {h.author}</strong>
                      <span style={{ fontSize: 11, color: "#6b7280" }}>{new Date(h.at).toLocaleString()}</span>
                      <p style={{ margin: 0 }}>{h.text}</p>
                    </div>
                  ))
                )}
              </div>
            )}
          </aside>
        )}

        <WritingTools key={caseState.id + (active?.key ?? "new")} text={draftText} editable={canEdit && !busy}
          documents={caseState.documents} onReplace={handleTextareaChange} covered={!!drawer} onToolOpen={() => setDrawer(null)}
          onInsert={(doc, page) => insertTextAtCursor(`[Exhibit ${doc.exhibit} · ${doc.name} · v${doc.version} · p.${page}]`)} />
        <nav className={styles.rightRail} aria-label="Editor tools">
          <button
            type="button"
            className={`${styles.railBtn} ${drawer === "comments" ? styles.railBtnActive : ""}`}
            onClick={() => setDrawer(d => d === "comments" ? null : "comments")}
            title="Comments"
          >
            <MessageSquare size={17} />
            {activeComments.length > 0 && <span className={styles.railDot} />}
          </button>
          <button
            type="button"
            className={`${styles.railBtn} ${drawer === "score" ? styles.railBtnActive : ""}`}
            onClick={() => setDrawer(d => d === "score" ? null : "score")}
            title="Readiness & Approval"
          >
            <ShieldCheck size={17} />
          </button>
          <button
            type="button"
            className={`${styles.railBtn} ${drawer === "history" ? styles.railBtnActive : ""}`}
            onClick={() => setDrawer(d => d === "history" ? null : "history")}
            title="Version History"
          >
            <History size={17} />
          </button>
        </nav>
      </div>
    </div>
    </DraftFrame>
  );
}
