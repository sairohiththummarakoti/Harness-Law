"use client";

import { useEffect, useState, type FormEvent } from "react";
import {
  Activity, AlertTriangle, BarChart3, BookOpen, Bot, BriefcaseBusiness, CalendarDays,
  CheckCircle2, CheckSquare, ClipboardList, Download, FileText, FolderOpen, LayoutDashboard,
  Loader2, LogOut, Menu, MessageSquare, Scale, Send, UserRound, X,
} from "lucide-react";
import { BrandLogo } from "@/components/brand-logo";
import { CRITERIA, GUIDANCE_URL } from "@/lib/model";
import type { AttorneyAccess } from "@/lib/attorney/access";
import type { AttorneyTaskRecord, ClientMessageRecord, LegalGuidanceSnapshot, PortalCaseItem } from "@/lib/attorney/portal";
import type { AttorneyReviewRecord } from "@/lib/attorney/cases";
import styles from "./attorney.module.css";

type NavId =
  | "dashboard"
  | "cases"
  | "review-queue"
  | "evidence"
  | "drafts"
  | "research"
  | "messages"
  | "assistant"
  | "tasks"
  | "reports"
  | "profile";

type PortalPayload = {
  cases: PortalCaseItem[];
  tasks: AttorneyTaskRecord[];
  reviews: AttorneyReviewRecord[];
  messages: ClientMessageRecord[];
  guidance: LegalGuidanceSnapshot[];
};

const NAV_ITEMS: { id: NavId; label: string; icon: typeof LayoutDashboard }[] = [
  { id: "dashboard", label: "Dashboard", icon: LayoutDashboard },
  { id: "cases", label: "My Cases", icon: BriefcaseBusiness },
  { id: "review-queue", label: "Review Queue", icon: ClipboardList },
  { id: "evidence", label: "Evidence Library", icon: FolderOpen },
  { id: "drafts", label: "Petition Drafts", icon: FileText },
  { id: "research", label: "Legal Research", icon: BookOpen },
  { id: "messages", label: "Client Messages", icon: MessageSquare },
  { id: "assistant", label: "AI Legal Assistant", icon: Bot },
  { id: "tasks", label: "Deadlines & Tasks", icon: CalendarDays },
  { id: "reports", label: "Reports", icon: BarChart3 },
  { id: "profile", label: "My Profile", icon: UserRound },
];

