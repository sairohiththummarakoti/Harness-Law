"use client";

import { useEffect, useState, type FormEvent } from "react";
import { BriefcaseBusiness, CheckCircle2, Download, FileText, LayoutDashboard, Loader2, LogOut, MessageSquare, Scale } from "lucide-react";
import { BrandLogo } from "@/components/brand-logo";
import { CRITERIA, type CaseState } from "@/lib/model";
import type { AttorneyAccess } from "@/lib/attorney/access";
import type { AssignedCaseSummary, AttorneyReviewRecord } from "@/lib/attorney/cases";
import styles from "./attorney.module.css";

type CaseDetail = {
  assignment: {
    assignmentId: string;
    caseId: string;
    ownerId: string;
    adminNote: string | null;
    assignedAt: number;
    applicantName: string;
    applicantEmail: string;
  };
  state: CaseState;
  reviews: AttorneyReviewRecord[];
};

type Section = "profile" | "criteria" | "evidence" | "reviews";

export default function AttorneyDashboard({ attorney, userId }: { attorney: AttorneyAccess; userId: string }) {
  const [cases, setCases] = useState<AssignedCaseSummary[]>([]);
  const [selectedId, setSelectedId] = useState<string>("");
  const [detail, setDetail] = useState<CaseDetail | null>(null);
  const [section, setSection] = useState<Section>("profile");
  const [search, setSearch] = useState("");
  const [loadingList, setLoadingList] = useState(true);
  const [loadingCase, setLoadingCase] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [noteInput, setNoteInput] = useState("");
  const [noteTargetType, setNoteTargetType] = useState<"case" | "criterion" | "document">("case");
  const [noteTargetId, setNoteTargetId] = useState("");
  const [noteStatus, setNoteStatus] = useState<"comment" | "approved" | "needs_revision">("comment");
  const [claimNotes, setClaimNotes] = useState<Record<string, string>>({});

  useEffect(() => {
    let active = true;
    setLoadingList(true); setError("");
    fetch("/api/attorney/cases", { cache: "no-store", headers: { "X-Harness-Account": userId } })
      .then(async res => {
        const data = await res.json() as { cases?: AssignedCaseSummary[]; error?: string };
        if (!res.ok) throw new Error(data.error || "Could not load assigned cases.");
        return data.cases ?? [];
      })
      .then(list => {
        if (!active) return;
        setCases(list);
        if (list.length && !selectedId) setSelectedId(list[0].caseId);
      })
      .catch(err => { if (active) setError(err instanceof Error ? err.message : "Could not load assigned cases."); })
      .finally(() => { if (active) setLoadingList(false); });
    return () => { active = false; };
  }, [userId]);

  useEffect(() => {
    if (!selectedId) { setDetail(null); return; }
    let active = true;
    setLoadingCase(true); setError(""); setNotice("");
    fetch(`/api/attorney/cases/${encodeURIComponent(selectedId)}`, { cache: "no-store", headers: { "X-Harness-Account": userId } })
      .then(async res => {
        const data = await res.json() as CaseDetail & { error?: string };
        if (!res.ok) throw new Error(data.error || "Could not load case.");
        return data;
      })
      .then(data => { if (active) setDetail(data); })
      .catch(err => { if (active) { setDetail(null); setError(err instanceof Error ? err.message : "Could not load case."); } })
      .finally(() => { if (active) setLoadingCase(false); });
    return () => { active = false; };
  }, [selectedId, userId]);

  async function submitReview(payload: {
    targetType: "case" | "criterion" | "claim" | "document";
    targetId: string;
    status: "approved" | "needs_revision" | "comment";
    note: string;
    claimReviewStatus?: string;
    claimLocked?: boolean;
  }) {
    if (!detail || saving) return;
    setSaving(true); setError(""); setNotice("");
    try {
      const res = await fetch(`/api/attorney/cases/${encodeURIComponent(detail.assignment.caseId)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Harness-Account": userId },
        body: JSON.stringify(payload),
      });
      const data = await res.json() as CaseDetail & { error?: string };
      if (!res.ok) throw new Error(data.error || "Could not save review.");
      setDetail(data);
      setNotice("Attorney review recorded.");
      setNoteInput("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save review.");
    } finally { setSaving(false); }
  }

  function submitGeneralNote(event: FormEvent) {
    event.preventDefault();
    if (!detail) return;
    const targetId = noteTargetType === "case" ? detail.assignment.caseId : noteTargetId.trim() || detail.assignment.caseId;
    void submitReview({ targetType: noteTargetType, targetId, status: noteStatus, note: noteInput });
  }

  const filteredCases = search.trim()
    ? cases.filter(c => `${c.applicantName} ${c.applicantEmail} ${c.field} ${c.caseName}`.toLowerCase().includes(search.trim().toLowerCase()))
    : cases;

  const claimsList = detail
    ? [
        ...Object.entries(detail.state.runs || {}).flatMap(([criterionId, run]) =>
          (run.result?.claims || []).map(claim => ({ criterionId, claim })),
        ),
        ...(detail.state.composition?.claims || []).map(claim => ({ criterionId: "Composition", claim })),
      ]
    : [];

  return (
    <div className={styles.portal}>
      <header className={styles.header}>
        <div className={styles.headerTop}>
          <div className={styles.brandRow}>
            <a href="/attorney" aria-label="Harness Law Attorney Portal"><BrandLogo inverse /></a>
            <span className={styles.portalBadge}><Scale size={13} aria-hidden="true" /> Attorney Portal</span>
          </div>
          <div className={styles.headerActions}>
            <div className={styles.identity}>
              <strong>{attorney.name}</strong>
              <small>{attorney.email}</small>
            </div>
            <a className={styles.headerLink} href="/workspace"><LayoutDashboard size={15} aria-hidden="true" />My workspace</a>
            <form action="/api/auth/logout" method="post" target="_top">
              <button type="submit" className={styles.headerLink}><LogOut size={15} aria-hidden="true" />Sign out</button>
            </form>
          </div>
        </div>
      </header>

      <main className={styles.main}>
        {error && <div className={styles.errorBox} role="alert" style={{ marginBottom: 16 }}>{error}</div>}
        {notice && <div className={`${styles.panel} ${styles.pillGreen}`} style={{ marginBottom: 16, padding: "10px 14px" }} role="status">{notice}</div>}

        <div className={styles.desk}>
          <aside className={styles.rail} aria-label="Assigned cases">
            <div className={styles.railHead}>
              <h2>Assigned cases</h2>
              <span className={styles.pillGold}>{cases.length}</span>
            </div>
            <div className={styles.railSearch}>
              <input type="search" value={search} onChange={e => setSearch(e.target.value)} placeholder="Filter assigned cases…" aria-label="Filter assigned cases" />
            </div>
            <div className={styles.caseList}>
              {loadingList ? (
                <div style={{ padding: 20, display: "flex", gap: 8, alignItems: "center" }}><Loader2 size={16} /> Loading cases…</div>
              ) : filteredCases.length ? filteredCases.map(item => (
                <button
                  key={item.caseId}
                  type="button"
                  className={`${styles.caseItem} ${selectedId === item.caseId ? styles.caseItemActive : ""}`}
                  onClick={() => setSelectedId(item.caseId)}
                >
                  <strong>{item.applicantName}</strong>
                  <small>{item.applicantEmail}</small>
                  <small>{item.field || "Field not specified"}</small>
                  <div className={styles.caseMeta}>
                    <span className={styles.pill}>{item.visaType}</span>
                    <span className={styles.pill}>{item.criteriaCount} criteria</span>
                    <span className={styles.pill}>{item.evidenceCount} files</span>
                  </div>
                </button>
              )) : (
                <div style={{ padding: 20, fontSize: 13, color: "#64748b" }}>No cases assigned to you yet.</div>
              )}
            </div>
          </aside>

          <section className={styles.workspace} aria-live="polite">
            {loadingCase && <div className={styles.panel}><Loader2 size={18} /> Loading case file…</div>}
            {!loadingCase && !detail && !loadingList && (
              <div className={styles.empty}>
                <BriefcaseBusiness size={28} aria-hidden="true" />
                <h2>No case selected</h2>
                <p>Select an assigned case from the left rail to review applicant details, evidence, and claims.</p>
              </div>
            )}
            {!loadingCase && detail && (
              <>
                <div className={styles.banner}>
                  <div>
                    <span className={styles.pillGold}>ASSIGNED CASE REVIEW</span>
                    <h1>{detail.assignment.applicantName}</h1>
                    <p>{detail.state.name} · {detail.assignment.applicantEmail}{detail.assignment.adminNote ? ` · Admin note: ${detail.assignment.adminNote}` : ""}</p>
                  </div>
                  <div className={styles.subtabs} role="tablist" aria-label="Case sections">
                    {(["profile", "criteria", "evidence", "reviews"] as const).map(tab => (
                      <button
                        key={tab}
                        type="button"
                        role="tab"
                        aria-selected={section === tab}
                        className={`${styles.subtab} ${section === tab ? styles.subtabActive : ""}`}
                        onClick={() => setSection(tab)}
                      >
                        {tab === "profile" ? "Profile & Endeavor" : tab === "criteria" ? `Criteria & Claims (${claimsList.length})` : tab === "evidence" ? `Evidence (${detail.state.documents.filter(d => !d.sample).length})` : `Review Log (${detail.reviews.length})`}
                      </button>
                    ))}
                  </div>
                </div>

                {section === "profile" && (
                  <div className={styles.panel}>
                    <h2>Applicant Profile &amp; Proposed Endeavor</h2>
                    <div className={styles.gridTwo}>
                      <div className={styles.kv}><span>Full legal name</span><strong>{detail.state.profile.fullName || "—"}</strong></div>
                      <div className={styles.kv}><span>Visa target</span><strong>{detail.state.intake?.answers?.visaType?.toUpperCase() || "EB-1A"}</strong></div>
                      <div className={styles.kv}><span>Field of expertise</span><strong>{detail.state.professional.field || detail.state.intake?.answers?.field || "—"}</strong></div>
                      <div className={styles.kv}><span>Current role &amp; organization</span><strong>{[detail.state.professional.role, detail.state.professional.organization].filter(Boolean).join(" · ") || "—"}</strong></div>
                      <div className={styles.kv}><span>Country &amp; address</span><strong>{[detail.state.profile.country, detail.state.profile.address].filter(Boolean).join("\n") || "—"}</strong></div>
                      <div className={styles.kv}><span>Selected criteria</span><strong>{detail.state.criteria.length ? detail.state.criteria.join(", ") : "None selected"}</strong></div>
                    </div>
                    <div className={styles.gridTwo} style={{ marginTop: 16 }}>
                      <div className={styles.kv}><span>Career timeline</span><strong>{detail.state.professional.timeline || "Not provided yet"}</strong></div>
                      <div className={styles.kv}><span>Key achievements</span><strong>{detail.state.professional.achievements || "Not provided yet"}</strong></div>
                      <div className={styles.kv}><span>Intended U.S. endeavor</span><strong>{detail.state.professional.intendedWork || "Not provided yet"}</strong></div>
                    </div>
                  </div>
                )}

                {section === "criteria" && (
                  <div className={styles.panel}>
                    <h2>Criteria &amp; Claims Verification</h2>
                    <div className={styles.actionsRow} style={{ marginBottom: 16 }}>
                      {detail.state.criteria.map(id => {
                        const info = CRITERIA.find(c => c.id === id);
                        return <span key={id} className={styles.pill}>{id} · {info?.shortTitle || id}</span>;
                      })}
                    </div>
                    {claimsList.length ? claimsList.map(({ criterionId, claim }) => (
                      <article key={claim.id} className={styles.claimCard}>
                        <div className={styles.actionsRow} style={{ justifyContent: "space-between" }}>
                          <strong>{criterionId} · Revision {claim.revision}</strong>
                          <div className={styles.actionsRow}>
                            <span className={`${styles.pill} ${claim.reviewStatus === "attorney_reviewed" ? styles.pillGreen : styles.pillAmber}`}>{claim.reviewStatus}</span>
                            <span className={styles.pill}>{claim.supportStatus}</span>
                            {claim.locked && <span className={styles.pillGold}>Locked</span>}
                          </div>
                        </div>
                        <p className={styles.claimText}>{claim.text}</p>
                        <div className={styles.reviewForm}>
                          <textarea
                            rows={2}
                            placeholder="Optional legal review note for this claim…"
                            value={claimNotes[claim.id] ?? ""}
                            onChange={e => setClaimNotes(prev => ({ ...prev, [claim.id]: e.target.value }))}
                          />
                          <div className={styles.actionsRow}>
                            <button
                              type="button"
                              className={styles.btnPrimary}
                              disabled={saving}
                              onClick={() => void submitReview({
                                targetType: "claim",
                                targetId: claim.id,
                                status: "approved",
                                note: claimNotes[claim.id] ?? "",
                                claimReviewStatus: "attorney_reviewed",
                                claimLocked: true,
                              })}
                            >
                              <CheckCircle2 size={14} aria-hidden="true" /> Mark Attorney Reviewed &amp; Lock
                            </button>
                            <button
                              type="button"
                              className={styles.btnSecondary}
                              disabled={saving}
                              onClick={() => void submitReview({
                                targetType: "claim",
                                targetId: claim.id,
                                status: "needs_revision",
                                note: claimNotes[claim.id] || "Needs revision.",
                                claimReviewStatus: "unreviewed",
                                claimLocked: false,
                              })}
                            >
                              Flag Needs Revision
                            </button>
                          </div>
                        </div>
                      </article>
                    )) : <p style={{ color: "#64748b" }}>No drafted claims in this case yet. Use Review Log to record overall case or criterion notes.</p>}
                  </div>
                )}

                {section === "evidence" && (
                  <div className={styles.panel}>
                    <h2>Applicant Evidence Library</h2>
                    {detail.state.documents.filter(d => !d.sample).length ? (
                      <div style={{ display: "grid", gap: 10 }}>
                        {detail.state.documents.filter(d => !d.sample).map(doc => (
                          <div key={doc.id} className={styles.claimCard} style={{ marginBottom: 0 }}>
                            <div className={styles.actionsRow} style={{ justifyContent: "space-between" }}>
                              <div>
                                <strong><FileText size={15} aria-hidden="true" style={{ display: "inline", marginRight: 6 }} />{doc.name}</strong>
                                <div style={{ fontSize: 12, color: "#64748b", marginTop: 4 }}>
                                  {doc.kind} · {Math.max(1, Math.round(doc.bytes / 1024))} KB · Status: {doc.status}
                                  {doc.associations.length ? ` · Criteria: ${doc.associations.map(a => `${a.criterion} (${a.status})`).join(", ")}` : ""}
                                </div>
                              </div>
                              <a
                                className={styles.btnSecondary}
                                href={`/api/attorney/evidence?caseId=${encodeURIComponent(detail.assignment.caseId)}&objectId=${encodeURIComponent(doc.objectId || doc.id)}`}
                              >
                                <Download size={14} aria-hidden="true" /> Download
                              </a>
                            </div>
                          </div>
                        ))}
                      </div>
                    ) : <p style={{ color: "#64748b" }}>No evidence files uploaded yet.</p>}
                  </div>
                )}

                {section === "reviews" && (
                  <div className={styles.panel}>
                    <h2>Attorney Review Notes</h2>
                    <form onSubmit={submitGeneralNote} className={styles.reviewForm} style={{ borderTop: 0, paddingTop: 0, marginBottom: 20 }}>
                      <div className={styles.gridTwo}>
                        <label style={{ fontSize: 13, fontWeight: 600 }}>
                          Target
                          <select value={noteTargetType} onChange={e => setNoteTargetType(e.target.value as "case" | "criterion" | "document")}>
                            <option value="case">Overall case</option>
                            <option value="criterion">Specific criterion (e.g. C05)</option>
                            <option value="document">Specific document</option>
                          </select>
                        </label>
                        <label style={{ fontSize: 13, fontWeight: 600 }}>
                          Decision
                          <select value={noteStatus} onChange={e => setNoteStatus(e.target.value as "comment" | "approved" | "needs_revision")}>
                            <option value="comment">Review comment</option>
                            <option value="approved">Approved</option>
                            <option value="needs_revision">Needs revision</option>
                          </select>
                        </label>
                      </div>
                      {noteTargetType !== "case" && (
                        <input
                          type="text"
                          value={noteTargetId}
                          onChange={e => setNoteTargetId(e.target.value)}
                          placeholder={noteTargetType === "criterion" ? "Criterion ID (e.g. C04)" : "Document name or ID"}
                          style={{ padding: "8px 10px", border: "1px solid #cbd5e1", borderRadius: 4, fontSize: 13 }}
                        />
                      )}
                      <textarea rows={3} value={noteInput} onChange={e => setNoteInput(e.target.value)} placeholder="Write legal review feedback or instructions…" required={noteStatus === "comment"} />
                      <div><button type="submit" className={styles.btnPrimary} disabled={saving}><MessageSquare size={14} aria-hidden="true" /> {saving ? "Saving…" : "Save review note"}</button></div>
                    </form>
                    <div style={{ display: "grid", gap: 10 }}>
                      {detail.reviews.map(rev => (
                        <div key={rev.id} className={styles.kv}>
                          <span>{rev.targetType.toUpperCase()} · {rev.targetId} · {rev.status} · {new Date(rev.createdAt * 1000).toLocaleString()}</span>
                          <strong>{rev.note}</strong>
                        </div>
                      ))}
                      {!detail.reviews.length && <p style={{ color: "#64748b" }}>No review notes recorded yet.</p>}
                    </div>
                  </div>
                )}
              </>
            )}
          </section>
        </div>
      </main>
    </div>
  );
}
