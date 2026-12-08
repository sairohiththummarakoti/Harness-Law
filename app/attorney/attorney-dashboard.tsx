"use client";

import { useEffect, useState, type FormEvent } from "react";
import {
  Activity, AlertTriangle, BarChart3, BookOpen, Bot, BriefcaseBusiness, CalendarDays,
  CheckCircle2, CheckSquare, ChevronRight, ClipboardList, Clock, Download, FileText, FolderOpen,
  LayoutDashboard, Loader2, LogOut, Menu, MessageSquare, Moon, Scale, Send, Sun, UserRound, X,
} from "lucide-react";
import { BrandLogo } from "@/components/brand-logo";
import { CRITERIA, GUIDANCE_URL } from "@/lib/model";
import type { AttorneyAccess } from "@/lib/attorney/access";
import type {
  AttorneyTaskRecord,
  ClientMessageRecord,
  CriterionAssessmentRecord,
  EvidenceAnnotationRecord,
  EvidenceReviewRecord,
  FinalMeritsRecord,
  LegalGuidanceSnapshot,
  PetitionDraftRecord,
  PortalCaseItem,
  TaskPriority,
  TaskStatus,
} from "@/lib/attorney/portal";
import type { AttorneyReviewRecord } from "@/lib/attorney/cases";
import EvidenceReviewSystem from "./evidence-review";
import LegalReviewModule from "./legal-review";
import PetitionEditor from "./petition-editor";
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

type CaseSubView =
  | "overview"
  | "profile"
  | "evidence-review"
  | "criteria"
  | "final-merits"
  | "applicant-draft"
  | "petition-draft"
  | "recommendations"
  | "chat"
  | "activity";