export default function AttorneyDashboard({ attorney, userId }: { attorney: AttorneyAccess; userId: string }) {
  const [nav, setNav] = useState<NavId>("dashboard");
  const [mobileOpen, setMobileOpen] = useState(false);
  const [data, setData] = useState<PortalPayload | null>(null);
  const [selectedCaseId, setSelectedCaseId] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const [taskTitle, setTaskTitle] = useState("");
  const [taskCategory, setTaskCategory] = useState<AttorneyTaskRecord["category"]>("review_evidence");
  const [taskDue, setTaskDue] = useState("");
  const [taskPriority, setTaskPriority] = useState<"normal" | "high">("normal");
  const [msgText, setMsgText] = useState("");
  const [claimNotes, setClaimNotes] = useState<Record<string, string>>({});
  const [aiPrompt, setAiPrompt] = useState("");
  const [aiOutput, setAiOutput] = useState("");

  useEffect(() => {
    let active = true;
    setLoading(true);
    fetch("/api/attorney/portal", { cache: "no-store", headers: { "X-Harness-Account": userId } })
      .then(async res => {
        const json = await res.json() as PortalPayload & { error?: string };
        if (!res.ok) throw new Error(json.error || "Could not load attorney portal.");
        return json;
      })
      .then(payload => {
        if (!active) return;
        setData(payload);
        if (payload.cases.length) setSelectedCaseId(prev => prev || payload.cases[0].caseId);
      })
      .catch(err => { if (active) setError(err instanceof Error ? err.message : "Could not load attorney portal."); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [userId]);

  async function refreshPortal() {
    const res = await fetch("/api/attorney/portal", { cache: "no-store", headers: { "X-Harness-Account": userId } });
    const json = await res.json() as PortalPayload & { error?: string };
    if (!res.ok) throw new Error(json.error || "Could not refresh.");
    setData(json);
  }

  async function portalAction(payload: Record<string, unknown>, successMsg: string) {
    if (busy) return;
    setBusy(true); setError(""); setNotice("");
    try {
      const res = await fetch("/api/attorney/portal", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Harness-Account": userId },
        body: JSON.stringify(payload),
      });
      const json = await res.json() as PortalPayload & { error?: string };
      if (!res.ok) throw new Error(json.error || "Action failed.");
      setData(json);
      setNotice(successMsg);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Action failed.");
    } finally { setBusy(false); }
  }

  async function reviewClaim(caseId: string, claimId: string, approve: boolean) {
    if (busy) return;
    setBusy(true); setError(""); setNotice("");
    try {
      const res = await fetch(`/api/attorney/cases/${encodeURIComponent(caseId)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Harness-Account": userId },
        body: JSON.stringify({
          targetType: "claim",
          targetId: claimId,
          status: approve ? "approved" : "needs_revision",
          note: claimNotes[claimId] || (approve ? "Attorney reviewed and locked." : "Flagged for applicant revision."),
          claimReviewStatus: approve ? "attorney_reviewed" : "unreviewed",
          claimLocked: approve,
        }),
      });
      const json = await res.json() as { error?: string };
      if (!res.ok) throw new Error(json.error || "Could not save claim review.");
      await refreshPortal();
      setNotice(approve ? "Claim marked Attorney Reviewed & Locked." : "Claim flagged for revision.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save claim review.");
    } finally { setBusy(false); }
  }

  function runAssistantAnalysis(promptText: string) {
    if (!selectedCase) return;
    const missingEvidence = selectedCase.criteriaCount > 0 && selectedCase.evidenceCount < 3;
    const lines = [
      `Case: ${selectedCase.applicantName} (${selectedCase.visaType} · ${selectedCase.field || "Field unset"})`,
      `Prompt: ${promptText}`,
      "",
      `1. Criteria & Evidence Posture:`,
      `   - Selected criteria (${selectedCase.criteriaCount}): ${selectedCase.state.criteria.join(", ") || "None"}`,
      `   - Uploaded evidence files: ${selectedCase.evidenceCount}`,
      `   - Pending claims for attorney sign-off: ${selectedCase.pendingClaimsCount}`,
      `   - Unresolved factual discrepancies: ${selectedCase.unresolvedFactsCount}`,
      "",
      `2. Recommended Attorney Next Steps:`,
      missingEvidence
        ? `   - Request additional independent corroborating exhibits (at least 3 strong criteria with primary + secondary evidence).`
        : `   - Verify each claim's citation against the uploaded exhibits in Evidence Library.`,
      selectedCase.unresolvedFactsCount > 0
        ? `   - Resolve ${selectedCase.unresolvedFactsCount} open factual discrepancy item(s) before locking claims.`
        : `   - No open factual conflicts recorded.`,
      "",
      `Note: Grounded workspace summary. External LLM generation is not connected in this release.`,
    ];
    setAiOutput(lines.join("\n"));
  }

  const cases = data?.cases ?? [];
  const tasks = data?.tasks ?? [];
  const reviews = data?.reviews ?? [];
  const messages = data?.messages ?? [];
  const guidance = data?.guidance ?? [];
  const selectedCase = cases.find(c => c.caseId === selectedCaseId) ?? cases[0] ?? null;

  const activeCount = cases.filter(c => c.stage === "active").length;
  const pendingCount = cases.filter(c => c.stage === "pending").length;
  const underReviewCount = cases.filter(c => c.stage === "under_review").length;
  const completedCount = cases.filter(c => c.stage === "completed").length;

  const pendingTasks = tasks.filter(t => t.status === "pending");
  const calendarItems = pendingTasks.filter(t => !!t.dueAt || t.category === "deadline" || t.category === "meeting");

  const reviewQueueClaims = cases.flatMap(c => [
    ...Object.entries(c.state.runs || {}).flatMap(([criterionId, run]) =>
      (run.result?.claims || [])
        .filter(cl => cl.reviewStatus !== "attorney_reviewed")
        .map(claim => ({ caseItem: c, criterionId, claim })),
    ),
    ...(c.state.composition?.claims || [])
      .filter(cl => cl.reviewStatus !== "attorney_reviewed")
      .map(claim => ({ caseItem: c, criterionId: "Draft", claim })),
  ]);

  const urgentItems = cases.flatMap(c => {
    const items: { caseId: string; applicant: string; detail: string }[] = [];
    if (c.evidenceCount === 0) items.push({ caseId: c.caseId, applicant: c.applicantName, detail: "Missing evidence documents (0 uploaded)" });
    if (c.unresolvedFactsCount > 0) items.push({ caseId: c.caseId, applicant: c.applicantName, detail: `${c.unresolvedFactsCount} unresolved fact(s)` });
    return items;
  });

  const allEvidence = cases.flatMap(c =>
    c.state.documents.filter(d => !d.sample).map(doc => ({ caseItem: c, doc })),
  );

  const selectedCaseMessages = selectedCase ? messages.filter(m => m.caseId === selectedCase.caseId) : [];

  function selectNav(id: NavId) {
    setNav(id);
    setMobileOpen(false);
    setError("");
    setNotice("");
  }

  function addTaskSubmit(e: FormEvent) {
    e.preventDefault();
    void portalAction({
      action: "create_task",
      title: taskTitle,
      category: taskCategory,
      dueAt: taskDue,
      priority: taskPriority,
      caseId: selectedCase?.caseId || null,
    }, "Task added.");
    setTaskTitle("");
    setTaskDue("");
  }

  function sendMessageSubmit(e: FormEvent) {
    e.preventDefault();
    if (!selectedCase) return;
    void portalAction({ action: "send_message", caseId: selectedCase.caseId, body: msgText }, "Message sent to applicant.");
    setMsgText("");
  }

  const activeTitle = NAV_ITEMS.find(i => i.id === nav)?.label || "Dashboard";

  return (
    <div className={styles.shell}>
      <aside className={`${styles.sidebar} ${mobileOpen ? styles.sidebarOpen : ""}`} aria-label="Attorney navigation">
        <div className={styles.sidebarTop}>
          <div className={styles.brandWrap}>
            <a href="/attorney" aria-label="Harness Law Attorney Portal"><BrandLogo inverse /></a>
            {mobileOpen && (
              <button type="button" className={styles.btnSecondary} onClick={() => setMobileOpen(false)} aria-label="Close menu"><X size={14} /></button>
            )}
          </div>
          <div style={{ padding: "0 6px" }}>
            <span className={styles.portalTag}>Attorney Portal</span>
          </div>
          <nav className={styles.nav}>
            {NAV_ITEMS.map(item => {
              const Icon = item.icon;
              const badge = item.id === "cases" ? cases.length
                : item.id === "review-queue" ? reviewQueueClaims.length
                : item.id === "tasks" ? pendingTasks.length
                : item.id === "messages" ? messages.length
                : null;
              return (
                <button
                  key={item.id}
                  type="button"
                  className={`${styles.navItem} ${nav === item.id ? styles.navItemActive : ""}`}
                  onClick={() => selectNav(item.id)}
                >
                  <span className={styles.navItemLeft}><Icon size={16} aria-hidden="true" /><span>{item.label}</span></span>
                  {badge !== null && badge > 0 && <span className={styles.navCount}>{badge}</span>}
                </button>
              );
            })}
          </nav>
        </div>

        <div className={styles.sidebarFoot}>
          <div style={{ padding: "4px 6px", fontSize: 12 }}>
            <strong style={{ display: "block", color: "#fff" }}>{attorney.name}</strong>
            <span style={{ color: "#94a3b8" }}>{attorney.email}</span>
          </div>
          <a className={styles.navItem} href="/workspace">
            <span className={styles.navItemLeft}><LayoutDashboard size={16} aria-hidden="true" /><span>My workspace</span></span>
          </a>
          <form action="/api/auth/logout" method="post" target="_top">
            <button type="submit" className={styles.navItem}>
              <span className={styles.navItemLeft}><LogOut size={16} aria-hidden="true" /><span>Sign out</span></span>
            </button>
          </form>
        </div>
      </aside>

      <div className={styles.mainCol}>
        <header className={styles.topbar}>
          <div className={styles.topbarTitle}>
            <button type="button" className={`${styles.btnSecondary} ${styles.mobileBtn}`} onClick={() => setMobileOpen(true)} aria-label="Open menu">
              <Menu size={16} />
            </button>
            <h1>{activeTitle}</h1>
          </div>
          <div className={styles.topbarRight}>
            {cases.length > 0 && (
              <select
                aria-label="Active case"
                className={styles.caseSelect}
                value={selectedCase?.caseId || ""}
                onChange={e => setSelectedCaseId(e.target.value)}
              >
                {cases.map(c => (
                  <option key={c.caseId} value={c.caseId}>{c.applicantName} · {c.visaType}</option>
                ))}
              </select>
            )}
            <a className={styles.btnSecondary} href="/workspace"><LayoutDashboard size={14} /> My workspace</a>
          </div>
        </header>

        <main className={styles.content}>
          {error && <div className={styles.errorBox} role="alert">{error}</div>}
          {notice && <div className={styles.noticeBox} role="status">{notice}</div>}
          {loading && <div className={styles.card}><div className={styles.cardBody}><Loader2 size={18} /> Loading attorney workspace…</div></div>}

          {!loading && nav === "dashboard" && (
            <>
              <section className={styles.kpiGrid} aria-label="Case overview">
                <div className={styles.kpiCard}><span className={styles.kpiLabel}>Active cases</span><span className={styles.kpiValue}>{activeCount}</span><span className={styles.kpiSub}>In preparation</span></div>
                <div className={styles.kpiCard}><span className={styles.kpiLabel}>Pending intake / docs</span><span className={styles.kpiValue}>{pendingCount}</span><span className={styles.kpiSub}>Awaiting applicant materials</span></div>
                <div className={styles.kpiCard}><span className={styles.kpiLabel}>Under attorney review</span><span className={styles.kpiValue}>{underReviewCount}</span><span className={styles.kpiSub}>{reviewQueueClaims.length} claims awaiting sign-off</span></div>
                <div className={styles.kpiCard}><span className={styles.kpiLabel}>Completed</span><span className={styles.kpiValue}>{completedCount}</span><span className={styles.kpiSub}>All claims attorney reviewed</span></div>
              </section>

              <div className={styles.dashGrid}>
                <section className={`${styles.card} ${styles.span6}`}>
                  <div className={styles.cardHead}>
                    <h2><ClipboardList size={16} /> Review queue</h2>
                    <button type="button" className={styles.btnSecondary} onClick={() => selectNav("review-queue")}>View all</button>
                  </div>
                  <div className={styles.cardBody}>
                    {cases.filter(c => c.pendingClaimsCount > 0 || c.stage === "under_review").slice(0, 5).map(c => (
                      <div key={c.caseId} className={styles.listRow}>
                        <div>
                          <strong>{c.applicantName} · {c.visaType}</strong>
                          <small>{c.field || "Field unset"} · {c.pendingClaimsCount} claim(s) awaiting review</small>
                        </div>
                        <button type="button" className={styles.btnPrimary} onClick={() => { setSelectedCaseId(c.caseId); selectNav("cases"); }}>Open</button>
                      </div>
                    ))}
                    {!cases.some(c => c.pendingClaimsCount > 0) && <small style={{ color: "#64748b" }}>No claims awaiting attorney review right now.</small>}
                  </div>
                </section>

                <section className={`${styles.card} ${styles.span6}`}>
                  <div className={styles.cardHead}>
                    <h2><AlertTriangle size={16} /> Urgent actions</h2>
                    <span className={styles.pillRed}>{urgentItems.length + pendingTasks.filter(t => t.priority === "high").length}</span>
                  </div>
                  <div className={styles.cardBody}>
                    {urgentItems.slice(0, 4).map((item, idx) => (
                      <div key={`${item.caseId}-${idx}`} className={styles.listRow}>
                        <div><strong>{item.applicant}</strong><small>{item.detail}</small></div>
                        <button type="button" className={styles.btnSecondary} onClick={() => { setSelectedCaseId(item.caseId); selectNav("cases"); }}>Inspect</button>
                      </div>
                    ))}
                    {pendingTasks.filter(t => t.priority === "high").slice(0, 3).map(t => (
                      <div key={t.id} className={styles.listRow}>
                        <div><strong>{t.title}</strong><small>High priority · {t.dueAt ? `Due ${t.dueAt}` : "No due date"}</small></div>
                        <span className={styles.pillRed}>Urgent</span>
                      </div>
                    ))}
                    {!urgentItems.length && !pendingTasks.some(t => t.priority === "high") && <small style={{ color: "#64748b" }}>No urgent blockers or approaching deadlines.</small>}
                  </div>
                </section>

                <section className={`${styles.card} ${styles.span6}`}>
                  <div className={styles.cardHead}>
                    <h2><CheckSquare size={16} /> My tasks</h2>
                    <button type="button" className={styles.btnSecondary} onClick={() => selectNav("tasks")}>Manage</button>
                  </div>
                  <div className={styles.cardBody}>
                    {pendingTasks.slice(0, 5).map(t => (
                      <div key={t.id} className={styles.listRow}>
                        <div><strong>{t.title}</strong><small>{t.category.replace("_", " ")} {t.dueAt ? `· Due ${t.dueAt}` : ""}</small></div>
                        <button type="button" className={styles.btnSecondary} disabled={busy} onClick={() => void portalAction({ action: "toggle_task", taskId: t.id, status: "completed" }, "Task completed.")}>Done</button>
                      </div>
                    ))}
                    {!pendingTasks.length && <small style={{ color: "#64748b" }}>All tasks completed. Add tasks in Deadlines &amp; Tasks.</small>}
                  </div>
                </section>

                <section className={`${styles.card} ${styles.span6}`}>
                  <div className={styles.cardHead}>
                    <h2><Activity size={16} /> Recent activity</h2>
                  </div>
                  <div className={styles.cardBody}>
                    {reviews.slice(0, 4).map(r => (
                      <div key={r.id} className={styles.listRow}>
                        <div><strong>{r.targetType.toUpperCase()} · {r.status}</strong><small>{r.note}</small></div>
                        <small>{new Date(r.createdAt * 1000).toLocaleDateString()}</small>
                      </div>
                    ))}
                    {allEvidence.slice(0, 3).map(({ caseItem, doc }) => (
                      <div key={doc.id} className={styles.listRow}>
                        <div><strong>Upload: {doc.name}</strong><small>{caseItem.applicantName} · {doc.kind}</small></div>
                        <small>{new Date(doc.uploadedAt).toLocaleDateString()}</small>
                      </div>
                    ))}
                    {!reviews.length && !allEvidence.length && <small style={{ color: "#64748b" }}>Recent uploads and review comments will appear here.</small>}
                  </div>
                </section>

                <section className={`${styles.card} ${styles.span6}`}>
                  <div className={styles.cardHead}>
                    <h2><CalendarDays size={16} /> Calendar</h2>
                  </div>
                  <div className={styles.cardBody}>
                    {calendarItems.slice(0, 5).map(item => (
                      <div key={item.id} className={styles.listRow}>
                        <div><strong>{item.title}</strong><small>{item.category.replace("_", " ")}</small></div>
                        <span className={styles.pillGold}>{item.dueAt || "Scheduled"}</span>
                      </div>
                    ))}
                    {!calendarItems.length && <small style={{ color: "#64748b" }}>No meetings or deadlines scheduled yet.</small>}
                  </div>
                </section>

                <section className={`${styles.card} ${styles.span6}`}>
                  <div className={styles.cardHead}>
                    <h2><Scale size={16} /> Workload</h2>
                  </div>
                  <div className={styles.cardBody}>
                    <div className={styles.listRow}><strong>Assigned active cases</strong><span className={styles.pill}>{cases.length}</span></div>
                    <div className={styles.listRow}><strong>Pending tasks &amp; deadlines</strong><span className={styles.pillAmber}>{pendingTasks.length}</span></div>
                    <div className={styles.listRow}><strong>Claims awaiting attorney review</strong><span className={styles.pillGold}>{reviewQueueClaims.length}</span></div>
                  </div>
                </section>
              </div>
            </>
          )}

          {!loading && nav === "cases" && (
            <div className={styles.split}>
              <div className={styles.card}>
                <div className={styles.cardHead}><h2>Assigned Cases ({cases.length})</h2></div>
                <div className={styles.cardBody}>
                  {cases.map(c => (
                    <button key={c.caseId} type="button" onClick={() => setSelectedCaseId(c.caseId)} className={styles.listRow} style={{ textAlign: "left", cursor: "pointer", borderColor: selectedCase?.caseId === c.caseId ? "#c9a24d" : undefined, background: selectedCase?.caseId === c.caseId ? "#eef2f8" : undefined }}>
                      <div>
                        <strong>{c.applicantName}</strong>
                        <small>{c.visaType} · {c.field || "Field unset"}</small>
                        <small>{c.criteriaCount} criteria · {c.evidenceCount} files</small>
                      </div>
                      <span className={styles.pill}>{c.stage.replace("_", " ")}</span>
                    </button>
                  ))}
                  {!cases.length && <small style={{ color: "#64748b" }}>No cases assigned yet.</small>}
                </div>
              </div>

              <div className={styles.card}>
                {selectedCase ? (
                  <>
                    <div className={styles.cardHead}>
                      <h2>{selectedCase.applicantName} · {selectedCase.caseName}</h2>
                      <span className={styles.pillGold}>{selectedCase.visaType}</span>
                    </div>
                    <div className={styles.cardBody}>
                      <div className={styles.kpiGrid} style={{ gridTemplateColumns: "repeat(3, minmax(0, 1fr))" }}>
                        <div className={styles.kpiCard}><span className={styles.kpiLabel}>Role &amp; Org</span><span style={{ fontSize: 13, fontWeight: 600 }}>{[selectedCase.state.professional.role, selectedCase.state.professional.organization].filter(Boolean).join(" · ") || "—"}</span></div>
                        <div className={styles.kpiCard}><span className={styles.kpiLabel}>Criteria</span><span style={{ fontSize: 13, fontWeight: 600 }}>{selectedCase.state.criteria.join(", ") || "None"}</span></div>
                        <div className={styles.kpiCard}><span className={styles.kpiLabel}>Evidence Files</span><span style={{ fontSize: 13, fontWeight: 600 }}>{selectedCase.evidenceCount}</span></div>
                      </div>
                      <div className={styles.listRow}><div><strong>Intended U.S. Endeavor</strong><small>{selectedCase.state.professional.intendedWork || "Not provided yet."}</small></div></div>
                      <div className={styles.listRow}><div><strong>Achievements Summary</strong><small>{selectedCase.state.professional.achievements || "Not provided yet."}</small></div></div>
                      <div className={styles.row}>
                        <button type="button" className={styles.btnPrimary} onClick={() => selectNav("drafts")}>Review Petition Drafts</button>
                        <button type="button" className={styles.btnSecondary} onClick={() => selectNav("evidence")}>Inspect Evidence</button>
                        <button type="button" className={styles.btnSecondary} onClick={() => selectNav("messages")}>Message Applicant</button>
                      </div>
                    </div>
                  </>
                ) : <div className={styles.cardBody}><small>Select a case to view details.</small></div>}
              </div>
            </div>
          )}

          {!loading && nav === "review-queue" && (
            <div className={styles.card}>
              <div className={styles.cardHead}><h2>Claims Awaiting Attorney Review ({reviewQueueClaims.length})</h2></div>
              <div className={styles.cardBody}>
                {reviewQueueClaims.map(({ caseItem, criterionId, claim }) => (
                  <article key={claim.id} className={styles.claimCard}>
                    <div className={styles.row} style={{ justifyContent: "space-between" }}>
                      <strong>{caseItem.applicantName} · {criterionId} (Rev {claim.revision})</strong>
                      <span className={styles.pillAmber}>{claim.reviewStatus}</span>
                    </div>
                    <p className={styles.claimText}>{claim.text}</p>
                    <input className={styles.input} placeholder="Add attorney review note…" value={claimNotes[claim.id] ?? ""} onChange={e => setClaimNotes(prev => ({ ...prev, [claim.id]: e.target.value }))} />
                    <div className={styles.row}>
                      <button type="button" className={styles.btnPrimary} disabled={busy} onClick={() => void reviewClaim(caseItem.caseId, claim.id, true)}><CheckCircle2 size={14} /> Mark Attorney Reviewed &amp; Lock</button>
                      <button type="button" className={styles.btnSecondary} disabled={busy} onClick={() => void reviewClaim(caseItem.caseId, claim.id, false)}>Flag Needs Revision</button>
                    </div>
                  </article>
                ))}
                {!reviewQueueClaims.length && <small style={{ color: "#64748b" }}>All claims across assigned cases have been reviewed.</small>}
              </div>
            </div>
          )}

          {!loading && nav === "evidence" && (
            <div className={styles.card}>
              <div className={styles.cardHead}><h2>Evidence Library ({allEvidence.length} files across assigned cases)</h2></div>
              <div className={styles.tableWrap}>
                <table className={styles.table}>
                  <thead><tr><th>File</th><th>Applicant</th><th>Criteria</th><th>Status</th><th>Size</th><th>Action</th></tr></thead>
                  <tbody>
                    {allEvidence.map(({ caseItem, doc }) => (
                      <tr key={`${caseItem.caseId}-${doc.id}`}>
                        <td><strong>{doc.name}</strong><div style={{ fontSize: 11, color: "#64748b" }}>{doc.kind}</div></td>
                        <td>{caseItem.applicantName}</td>
                        <td>{doc.associations.length ? doc.associations.map(a => `${a.criterion} (${a.status})`).join(", ") : "Unmapped"}</td>
                        <td><span className={styles.pill}>{doc.status}</span></td>
                        <td>{Math.max(1, Math.round(doc.bytes / 1024))} KB</td>
                        <td><a className={styles.btnSecondary} href={`/api/attorney/evidence?caseId=${encodeURIComponent(caseItem.caseId)}&objectId=${encodeURIComponent(doc.objectId || doc.id)}`}><Download size={13} /> Download</a></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {!allEvidence.length && <div className={styles.cardBody}><small style={{ color: "#64748b" }}>No uploaded files in assigned cases yet.</small></div>}
              </div>
            </div>
          )}

          {!loading && nav === "drafts" && (
            <div className={styles.card}>
              <div className={styles.cardHead}><h2>Petition Drafts {selectedCase ? `· ${selectedCase.applicantName}` : ""}</h2></div>
              <div className={styles.cardBody}>
                {selectedCase ? (
                  <>
                    {[
                      ...Object.entries(selectedCase.state.runs || {}).flatMap(([cid, run]) =>
                        (run.result?.claims || []).map(claim => ({ cid, claim })),
                      ),
                      ...(selectedCase.state.composition?.claims || []).map(claim => ({ cid: "Final Composition", claim })),
                    ].map(({ cid, claim }) => (
                      <div key={claim.id} className={styles.claimCard}>
                        <div className={styles.row} style={{ justifyContent: "space-between" }}>
                          <strong>{cid} · Revision {claim.revision}</strong>
                          <div className={styles.row}>
                            <span className={`${styles.pill} ${claim.reviewStatus === "attorney_reviewed" ? styles.pillGreen : styles.pillAmber}`}>{claim.reviewStatus}</span>
                            {claim.locked && <span className={styles.pillGold}>Locked</span>}
                          </div>
                        </div>
                        <p className={styles.claimText}>{claim.text}</p>
                        <div className={styles.row}>
                          <button type="button" className={styles.btnPrimary} disabled={busy} onClick={() => void reviewClaim(selectedCase.caseId, claim.id, true)}><CheckCircle2 size={14} /> Approve &amp; Lock</button>
                          <button type="button" className={styles.btnSecondary} disabled={busy} onClick={() => void reviewClaim(selectedCase.caseId, claim.id, false)}>Request Revision</button>
                        </div>
                      </div>
                    ))}
                    {Object.values(selectedCase.state.runs || {}).every(r => !r.result?.claims?.length) && !selectedCase.state.composition?.claims?.length && (
                      <small style={{ color: "#64748b" }}>No drafted criterion sections or claims in this case yet.</small>
                    )}
                  </>
                ) : <small>Select an assigned case to review drafts.</small>}
              </div>
            </div>
          )}

          {!loading && nav === "research" && (
            <div className={styles.dashGrid}>
              <section className={`${styles.card} ${styles.span6}`}>
                <div className={styles.cardHead}><h2>USCIS Regulatory Criteria (8 CFR § 204.5(h)(3))</h2></div>
                <div className={styles.cardBody}>
                  {CRITERIA.map(c => (
                    <div key={c.id} className={styles.listRow}>
                      <div><strong>{c.id} · {c.title}</strong><small>{c.description}</small></div>
                    </div>
                  ))}
                </div>
              </section>
              <section className={`${styles.card} ${styles.span6}`}>
                <div className={styles.cardHead}>
                  <h2>USCIS Policy Guidance</h2>
                  <a className={styles.btnSecondary} href={GUIDANCE_URL} target="_blank" rel="noreferrer">USCIS Manual</a>
                </div>
                <div className={styles.cardBody}>
                  {guidance.map(g => (
                    <div key={g.sourceId} className={styles.listRow}>
                      <div><strong>{g.title}</strong><small>{g.summary}</small><small>Updated: {g.updatedDate || "Monitored"} · Checked: {new Date(g.checkedAt).toLocaleDateString()}</small></div>
                      <a className={styles.btnSecondary} href={g.sourceUrl} target="_blank" rel="noreferrer">Open</a>
                    </div>
                  ))}
                  {!guidance.length && <small style={{ color: "#64748b" }}>No cached USCIS guidance snapshots yet. Use the USCIS Manual link above.</small>}
                </div>
              </section>
            </div>
          )}

          {!loading && nav === "messages" && (
            <div className={styles.card}>
              <div className={styles.cardHead}><h2>Client Messages {selectedCase ? `· ${selectedCase.applicantName}` : ""}</h2></div>
              <div className={styles.cardBody}>
                {selectedCase ? (
                  <>
                    <div className={styles.msgThread}>
                      {selectedCaseMessages.map(m => (
                        <div key={m.id} className={`${styles.msgBubble} ${m.senderRole === "attorney" ? styles.msgAttorney : ""}`}>
                          <div className={styles.row} style={{ justifyContent: "space-between", marginBottom: 4 }}>
                            <strong>{m.senderName} ({m.senderRole})</strong>
                            <small style={{ color: "#64748b" }}>{new Date(m.createdAt * 1000).toLocaleString()}</small>
                          </div>
                          <div>{m.body}</div>
                        </div>
                      ))}
                      {!selectedCaseMessages.length && <small style={{ color: "#64748b" }}>No messages on this case yet. Start a thread below.</small>}
                    </div>
                    <form onSubmit={sendMessageSubmit} style={{ display: "grid", gap: 8 }}>
                      <textarea className={styles.textarea} rows={3} required value={msgText} onChange={e => setMsgText(e.target.value)} placeholder="Send a secure update or document request to the applicant…" />
                      <div><button type="submit" className={styles.btnPrimary} disabled={busy}><Send size={14} /> Send message</button></div>
                    </form>
                  </>
                ) : <small>Select an assigned case to message the applicant.</small>}
              </div>
            </div>
          )}

          {!loading && nav === "assistant" && (
            <div className={styles.card}>
              <div className={styles.cardHead}><h2><Bot size={16} /> AI Legal Assistant {selectedCase ? `· ${selectedCase.applicantName}` : ""}</h2></div>
              <div className={styles.cardBody}>
                <div className={styles.row}>
                  <button type="button" className={styles.btnSecondary} onClick={() => runAssistantAnalysis("Evaluate EB-1A criteria coverage & evidence gaps")}>Analyze Evidence Gaps</button>
                  <button type="button" className={styles.btnSecondary} onClick={() => runAssistantAnalysis("Check RFE risk and unresolved factual conflicts")}>RFE Risk Check</button>
                  <button type="button" className={styles.btnSecondary} onClick={() => runAssistantAnalysis("Summarize attorney review readiness")}>Review Readiness Summary</button>
                </div>
                <div className={styles.row}>
                  <input className={styles.input} value={aiPrompt} onChange={e => setAiPrompt(e.target.value)} placeholder="Ask for a structured case-posture check on the selected case…" style={{ flex: 1 }} />
                  <button type="button" className={styles.btnPrimary} disabled={!selectedCase || !aiPrompt.trim()} onClick={() => runAssistantAnalysis(aiPrompt)}>Run Check</button>
                </div>
                {aiOutput && (
                  <pre style={{ background: "#0f1a2e", color: "#e8edf5", padding: 14, borderRadius: 6, whiteSpace: "pre-wrap", fontSize: 13, lineHeight: 1.55, margin: 0 }}>{aiOutput}</pre>
                )}
              </div>
            </div>
          )}

          {!loading && nav === "tasks" && (
            <div className={styles.dashGrid}>
              <section className={`${styles.card} ${styles.span4}`}>
                <div className={styles.cardHead}><h2>Add Task or Deadline</h2></div>
                <div className={styles.cardBody}>
                  <form onSubmit={addTaskSubmit} style={{ display: "grid", gap: 10 }}>
                    <input className={styles.input} required value={taskTitle} onChange={e => setTaskTitle(e.target.value)} placeholder="e.g. Review C05 recommendation letters" />
                    <select className={styles.select} value={taskCategory} onChange={e => setTaskCategory(e.target.value as AttorneyTaskRecord["category"])}>
                      <option value="review_evidence">Review evidence</option>
                      <option value="approve_mapping">Approve mappings</option>
                      <option value="edit_draft">Edit draft</option>
                      <option value="deadline">Deadline</option>
                      <option value="meeting">Client meeting</option>
                    </select>
                    <input type="date" className={styles.input} value={taskDue} onChange={e => setTaskDue(e.target.value)} />
                    <select className={styles.select} value={taskPriority} onChange={e => setTaskPriority(e.target.value as "normal" | "high")}>
                      <option value="normal">Normal priority</option>
                      <option value="high">High priority / Urgent</option>
                    </select>
                    <button type="submit" className={styles.btnPrimary} disabled={busy}>Add task</button>
                  </form>
                </div>
              </section>
              <section className={`${styles.card} ${styles.span8}`}>
                <div className={styles.cardHead}><h2>All Deadlines &amp; Tasks ({tasks.length})</h2></div>
                <div className={styles.cardBody}>
                  {tasks.map(t => (
                    <div key={t.id} className={styles.listRow}>
                      <div>
                        <strong style={{ textDecoration: t.status === "completed" ? "line-through" : undefined }}>{t.title}</strong>
                        <small>{t.category.replace("_", " ")} · {t.priority} priority {t.dueAt ? `· Due ${t.dueAt}` : ""}</small>
                      </div>
                      <button
                        type="button"
                        className={t.status === "completed" ? styles.btnSecondary : styles.btnPrimary}
                        disabled={busy}
                        onClick={() => void portalAction({ action: "toggle_task", taskId: t.id, status: t.status === "completed" ? "pending" : "completed" }, "Task updated.")}
                      >
                        {t.status === "completed" ? "Reopen" : "Complete"}
                      </button>
                    </div>
                  ))}
                  {!tasks.length && <small style={{ color: "#64748b" }}>No tasks yet.</small>}
                </div>
              </section>
            </div>
          )}

          {!loading && nav === "reports" && (
            <div className={styles.card}>
              <div className={styles.cardHead}><h2>Attorney Caseload &amp; Review Report</h2></div>
              <div className={styles.tableWrap}>
                <table className={styles.table}>
                  <thead><tr><th>Applicant</th><th>Visa</th><th>Stage</th><th>Criteria</th><th>Evidence</th><th>Reviewed Claims</th><th>Pending Claims</th></tr></thead>
                  <tbody>
                    {cases.map(c => (
                      <tr key={c.caseId}>
                        <td><strong>{c.applicantName}</strong></td>
                        <td>{c.visaType}</td>
                        <td><span className={styles.pill}>{c.stage.replace("_", " ")}</span></td>
                        <td>{c.criteriaCount}</td>
                        <td>{c.evidenceCount}</td>
                        <td>{c.reviewedClaimsCount}</td>
                        <td>{c.pendingClaimsCount}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {!loading && nav === "profile" && (
            <div className={styles.card}>
              <div className={styles.cardHead}><h2>Attorney Profile</h2></div>
              <div className={styles.cardBody}>
                <div className={styles.listRow}><div><strong>Full name</strong><small>{attorney.name}</small></div><span className={styles.pillGreen}>Active verified attorney</span></div>
                <div className={styles.listRow}><div><strong>Email address</strong><small>{attorney.email}</small></div></div>
                <div className={styles.listRow}><div><strong>Assigned caseload</strong><small>{cases.length} active case(s) · {pendingTasks.length} pending task(s)</small></div></div>
                <div className={styles.row}>
                  <a className={styles.btnPrimary} href="/workspace">Open Personal / Preparation Workspace</a>
                  <a className={styles.btnSecondary} href="/workspace?view=account">Account &amp; Security Settings</a>
                </div>
              </div>
            </div>
          )}
        </main>
      </div>
    </div>
  );
}