type PortalPayload = {
  cases: PortalCaseItem[];
  tasks: AttorneyTaskRecord[];
  reviews: AttorneyReviewRecord[];
  messages: ClientMessageRecord[];
  guidance: LegalGuidanceSnapshot[];
  evidenceReviews: EvidenceReviewRecord[];
  evidenceAnnotations: EvidenceAnnotationRecord[];
  criterionAssessments: CriterionAssessmentRecord[];
  finalMerits: FinalMeritsRecord[];
  petitionDrafts: PetitionDraftRecord[];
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

const CASE_NAV: { id: CaseSubView; label: string }[] = [
  { id: "overview", label: "Case Overview" },
  { id: "profile", label: "Applicant Profile" },
  { id: "evidence-review", label: "Evidence Review" },
  { id: "criteria", label: "EB-1A Criteria" },
  { id: "final-merits", label: "Final Merits Review" },
  { id: "applicant-draft", label: "Petitioner Draft" },
  { id: "petition-draft", label: "Petition Draft" },
  { id: "recommendations", label: "Recommendations" },
  { id: "chat", label: "Chat & Comments" },
  { id: "activity", label: "Activity History" },
];

const VALID_NAV_IDS = new Set<NavId>(NAV_ITEMS.map(item => item.id));
const VALID_CASE_VIEWS = new Set<CaseSubView>(CASE_NAV.map(item => item.id));

function readUrlNavigationState(): {
  nav: NavId;
  caseId: string;
  caseSubView: CaseSubView;
  doc: string | undefined;
} {
  if (typeof window === "undefined") {
    return { nav: "dashboard", caseId: "", caseSubView: "overview", doc: undefined };
  }
  const params = new URLSearchParams(window.location.search);
  const rawNav = params.get("section") as NavId | null;
  const rawView = params.get("view") as CaseSubView | null;
  const rawCaseId = params.get("caseId") || "";
  const rawDoc = params.get("doc") || undefined;
  return {
    nav: rawNav && VALID_NAV_IDS.has(rawNav) ? rawNav : "dashboard",
    caseId: rawCaseId,
    caseSubView: rawView && VALID_CASE_VIEWS.has(rawView) ? rawView : "overview",
    doc: rawDoc,
  };
}

function syncUrlNavigationState(
  nextNav: NavId,
  nextCaseId: string,
  nextView: CaseSubView,
  nextDoc: string | undefined,
  push = true,
) {
  if (typeof window === "undefined") return;
  const url = new URL(window.location.href);
  if (nextNav === "dashboard") url.searchParams.delete("section");
  else url.searchParams.set("section", nextNav);

  if (nextCaseId) url.searchParams.set("caseId", nextCaseId);
  else url.searchParams.delete("caseId");

  if (nextNav === "cases" && nextView !== "overview") url.searchParams.set("view", nextView);
  else url.searchParams.delete("view");

  if (nextNav === "cases" && nextView === "evidence-review" && nextDoc) url.searchParams.set("doc", nextDoc);
  else url.searchParams.delete("doc");

  const nextHref = `${url.pathname}${url.search}${url.hash}`;
  if (nextHref === `${window.location.pathname}${window.location.search}${window.location.hash}`) return;
  if (push) window.history.pushState(null, "", nextHref);
  else window.history.replaceState(null, "", nextHref);
}

export default function AttorneyDashboard({ attorney, userId }: { attorney: AttorneyAccess; userId: string }) {
  const [nav, setNav] = useState<NavId>("dashboard");
  const [caseSubView, setCaseSubView] = useState<CaseSubView>("overview");
  const [reviewObjectId, setReviewObjectId] = useState<string | undefined>(undefined);
  const [theme, setTheme] = useState<"light" | "dark">("light");
  const [regionalTime, setRegionalTime] = useState("");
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
  const [taskPriority, setTaskPriority] = useState<TaskPriority>("normal");
  const [taskAssignedTo, setTaskAssignedTo] = useState(attorney.name);
  const [taskRelatedObjectId, setTaskRelatedObjectId] = useState("");
  const [taskInitialComment, setTaskInitialComment] = useState("");
  const [taskCommentDrafts, setTaskCommentDrafts] = useState<Record<string, string>>({});
  const [taskFilterStatus, setTaskFilterStatus] = useState<"all" | TaskStatus>("all");
  const [msgText, setMsgText] = useState("");
  const [claimNotes, setClaimNotes] = useState<Record<string, string>>({});
  const [editingDraftClaim, setEditingDraftClaim] = useState<{ target: string; claimId: string } | null>(null);
  const [editingDraftText, setEditingDraftText] = useState("");
  const [aiPrompt, setAiPrompt] = useState("");
  const [aiOutput, setAiOutput] = useState("");

  useEffect(() => {
    const applyFromUrl = () => {
      const initial = readUrlNavigationState();
      setNav(initial.nav);
      if (initial.caseId) setSelectedCaseId(initial.caseId);
      setCaseSubView(initial.caseSubView);
      setReviewObjectId(initial.doc);
    };
    applyFromUrl();
    window.addEventListener("popstate", applyFromUrl);
    return () => window.removeEventListener("popstate", applyFromUrl);
  }, []);

  useEffect(() => {
    try {
      const saved = window.localStorage.getItem("harness_attorney_theme");
      if (saved === "light" || saved === "dark") setTheme(saved);
    } catch { /* ignore */ }
  }, []);

  useEffect(() => {
    const formatClock = () => {
      try {
        setRegionalTime(new Intl.DateTimeFormat(undefined, {
          weekday: "short",
          month: "short",
          day: "numeric",
          hour: "2-digit",
          minute: "2-digit",
          second: "2-digit",
          timeZoneName: "short",
        }).format(new Date()));
      } catch {
        setRegionalTime(new Date().toLocaleTimeString());
      }
    };
    formatClock();
    const timer = window.setInterval(formatClock, 1000);
    return () => window.clearInterval(timer);
  }, []);

  function toggleTheme() {
    const next = theme === "dark" ? "light" : "dark";
    setTheme(next);
    try { window.localStorage.setItem("harness_attorney_theme", next); } catch { /* ignore */ }
  }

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
        if (payload.cases.length) {
          setSelectedCaseId(prev => (prev && payload.cases.some(c => c.caseId === prev)) ? prev : payload.cases[0].caseId);
        }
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

  async function commentOnClaim(caseId: string, claimId: string) {
    const note = (claimNotes[claimId] || "").trim();
    if (busy || !note) return;
    setBusy(true); setError(""); setNotice("");
    try {
      const res = await fetch(`/api/attorney/cases/${encodeURIComponent(caseId)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Harness-Account": userId },
        body: JSON.stringify({ targetType: "claim", targetId: claimId, status: "comment", note }),
      });
      const json = await res.json() as { error?: string };
      if (!res.ok) throw new Error(json.error || "Could not post comment.");
      setClaimNotes(prev => ({ ...prev, [claimId]: "" }));
      await refreshPortal();
      setNotice("Comment added to petitioner draft.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not post comment.");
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
        : `   - Verify each claim's citation against the uploaded exhibits in Evidence Review.`,
      selectedCase.unresolvedFactsCount > 0
        ? `   - Resolve ${selectedCase.unresolvedFactsCount} open factual discrepancy item(s) before locking claims.`
        : `   - No open factual conflicts recorded.`,
      "",
      `Note: Grounded advisory summary only. AI classification never automatically becomes attorney-approved evidence.`,
    ];
    setAiOutput(lines.join("\n"));
  }

  const cases = data?.cases ?? [];
  const tasks = data?.tasks ?? [];
  const reviews = data?.reviews ?? [];
  const messages = data?.messages ?? [];
  const guidance = data?.guidance ?? [];
  const evidenceReviews = data?.evidenceReviews ?? [];
  const evidenceAnnotations = data?.evidenceAnnotations ?? [];
  const criterionAssessments = data?.criterionAssessments ?? [];
  const finalMeritsList = data?.finalMerits ?? [];
  const petitionDrafts = data?.petitionDrafts ?? [];
  const selectedCase = cases.find(c => c.caseId === selectedCaseId) ?? cases[0] ?? null;
  const selectedFinalMerits = selectedCase
    ? finalMeritsList.find(f => f.caseId === selectedCase.caseId) ?? null
    : null;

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

  function workflowCompletion(c: PortalCaseItem): number {
    let score = 0;
    if (c.state.intake?.completedAt) score += 25;
    if (c.evidenceCount > 0) score += 25;
    if (c.criteriaCount >= 3) score += 25;
    if (c.reviewedClaimsCount > 0 && c.pendingClaimsCount === 0) score += 25;
    else if (c.reviewedClaimsCount > 0) score += 12;
    return score;
  }

  function selectNav(id: NavId) {
    setNav(id);
    setMobileOpen(false);
    setError("");
    setNotice("");
    syncUrlNavigationState(id, selectedCaseId, caseSubView, reviewObjectId);
  }

  function openCaseWorkspace(caseId: string, sub: CaseSubView = "overview", docObjectId?: string) {
    setSelectedCaseId(caseId);
    setCaseSubView(sub);
    if (docObjectId) setReviewObjectId(docObjectId);
    setNav("cases");
    setMobileOpen(false);
    setError("");
    setNotice("");
    syncUrlNavigationState("cases", caseId, sub, docObjectId ?? reviewObjectId);
  }

  function selectCaseSubView(sub: CaseSubView) {
    setCaseSubView(sub);
    syncUrlNavigationState("cases", selectedCaseId, sub, reviewObjectId);
  }

  function handleSelectCaseChange(caseId: string) {
    setSelectedCaseId(caseId);
    syncUrlNavigationState(nav, caseId, caseSubView, reviewObjectId, false);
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
      assignedTo: taskAssignedTo || attorney.name,
      relatedObjectId: taskRelatedObjectId || null,
      initialComment: taskInitialComment,
    }, "Task added.");
    setTaskTitle("");
    setTaskDue("");
    setTaskRelatedObjectId("");
    setTaskInitialComment("");
  }

  function sendMessageSubmit(e: FormEvent) {
    e.preventDefault();
    if (!selectedCase) return;
    void portalAction({ action: "send_message", caseId: selectedCase.caseId, body: msgText }, "Message sent to applicant.");
    setMsgText("");
  }

  const activeTitle = NAV_ITEMS.find(i => i.id === nav)?.label || "Dashboard";

  return (
    <div className={styles.shell} data-theme={theme}>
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
                onChange={e => handleSelectCaseChange(e.target.value)}
              >
                {cases.map(c => (
                  <option key={c.caseId} value={c.caseId}>{c.applicantName} · {c.visaType}</option>
                ))}
              </select>
            )}
            {regionalTime && (
              <span className={styles.clockBadge} title="Your local regional time">
                <Clock size={13} aria-hidden="true" /> {regionalTime}
              </span>
            )}
            <button type="button" className={styles.btnSecondary} onClick={toggleTheme} aria-label="Toggle light or dark mode">
              {theme === "dark" ? <><Sun size={14} /> Light</> : <><Moon size={14} /> Dark</>}
            </button>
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
                        <button type="button" className={styles.btnSecondary} onClick={() => openCaseWorkspace(c.caseId, "overview")}>Open</button>
                      </div>
                    ))}
                    {!cases.some(c => c.pendingClaimsCount > 0) && <small style={{ color: "var(--at-muted)" }}>No claims awaiting attorney review right now.</small>}
                  </div>
                </section>

                <section className={`${styles.card} ${styles.span6}`}>
                  <div className={styles.cardHead}>
                    <h2><AlertTriangle size={16} /> Urgent actions</h2>
                    <span className={styles.plainCount}>{urgentItems.length + pendingTasks.filter(t => t.priority === "high").length}</span>
                  </div>
                  <div className={styles.cardBody}>
                    {urgentItems.slice(0, 4).map((item, idx) => (
                      <div key={`${item.caseId}-${idx}`} className={styles.listRow}>
                        <div><strong>{item.applicant}</strong><small>{item.detail}</small></div>
                        <button type="button" className={styles.btnSecondary} onClick={() => openCaseWorkspace(item.caseId, "evidence-review")}>Inspect</button>
                      </div>
                    ))}
                    {pendingTasks.filter(t => t.priority === "high").slice(0, 3).map(t => (
                      <div key={t.id} className={styles.listRow}>
                        <div><strong>{t.title}</strong><small>High priority · {t.dueAt ? `Due ${t.dueAt}` : "No due date"}</small></div>
                        <span className={styles.pillRed}>Urgent</span>
                      </div>
                    ))}
                    {!urgentItems.length && !pendingTasks.some(t => t.priority === "high") && <small style={{ color: "var(--at-muted)" }}>No urgent blockers or approaching deadlines.</small>}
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
                    {!pendingTasks.length && <small style={{ color: "var(--at-muted)" }}>All tasks completed. Add tasks in Deadlines &amp; Tasks.</small>}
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
                    {!reviews.length && !allEvidence.length && <small style={{ color: "var(--at-muted)" }}>Recent uploads and review comments will appear here.</small>}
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
                        <span className={styles.pillAmber}>{item.dueAt || "Scheduled"}</span>
                      </div>
                    ))}
                    {!calendarItems.length && <small style={{ color: "var(--at-muted)" }}>No meetings or deadlines scheduled yet.</small>}
                  </div>
                </section>

                <section className={`${styles.card} ${styles.span6}`}>
                  <div className={styles.cardHead}>
                    <h2><Scale size={16} /> Workload</h2>
                  </div>
                  <div className={styles.cardBody}>
                    <div className={styles.listRow}><strong>Assigned active cases</strong><span className={styles.plainCount}>{cases.length}</span></div>
                    <div className={styles.listRow}><strong>Pending tasks &amp; deadlines</strong><span className={styles.plainCount}>{pendingTasks.length}</span></div>
                    <div className={styles.listRow}><strong>Claims awaiting attorney review</strong><span className={styles.plainCount}>{reviewQueueClaims.length}</span></div>
                  </div>
                </section>
              </div>
            </>
          )}

          {/* C. MY CASES — Dedicated Case Workspace (matching Image 1) */}
          {!loading && nav === "cases" && (
            selectedCase ? (
              <>
                <section className={styles.caseHero}>
                  <div className={styles.caseHeroTop}>
                    <div>
                      <h2>Case: {selectedCase.caseId}</h2>
                      <p>Applicant: {selectedCase.applicantName} · Assigned Attorney: {attorney.name}</p>
                    </div>
                    <span className={selectedCase.stage === "completed" ? styles.pillGreen : selectedCase.stage === "under_review" ? styles.pillAmber : styles.pillCyan}>
                      {selectedCase.stage.replace("_", " ").replace(/\b\w/g, c => c.toUpperCase())}
                    </span>
                  </div>

                  <div className={styles.caseMetrics}>
                    <div className={styles.caseMetric}><strong>{selectedCase.evidenceCount}</strong><span>Documents submitted</span></div>
                    <div className={styles.caseMetric}><strong>{selectedCase.criteriaCount}</strong><span>Criteria selected</span></div>
                    <div className={styles.caseMetric}><strong>{selectedCase.pendingClaimsCount + selectedCase.unresolvedFactsCount}</strong><span>Pending reviews</span></div>
                    <div className={styles.caseMetric}><strong>{workflowCompletion(selectedCase)}%</strong><span>Workflow completion</span></div>
                  </div>

                  <div>
                    <h3 style={{ margin: "0 0 10px", fontSize: 14, fontWeight: 700 }}>Case workspace navigation</h3>
                    <div className={styles.caseNavGrid}>
                      {CASE_NAV.map(item => (
                        <button
                          key={item.id}
                          type="button"
                          className={`${styles.caseNavBtn} ${caseSubView === item.id ? styles.caseNavBtnActive : ""}`}
                          onClick={() => selectCaseSubView(item.id)}
                        >
                          <span>{item.label}</span>
                          <ChevronRight size={14} aria-hidden="true" />
                        </button>
                      ))}
                    </div>
                  </div>
                </section>

                {caseSubView === "overview" && (
                  <div className={styles.card}>
                    <div className={styles.cardHead}><h2>Case Overview · {selectedCase.caseName}</h2></div>
                    <div className={styles.cardBody}>
                      <div className={styles.listRow}><div><strong>Visa Target &amp; Field</strong><small>{selectedCase.visaType} · {selectedCase.field || "Field unset"}</small></div></div>
                      <div className={styles.listRow}><div><strong>Intended U.S. Endeavor</strong><small>{selectedCase.state.professional.intendedWork || "Not provided yet."}</small></div></div>
                      <div className={styles.listRow}><div><strong>Admin Handoff Note</strong><small>{selectedCase.adminNote || "No admin handoff notes."}</small></div></div>
                    </div>
                  </div>
                )}

                {caseSubView === "profile" && (
                  <div className={styles.card}>
                    <div className={styles.cardHead}><h2>Applicant Profile</h2></div>
                    <div className={styles.cardBody}>
                      <div className={styles.listRow}><div><strong>Full Legal Name</strong><small>{selectedCase.state.profile.fullName || selectedCase.applicantName}</small></div></div>
                      <div className={styles.listRow}><div><strong>Contact Email &amp; Phone</strong><small>{[selectedCase.state.profile.email || selectedCase.applicantEmail, selectedCase.state.profile.phone].filter(Boolean).join(" · ") || "—"}</small></div></div>
                      <div className={styles.listRow}><div><strong>Role &amp; Organization</strong><small>{[selectedCase.state.professional.role, selectedCase.state.professional.organization].filter(Boolean).join(" · ") || "—"}</small></div></div>
                      <div className={styles.listRow}><div><strong>Career Timeline</strong><small>{selectedCase.state.professional.timeline || "Not provided yet."}</small></div></div>
                      <div className={styles.listRow}><div><strong>Key Achievements</strong><small>{selectedCase.state.professional.achievements || "Not provided yet."}</small></div></div>
                    </div>
                  </div>
                )}

                {caseSubView === "evidence-review" && (
                  <EvidenceReviewSystem
                    caseItem={selectedCase}
                    reviews={evidenceReviews}
                    annotations={evidenceAnnotations}
                    busy={busy}
                    onPortalAction={portalAction}
                    initialObjectId={reviewObjectId}
                  />
                )}

                {caseSubView === "criteria" && (
                  <LegalReviewModule
                    mode="stage1"
                    selectedCase={selectedCase}
                    assessments={criterionAssessments}
                    finalMerits={selectedFinalMerits}
                    evidenceReviews={evidenceReviews}
                    busy={busy}
                    onSaveCriterion={payload => portalAction(payload, "Criterion legal assessment saved.")}
                    onSaveFinalMerits={payload => portalAction(payload, "Final Merits Determination saved.")}
                    onRequestDocs={msg => portalAction({ action: "send_message", caseId: selectedCase.caseId, body: msg }, "Document request sent to applicant.")}
                    onOpenEvidenceDoc={docId => openCaseWorkspace(selectedCase.caseId, "evidence-review", docId)}
                    onSwitchStage={stage => selectCaseSubView(stage === "stage1" ? "criteria" : "final-merits")}
                  />
                )}

                {caseSubView === "final-merits" && (
                  <LegalReviewModule
                    mode="stage2"
                    selectedCase={selectedCase}
                    assessments={criterionAssessments}
                    finalMerits={selectedFinalMerits}
                    evidenceReviews={evidenceReviews}
                    busy={busy}
                    onSaveCriterion={payload => portalAction(payload, "Criterion legal assessment saved.")}
                    onSaveFinalMerits={payload => portalAction(payload, "Final Merits Determination saved.")}
                    onRequestDocs={msg => portalAction({ action: "send_message", caseId: selectedCase.caseId, body: msg }, "Document request sent to applicant.")}
                    onOpenEvidenceDoc={docId => openCaseWorkspace(selectedCase.caseId, "evidence-review", docId)}
                    onSwitchStage={stage => selectCaseSubView(stage === "stage1" ? "criteria" : "final-merits")}
                  />
                )}

                {caseSubView === "applicant-draft" && (() => {
                  const canEditDraft = selectedCase.state.attorneyDraftAccess === "edit";
                  const draftEntries = [
                    ...Object.entries(selectedCase.state.runs || {}).flatMap(([cid, run]) =>
                      (run.result?.claims || []).map(claim => ({ target: cid, label: cid, claim })),
                    ),
                    ...(selectedCase.state.composition?.claims || []).map(claim => ({
                      target: "composition",
                      label: "Final Composition",
                      claim,
                    })),
                  ];
                  return (
                    <div className={styles.card}>
                      <div className={styles.cardHead}>
                        <div>
                          <h2>Petitioner AI &amp; Working Draft · {selectedCase.applicantName}</h2>
                          <small style={{ color: "var(--at-muted)", fontSize: 12 }}>
                            {canEditDraft
                              ? "The petitioner granted you Read, Comment & Edit access to their draft."
                              : "Read & Comment only — direct editing is locked until the petitioner enables edit access in their workspace."}
                          </small>
                        </div>
                        <span className={canEditDraft ? styles.pillGreen : styles.pillAmber}>
                          {canEditDraft ? "Access: Read, Comment & Edit" : "Access: Read & Comment Only"}
                        </span>
                      </div>
                      <div className={styles.cardBody} style={{ display: "grid", gap: 12 }}>
                        {draftEntries.length === 0 ? (
                          <small style={{ color: "var(--at-muted)" }}>The petitioner has not generated or assembled any case draft paragraphs yet.</small>
                        ) : draftEntries.map(({ target, label, claim }) => {
                          const claimComments = reviews.filter(r => r.caseId === selectedCase.caseId && r.targetId === claim.id);
                          const isEditingThis = editingDraftClaim?.target === target && editingDraftClaim?.claimId === claim.id;
                          return (
                            <article key={`${target}-${claim.id}`} className={styles.claimCard}>
                              <div className={styles.row} style={{ justifyContent: "space-between" }}>
                                <strong>{label} · Revision {claim.revision}</strong>
                                <div className={styles.row}>
                                  <span className={claim.reviewStatus === "attorney_reviewed" ? styles.pillGreen : styles.pillAmber}>
                                    {claim.reviewStatus.replace("_", " ")}
                                  </span>
                                  {claim.locked && <span className={styles.pillCyan}>Locked</span>}
                                </div>
                              </div>

                              {isEditingThis ? (
                                <div style={{ display: "grid", gap: 8 }}>
                                  <textarea
                                    className={styles.textarea}
                                    rows={5}
                                    value={editingDraftText}
                                    onChange={e => setEditingDraftText(e.target.value)}
                                  />
                                  <div className={styles.row}>
                                    <button
                                      type="button"
                                      className={styles.btnPrimary}
                                      disabled={busy || !editingDraftText.trim()}
                                      onClick={() => {
                                        void portalAction({
                                          action: "edit_applicant_draft",
                                          caseId: selectedCase.caseId,
                                          target,
                                          claimId: claim.id,
                                          text: editingDraftText,
                                        }, "Petitioner draft updated.");
                                        setEditingDraftClaim(null);
                                      }}
                                    >
                                      Save Draft Edit
                                    </button>
                                    <button type="button" className={styles.btnSecondary} onClick={() => setEditingDraftClaim(null)}>
                                      Cancel
                                    </button>
                                  </div>
                                </div>
                              ) : (
                                <p className={styles.claimText}>{claim.text}</p>
                              )}

                              {claimComments.length > 0 && (
                                <div style={{ display: "grid", gap: 6, paddingLeft: 10, borderLeft: "2px solid var(--border-subtle)" }}>
                                  {claimComments.map(rev => (
                                    <div key={rev.id} style={{ fontSize: 12 }}>
                                      <strong>{rev.status === "comment" ? "Comment" : rev.status.replace("_", " ")}:</strong> {rev.note}{" "}
                                      <span style={{ color: "var(--at-muted)" }}>({new Date(rev.createdAt * 1000).toLocaleString()})</span>
                                    </div>
                                  ))}
                                </div>
                              )}

                              <div style={{ display: "flex", gap: 6 }}>
                                <input
                                  className={styles.input}
                                  placeholder="Add comment or feedback on this paragraph…"
                                  value={claimNotes[claim.id] ?? ""}
                                  onChange={e => setClaimNotes(prev => ({ ...prev, [claim.id]: e.target.value }))}
                                />
                                <button
                                  type="button"
                                  className={styles.btnSecondary}
                                  disabled={busy || !(claimNotes[claim.id] || "").trim()}
                                  onClick={() => void commentOnClaim(selectedCase.caseId, claim.id)}
                                >
                                  Comment
                                </button>
                              </div>

                              <div className={styles.row}>
                                <button
                                  type="button"
                                  className={styles.btnSecondary}
                                  disabled={busy || !canEditDraft || claim.locked}
                                  title={canEditDraft ? "Edit petitioner draft text" : "Disabled: petitioner granted Read & Comment access only"}
                                  onClick={() => {
                                    setEditingDraftClaim({ target, claimId: claim.id });
                                    setEditingDraftText(claim.text);
                                  }}
                                >
                                  {canEditDraft ? "Edit Draft Text" : "Edit Locked (Read & Comment Only)"}
                                </button>
                                <button type="button" className={styles.btnSecondary} disabled={busy} onClick={() => void reviewClaim(selectedCase.caseId, claim.id, true)}>
                                  <CheckCircle2 size={14} /> Approve &amp; Lock
                                </button>
                                <button type="button" className={styles.btnSecondary} disabled={busy} onClick={() => void reviewClaim(selectedCase.caseId, claim.id, false)}>
                                  Request Revision
                                </button>
                              </div>
                            </article>
                          );
                        })}
                      </div>
                    </div>
                  );
                })()}

                {caseSubView === "petition-draft" && (
                  <PetitionEditor
                    docKind="petition"
                    selectedCase={selectedCase}
                    drafts={petitionDrafts}
                    assessments={criterionAssessments}
                    finalMerits={selectedFinalMerits}
                    busy={busy}
                    onSaveDraft={payload => portalAction(payload, "Petition draft version saved.")}
                    onOpenEvidenceDoc={docId => openCaseWorkspace(selectedCase.caseId, "evidence-review", docId)}
                  />
                )}

                {caseSubView === "recommendations" && (
                  <PetitionEditor
                    docKind="recommendation"
                    selectedCase={selectedCase}
                    drafts={petitionDrafts}
                    assessments={criterionAssessments}
                    finalMerits={selectedFinalMerits}
                    busy={busy}
                    onSaveDraft={payload => portalAction(payload, "Recommendation letter version saved.")}
                    onOpenEvidenceDoc={docId => openCaseWorkspace(selectedCase.caseId, "evidence-review", docId)}
                  />
                )}

                {caseSubView === "chat" && (
                  <div className={styles.card}>
                    <div className={styles.cardHead}><h2>Chat &amp; Comments · {selectedCase.applicantName}</h2></div>
                    <div className={styles.cardBody}>
                      <div className={styles.msgThread}>
                        {selectedCaseMessages.map(m => (
                          <div key={m.id} className={`${styles.msgBubble} ${m.senderRole === "attorney" ? styles.msgAttorney : ""}`}>
                            <div className={styles.row} style={{ justifyContent: "space-between", marginBottom: 4 }}>
                              <strong>{m.senderName} ({m.senderRole})</strong>
                              <small style={{ color: "var(--at-muted)" }}>{new Date(m.createdAt * 1000).toLocaleString()}</small>
                            </div>
                            <div>{m.body}</div>
                          </div>
                        ))}
                        {!selectedCaseMessages.length && <small style={{ color: "var(--at-muted)" }}>No messages yet.</small>}
                      </div>
                      <form onSubmit={sendMessageSubmit} style={{ display: "grid", gap: 8 }}>
                        <textarea className={styles.textarea} rows={3} required value={msgText} onChange={e => setMsgText(e.target.value)} placeholder="Send a secure update or document request…" />
                        <div><button type="submit" className={styles.btnPrimary} disabled={busy}><Send size={14} /> Send message</button></div>
                      </form>
                    </div>
                  </div>
                )}

                {caseSubView === "activity" && (
                  <div className={styles.card}>
                    <div className={styles.cardHead}><h2>Activity History</h2></div>
                    <div className={styles.cardBody}>
                      {(selectedCase.state.activities || []).map(a => (
                        <div key={a.id} className={styles.listRow}>
                          <div><strong>{a.title}</strong><small>{a.detail}</small></div>
                          <small>{new Date(a.at).toLocaleString()}</small>
                        </div>
                      ))}
                      {!selectedCase.state.activities?.length && <small style={{ color: "var(--at-muted)" }}>No activity recorded yet.</small>}
                    </div>
                  </div>
                )}
              </>
            ) : (
              <div className={styles.card}><div className={styles.cardBody}><small>No cases assigned to you yet.</small></div></div>
            )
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
                {!reviewQueueClaims.length && <small style={{ color: "var(--at-muted)" }}>All claims across assigned cases have been reviewed.</small>}
              </div>
            </div>
          )}

          {!loading && nav === "evidence" && (
            <div className={styles.card}>
              <div className={styles.cardHead}><h2>Evidence Library ({allEvidence.length} files across assigned cases)</h2></div>
              <div className={styles.tableWrap}>
                <table className={styles.table}>
                  <thead><tr><th>File</th><th>Applicant</th><th>Criteria</th><th>Review Status</th><th>Size</th><th>Action</th></tr></thead>
                  <tbody>
                    {allEvidence.map(({ caseItem, doc }) => {
                      const objId = doc.objectId || doc.id;
                      const rev = evidenceReviews.find(r => r.caseId === caseItem.caseId && r.objectId === objId);
                      return (
                        <tr key={`${caseItem.caseId}-${doc.id}`}>
                          <td><strong>{doc.name}</strong><div style={{ fontSize: 11, color: "var(--at-muted)" }}>{doc.kind}</div></td>
                          <td>{caseItem.applicantName}</td>
                          <td>{doc.associations.length ? doc.associations.map(a => `${a.criterion}`).join(", ") : "Unmapped"}</td>
                          <td><span className={styles.pill}>{rev?.reviewStatus.replace("_", " ") || "not reviewed"}</span></td>
                          <td>{Math.max(1, Math.round(doc.bytes / 1024))} KB</td>
                          <td>
                            <div className={styles.row}>
                              <button type="button" className={styles.btnSecondary} onClick={() => openCaseWorkspace(caseItem.caseId, "evidence-review", doc.id)}>Review</button>
                              <a className={styles.btnSecondary} href={`/api/attorney/evidence?caseId=${encodeURIComponent(caseItem.caseId)}&objectId=${encodeURIComponent(objId)}`}><Download size={13} /></a>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
                {!allEvidence.length && <div className={styles.cardBody}><small style={{ color: "var(--at-muted)" }}>No uploaded files in assigned cases yet.</small></div>}
              </div>
            </div>
          )}

          {!loading && nav === "drafts" && (
            selectedCase ? (
              <PetitionEditor
                docKind="petition"
                selectedCase={selectedCase}
                drafts={petitionDrafts}
                assessments={criterionAssessments}
                finalMerits={selectedFinalMerits}
                busy={busy}
                onSaveDraft={payload => portalAction(payload, "Petition draft version saved.")}
                onOpenEvidenceDoc={docId => openCaseWorkspace(selectedCase.caseId, "evidence-review", docId)}
              />
            ) : (
              <div className={styles.card}><div className={styles.cardBody}><small>Select an assigned case to draft a petition.</small></div></div>
            )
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
                  {!guidance.length && <small style={{ color: "var(--at-muted)" }}>No cached USCIS guidance snapshots yet. Use the USCIS Manual link above.</small>}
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
                            <small style={{ color: "var(--at-muted)" }}>{new Date(m.createdAt * 1000).toLocaleString()}</small>
                          </div>
                          <div>{m.body}</div>
                        </div>
                      ))}
                      {!selectedCaseMessages.length && <small style={{ color: "var(--at-muted)" }}>No messages on this case yet. Start a thread below.</small>}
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
                  <pre style={{ background: "#05070e", color: "#e2e8f0", padding: 14, borderRadius: 3, whiteSpace: "pre-wrap", fontSize: 13, lineHeight: 1.55, margin: 0 }}>{aiOutput}</pre>
                )}
              </div>
            </div>
          )}

          {!loading && nav === "tasks" && (
            <div className={styles.dashGrid}>
              <section className={`${styles.card} ${styles.span4}`}>
                <div className={styles.cardHead}><h2>Add Attorney Workflow Task</h2></div>
                <div className={styles.cardBody}>
                  <form onSubmit={addTaskSubmit} style={{ display: "grid", gap: 10 }}>
                    <div>
                      <label className={styles.fieldLabel}>Task Title</label>
                      <input className={styles.input} required value={taskTitle} onChange={e => setTaskTitle(e.target.value)} placeholder="e.g. Verify Criterion 5 impact evidence" />
                    </div>
                    <div>
                      <label className={styles.fieldLabel}>Workflow Category</label>
                      <select className={styles.select} value={taskCategory} onChange={e => setTaskCategory(e.target.value as AttorneyTaskRecord["category"])}>
                        <option value="profile_review">Review applicant profile</option>
                        <option value="criterion_review">Verify criterion evidence</option>
                        <option value="review_evidence">Request / review evidence</option>
                        <option value="recommendation_review">Review recommendation letter</option>
                        <option value="final_merits">Complete Final Merits assessment</option>
                        <option value="petition_approval">Approve petition draft</option>
                        <option value="approve_mapping">Approve mappings</option>
                        <option value="edit_draft">Edit draft</option>
                        <option value="deadline">Filing / RFE deadline</option>
                        <option value="meeting">Client meeting</option>
                      </select>
                    </div>
                    <div className={styles.twoCol}>
                      <div>
                        <label className={styles.fieldLabel}>Priority</label>
                        <select className={styles.select} value={taskPriority} onChange={e => setTaskPriority(e.target.value as TaskPriority)}>
                          <option value="low">Low</option>
                          <option value="normal">Normal</option>
                          <option value="high">High</option>
                          <option value="urgent">Urgent</option>
                        </select>
                      </div>
                      <div>
                        <label className={styles.fieldLabel}>Due Date</label>
                        <input type="date" className={styles.input} value={taskDue} onChange={e => setTaskDue(e.target.value)} />
                      </div>
                    </div>
                    <div>
                      <label className={styles.fieldLabel}>Assigned Person</label>
                      <input className={styles.input} value={taskAssignedTo} onChange={e => setTaskAssignedTo(e.target.value)} placeholder={attorney.name} />
                    </div>
                    {selectedCase && (
                      <div>
                        <label className={styles.fieldLabel}>Related Evidence (Optional)</label>
                        <select className={styles.select} value={taskRelatedObjectId} onChange={e => setTaskRelatedObjectId(e.target.value)}>
                          <option value="">None (Case-level task)</option>
                          {selectedCase.state.documents.map(d => (
                            <option key={d.id} value={d.objectId || d.id}>Exhibit {d.exhibit} · {d.name}</option>
                          ))}
                        </select>
                      </div>
                    )}
                    <div>
                      <label className={styles.fieldLabel}>Initial Comment</label>
                      <textarea className={styles.textarea} rows={2} value={taskInitialComment} onChange={e => setTaskInitialComment(e.target.value)} placeholder="Notes or instructions..." />
                    </div>
                    <button type="submit" className={styles.btnPrimary} disabled={busy}>Create Task</button>
                  </form>
                </div>
              </section>

              <section className={`${styles.card} ${styles.span8}`}>
                <div className={styles.cardHead}>
                  <h2>Attorney Task Queue ({tasks.length})</h2>
                  <select className={styles.select} style={{ width: "auto" }} value={taskFilterStatus} onChange={e => setTaskFilterStatus(e.target.value as "all" | TaskStatus)}>
                    <option value="all">All Statuses</option>
                    <option value="pending">Pending</option>
                    <option value="in_progress">In Progress</option>
                    <option value="blocked">Blocked</option>
                    <option value="completed">Completed</option>
                  </select>
                </div>
                <div className={styles.cardBody} style={{ display: "grid", gap: 10 }}>
                  {tasks
                    .filter(t => taskFilterStatus === "all" || t.status === taskFilterStatus)
                    .map(t => {
                      const relCase = t.caseId ? cases.find(c => c.caseId === t.caseId) : null;
                      const relDoc = relCase && t.relatedObjectId
                        ? relCase.state.documents.find(d => (d.objectId || d.id) === t.relatedObjectId)
                        : null;
                      return (
                        <div key={t.id} className={styles.claimCard} style={{ gap: 8 }}>
                          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 10, flexWrap: "wrap" }}>
                            <div>
                              <strong style={{ textDecoration: t.status === "completed" ? "line-through" : undefined }}>{t.title}</strong>
                              <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginTop: 4 }}>
                                <span className={t.priority === "urgent" || t.priority === "high" ? styles.pillRed : styles.pillCyan}>{t.priority}</span>
                                <span className={styles.pillSlate}>{t.category.replace(/_/g, " ")}</span>
                                {t.assignedTo && <span className={styles.pillSlate}>Assignee: {t.assignedTo}</span>}
                                {t.dueAt && <span className={styles.pillAmber}>Due {t.dueAt}</span>}
                                {relCase && (
                                  <button type="button" className={styles.pillCyan} style={{ cursor: "pointer" }} onClick={() => openCaseWorkspace(relCase.caseId, "overview")}>
                                    Case: {relCase.applicantName}
                                  </button>
                                )}
                                {relCase && relDoc && (
                                  <button type="button" className={styles.pillGreen} style={{ cursor: "pointer" }} onClick={() => openCaseWorkspace(relCase.caseId, "evidence-review", relDoc.objectId || relDoc.id)}>
                                    Exhibit {relDoc.exhibit}: {relDoc.name}
                                  </button>
                                )}
                              </div>
                            </div>
                            <select
                              className={styles.select}
                              style={{ width: "auto" }}
                              value={t.status}
                              disabled={busy}
                              onChange={e => void portalAction({ action: "toggle_task", taskId: t.id, status: e.target.value }, "Task status updated.")}
                              aria-label="Task status"
                            >
                              <option value="pending">Pending</option>
                              <option value="in_progress">In Progress</option>
                              <option value="blocked">Blocked</option>
                              <option value="completed">Completed</option>
                            </select>
                          </div>

                          {/* Task Comments */}
                          {t.comments.length > 0 && (
                            <div style={{ display: "grid", gap: 4, paddingLeft: 10, borderLeft: "2px solid var(--border)" }}>
                              {t.comments.map(c => (
                                <div key={c.id} style={{ fontSize: 12 }}>
                                  <strong>{c.author}:</strong> {c.body} <span style={{ color: "var(--muted)" }}>({new Date(c.createdAt * 1000).toLocaleDateString()})</span>
                                </div>
                              ))}
                            </div>
                          )}
                          <div style={{ display: "flex", gap: 6 }}>
                            <input
                              className={styles.input}
                              placeholder="Add task comment..."
                              value={taskCommentDrafts[t.id] ?? ""}
                              onChange={e => setTaskCommentDrafts(prev => ({ ...prev, [t.id]: e.target.value }))}
                            />
                            <button
                              type="button"
                              className={styles.btnSecondary}
                              disabled={busy || !(taskCommentDrafts[t.id] || "").trim()}
                              onClick={() => {
                                const text = (taskCommentDrafts[t.id] || "").trim();
                                setTaskCommentDrafts(prev => ({ ...prev, [t.id]: "" }));
                                void portalAction({ action: "add_task_comment", taskId: t.id, body: text }, "Comment added.");
                              }}
                            >
                              Comment
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  {!tasks.length && <small style={{ color: "var(--muted)" }}>No tasks yet.</small>}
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
