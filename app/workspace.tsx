"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { ArrowDownToLine, ArrowLeft, Bell, BookOpen, Bot, Check, CheckCheck, CheckCircle2, ChevronRight, Clock3, ExternalLink, FileCheck2, FileText, Fingerprint, FolderOpen, History, LayoutDashboard, ListChecks, Loader2, LockKeyhole, Menu, MessageSquare, MessageSquareText, PanelLeftClose, PanelLeftOpen, RefreshCw, Send, Settings2, ShieldCheck, Upload, UserRound, UsersRound, X, AlertCircle, Trash2, Undo2, UnlockKeyhole, Scale, Quote, PencilLine } from "lucide-react";
import { CRITERIA, applyAction, createEmptyCase, createSampleCase, criterionReady, currentResult, getBlockers, runBlockers, type CaseState, type Claim, type Evidence, type EvidenceFolder, type Action } from "@/lib/model";
import { getOnboardingNextStep } from "@/lib/onboarding";
import { normalizeWorkspacePage, workspaceHref, criterionParent, evidenceFilterFromSearch } from "@/lib/workspace-navigation";
import { getWorkspaceProgress } from "@/lib/workspace-progress";
import { legacyApplicantDetails } from "@/lib/applicant-details";
import { VISA_OPTIONS } from "@/lib/intake-catalog";
import { countryName } from "@/lib/countries";
import { SavedProfileField } from "@/components/saved-profile-field";
import "./workspace-polish.css";
import { BrandLogo, BrandMark } from "@/components/brand-logo";
import { WorkspaceHelp } from "@/components/workspace-help";
import { WorkspaceAccountMenu } from "@/components/workspace-account-menu";
import AccountPanel from "./account/account-panel";
import { EB1AGuide, CriterionSymbol, criterionDisplayName } from "@/components/eb1a-guide";
import { UscisGuidanceUpdates } from "@/components/uscis-guidance-updates";
import { EvidenceDrive, type PendingUpload } from "@/components/evidence-drive";
import { EvidenceAsk } from "@/components/evidence-ask";
import { GrammarlyDraftEditor } from "@/components/grammarly-draft-editor";
import { HarnessDocuments } from "@/components/harness-documents";
import { AnalyticsTracker } from "@/components/analytics-tracker";
import { DirectUploadUnavailable, EvidenceRequestError, uploadEvidenceFile, uploadEvidenceFileDirect, readEvidenceFile, deleteEvidenceItem, renameEvidenceItem } from "@/lib/evidence-client";
import DriveConnect, { type ConnectedEvidenceLocation } from "./drive-connect";
import { requiredIntakeError } from "@/lib/intake";
import { folderTrail } from "@/lib/evidence-folders";
import { planEvidenceUpload, planNamedEvidenceUpload, sameUploadSelection } from "@/lib/evidence-upload-plan";
import { STORAGE_CONSENT_VERSION } from "@/lib/account-consent";

type User = { userId: string; displayName: string; email: string; provider: 'google' | 'chatgpt' | 'password' } | null;
type SaveStatus = "loading" | "sample" | "saved" | "saving" | "error" | "conflict";
type ModalState = { kind: "source"; citation: Claim["citations"][number]; claim: string } | { kind: "evidence"; sourceId: string } | { kind: "history"; claim: Claim } | { kind: "reset" } | null;
const NAV = [
  { id: "dashboard", label: "Overview", icon: LayoutDashboard },
  { id: "profile", label: "Your profile", icon: UserRound },
  { id: "evidence", label: "Evidence library", icon: FolderOpen },
  { id: "ask", label: "Ask your evidence", icon: MessageSquareText },
  { id: "harness", label: "Harness document", icon: FileText },
  { id: "criteria", label: "EB-1A Guide", icon: ListChecks },
  { id: "draft", label: "Case draft", icon: PencilLine },
  { id: "review", label: "Review & download", icon: ShieldCheck },
  { id: "messages", label: "Messages", icon: MessageSquare },
  { id: "assistant", label: "AI Assistant", icon: Bot },
  { id: "notifications", label: "Notifications", icon: Bell },
];
const readable = (value: string) => value.replaceAll("_", " ").replace(/^./, s => s.toUpperCase());
const dateLabel = (value: string | number) => new Date(value).toLocaleDateString("en-US", { month: "short", day: "numeric" });
function Pill({ children, tone = "gray" }: { children: ReactNode; tone?: string }) { return <span className={`pill ${tone}`}><span className="dot" />{children}</span>; }
function Field({ label, value, onChange, multiline, hint, type = "text" }: { label: string; value: string; onChange: (value: string) => void; multiline?: boolean; hint?: string; type?: string }) {
  return <label className={`field ${multiline ? "full" : ""}`}><span className="field-label">{label}</span>{multiline ? <textarea className="textarea" rows={4} value={value} onChange={e => onChange(e.target.value)} /> : <input className="input" type={type} value={value} onChange={e => onChange(e.target.value)} />}{hint && <span className="field-help">{hint}</span>}</label>;
}
function EmptyState({ icon = <FolderOpen size={28} />, title, children, action }: { icon?: ReactNode; title: string; children: ReactNode; action?: ReactNode }) { return <div className="empty-state">{icon}<h3>{title}</h3><p>{children}</p>{action}</div>; }
function Dialog({ title, children, onClose, drawer = false }: { title: string; children: ReactNode; onClose: () => void; drawer?: boolean }) {
  const box = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onClose);
  useEffect(() => { closeRef.current = onClose; }, [onClose]);
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    box.current?.focus();
    const keyboard = (event: KeyboardEvent) => {
      if (event.key === "Escape") { event.preventDefault(); closeRef.current(); }
      if (event.key === "Tab") {
        const focusable = box.current?.querySelectorAll<HTMLElement>('button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex="0"]');
        if (!focusable?.length) { event.preventDefault(); return; }
        const first = focusable[0], last = focusable[focusable.length - 1];
        if (event.shiftKey && (document.activeElement === first || document.activeElement === box.current)) { event.preventDefault(); last.focus(); }
        else if (!event.shiftKey && (document.activeElement === last || document.activeElement === box.current)) { event.preventDefault(); first.focus(); }
      }
    };
    document.addEventListener("keydown", keyboard);
    return () => { document.body.style.overflow = previousOverflow; document.removeEventListener("keydown", keyboard); opener?.focus(); };
  }, []);
  return <div className={`modal-backdrop ${drawer ? "drawer-backdrop" : ""}`} onMouseDown={e => { if (e.target === e.currentTarget) onClose(); }}><div ref={box} tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby="dialog-title" className={drawer ? "source-drawer" : "modal"}><div className="modal-header"><div><span className="eyebrow">HARNESS LAW WORKSPACE</span><h2 id="dialog-title">{title}</h2></div><button className="icon-button" aria-label="Close dialog" onClick={onClose}><X size={20} /></button></div><div className="modal-body">{children}</div></div></div>;
}

function ClaimCard({ claim, target, stale, dispatch, openSource, openHistory, notify }: { claim: Claim; target: string; stale: boolean; dispatch: (action: Action) => void; openSource: (citation: Claim["citations"][number], text: string) => void; openHistory: (claim: Claim) => void; notify: (text: string) => void }) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(claim.text);
  return <article className="claim-card">
    <div className="claim-header"><span className="eyebrow">PARAGRAPH · REVISION {claim.revision}</span><div className="inline-actions"><button className="icon-button" title="Version history" aria-label="View paragraph version history" onClick={() => openHistory(claim)}><History size={16} /></button><button className="icon-button" aria-label={claim.locked ? "Unlock paragraph" : "Lock paragraph"} title={claim.locked ? "Unlock paragraph" : "Lock paragraph"} onClick={() => { dispatch({ type: "lock_claim", target, claimId: claim.id, locked: !claim.locked }); notify(claim.locked ? "Paragraph unlocked." : "Paragraph locked. Its text will be preserved during sample runs."); }}>{claim.locked ? <LockKeyhole size={16} /> : <UnlockKeyhole size={16} />}</button></div></div>
    {editing ? <div className="claim-edit"><label className="field"><span className="field-label">Edit paragraph</span><textarea className="textarea" rows={5} value={text} onChange={e => setText(e.target.value)} /></label><div className="inline-actions"><button className="button primary small" disabled={!text.trim() || claim.locked} onClick={() => { dispatch({ type: "edit_claim", target, claimId: claim.id, text }); setEditing(false); notify("New paragraph revision saved. Evidence support and human review need to be checked again."); }}>Save revision</button><button className="button ghost small" onClick={() => setEditing(false)}>Cancel</button></div></div> : <p className="claim-text">{claim.text}</p>}
    <div className="claim-citations">{claim.citations.map((citation, index) => <button key={`${citation.sourceId}-${index}`} className="citation" onClick={() => openSource(citation, claim.text)}><Quote size={13} /> Source {index + 1} · p. {citation.page}<ChevronRight size={12} /></button>)}{claim.citations.length === 0 && <span className="field-help">No supporting source attached</span>}</div>
    <div className="claim-footer"><div className="inline-actions"><Pill tone={claim.supportStatus === "supported" ? "green" : "amber"}>{readable(claim.supportStatus)}</Pill><Pill tone={claim.reviewStatus !== "unreviewed" ? "green" : "gray"}>{readable(claim.reviewStatus)}</Pill></div>{!editing && <button className="link-button" disabled={claim.locked} onClick={() => { setText(claim.text); setEditing(true); }}><PencilLine size={14} /> {claim.locked ? "Locked" : "Edit paragraph"}</button>}</div>
    <div className="review-controls"><label>Evidence support<select className="select" aria-label="Evidence support" value={claim.supportStatus} disabled={stale} onChange={e => { dispatch({ type: "review_claim", target, claimId: claim.id, supportStatus: e.target.value as Claim["supportStatus"] }); notify("Evidence-support decision recorded for this revision."); }}><option value="unassessed">Unassessed</option><option value="supported" disabled={!claim.citations.length}>Supported</option><option value="needs_review">Needs review</option><option value="conflicting">Conflicting</option><option value="evidence_missing">Evidence missing</option></select></label><button className="button secondary small" disabled={stale || claim.reviewStatus === "applicant_reviewed"} onClick={() => { dispatch({ type: "review_claim", target, claimId: claim.id, reviewStatus: "applicant_reviewed" }); notify("Your review is recorded on this paragraph revision."); }}><Check size={15} />{claim.reviewStatus === "applicant_reviewed" ? "Applicant reviewed" : "Mark applicant reviewed"}</button>{claim.history.length > 0 && <button className="link-button" disabled={claim.locked} onClick={() => { dispatch({ type: "undo_claim", target, claimId: claim.id }); notify("Previous wording restored as a new revision. Review is required again."); }}><Undo2 size={14} />Undo edit</button>}</div>
    {stale && <p className="field-help">This source result changed. Update the section before recording a new review.</p>}
  </article>;
}

function FactCard({ fact, document, dispatch, openSource, notify }: { fact: CaseState["facts"][number]; document?: Evidence; dispatch: (action: Action) => void; openSource: (citation: Claim["citations"][number], text: string) => void; notify: (text: string) => void }) {
  const [correcting, setCorrecting] = useState(false);
  const [value, setValue] = useState(fact.value);
  const [reason, setReason] = useState(fact.reason);
  return <article className="panel fact-card"><div className="panel-header"><h3>{fact.label}</h3><Pill tone={fact.status === "confirmed" || fact.status === "corrected" ? "green" : "amber"}>{readable(fact.status)}</Pill></div><div className="panel-body"><div className="field-grid"><div><span className="field-label">Source value</span><p className="fact-value">{fact.originalValue}</p></div><div><span className="field-label">Current value</span><p className="fact-value">{fact.value}</p></div></div><button className="citation fact-source" disabled={!document} onClick={() => document && openSource({ sourceId: document.id, sourceVersion: document.version, page: fact.page, quote: document.excerpt }, fact.label)}><FileText size={14} />{document?.name || "Source unavailable"} · p. {fact.page}</button><p className="field-help">{fact.reason || "Compare the source and confirm the fact before relying on it."}</p>{correcting && <><div className="field-grid"><Field label="Corrected value" value={value} onChange={setValue} /><Field label="Reason for correction" value={reason} onChange={setReason} hint="The original source value remains in the record." /></div></>}<div className="fact-actions">{correcting ? <><button className="button primary small" disabled={!value.trim() || !reason.trim()} onClick={() => { dispatch({ type: "fact", id: fact.id, value, reason, status: "corrected" }); setCorrecting(false); notify("Correction saved with its reason. Dependent sections need renewed review."); }}>Save correction</button><button className="button ghost small" onClick={() => setCorrecting(false)}>Cancel</button></> : <><button className="button secondary small" onClick={() => { dispatch({ type: "fact", id: fact.id, status: "confirmed" }); notify("Fact confirmed."); }}><Check size={14} />Confirm</button><button className="button ghost small" onClick={() => { setValue(fact.value); setCorrecting(true); }}>Correct value</button><button className="button ghost small" onClick={() => { dispatch({ type: "fact", id: fact.id, status: "unresolved" }); notify("Fact left unresolved for later review."); }}>Leave unresolved</button><button className="link-button" onClick={() => { dispatch({ type: "fact", id: fact.id, status: "issue", reason: "Applicant reported a source inconsistency. Review the original document." }); notify("Source issue recorded for review."); }}>Report issue</button></>}</div></div></article>;
}

export default function Workspace({ user, forceSample = false, canAccessAdmin = false, canAccessAttorney = false, showOverview = false, evidenceSetup = false, evidenceSetupEdit = false, initialPage, accountExitHref }: { user: User; forceSample?: boolean; canAccessAdmin?: boolean; canAccessAttorney?: boolean; showOverview?: boolean; evidenceSetup?: boolean; evidenceSetupEdit?: boolean; initialPage?: string; accountExitHref?: string }) {
  const [state, setState] = useState<CaseState>(() => user && !forceSample ? createEmptyCase() : createSampleCase());
  // Location changes are UI state, separate from saved case edits.
  const [routePage, setRoutePage] = useState<string | null>(initialPage ? normalizeWorkspacePage(initialPage) : showOverview ? "dashboard" : null);
  const routePageRef = useRef(routePage);
  const draftReturnPage = useRef("dashboard");
  const [parentPage, setParentPage] = useState("criteria");
  const [saveStatus, setSaveStatus] = useState<SaveStatus>(user && !forceSample ? "loading" : "sample");
  const [saveMessage, setSaveMessage] = useState("");
  const [savePulse, setSavePulse] = useState(0);
  const [toast, setToast] = useState("");
  const [mobileOpen, setMobileOpen] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [modal, setModal] = useState<ModalState>(null);
  const [evidenceFilter, setEvidenceFilter] = useState("all");
  const [evidenceNavigationKey, setEvidenceNavigationKey] = useState(0);
  const [selectedCriteria, setSelectedCriteria] = useState<string[]>([]);
  const [uploading, setUploading] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [openConnectionId, setOpenConnectionId] = useState<string | null>(null);
  const [connectedLocations, setConnectedLocations] = useState<ConnectedEvidenceLocation[]>([]);
  const [finishingSetup, setFinishingSetup] = useState(false);
  const finishingSetupRef = useRef(false);
  const deviceLocationRef = useRef<{ name: string; folderId: string; caseId: string; accountId: string; directory: boolean; selection: File[]; pending: File[] } | null>(null);
  const deletingRef = useRef(false);
  const [uploadProgress, setUploadProgress] = useState("");
  const [pendingUploads, setPendingUploads] = useState<PendingUpload[]>([]);   // shown in the list before they are saved
  const uploadBatch = useRef(0);
  const [uploadNotice, setUploadNotice] = useState("");
  const failedDirectory = useRef(false);
  const failedStripDirectoryRoot = useRef(false);
  const uploadInFlight = useRef(false);
  const failedReplacementId = useRef<string | null>(null);
  const uploadFolderId = useRef<string | null>(null);
  const failedFolderId = useRef<string | null>(null);
  const [uploadError, setUploadError] = useState("");
  const [privacyChecked, setPrivacyChecked] = useState(false);
  const [privacyBusy, setPrivacyBusy] = useState(false);
  const [privacyError, setPrivacyError] = useState("");
  const [privacyMessage, setPrivacyMessage] = useState("");

  const [manualText, setManualText] = useState("");
  const [messages, setMessages] = useState<{ id: string; caseId: string; senderRole: "attorney" | "applicant"; senderName: string; body: string; createdAt: number }[]>([]);
  const [draftReviews, setDraftReviews] = useState<{ id: string; targetType: string; targetId: string; status: string; note: string; attorneyName: string; createdAt: number }[]>([]);
  const [assignedAttorney, setAssignedAttorney] = useState<{ name: string; email: string } | null>(null);
  const [messageDraft, setMessageDraft] = useState("");
  const [sendingMessage, setSendingMessage] = useState(false);
  const [messageError, setMessageError] = useState("");
  const [loadingMessages, setLoadingMessages] = useState(false);
  const messageRead = useRef(0);
  const [aiPrompt, setAiPrompt] = useState("");
  const [aiResponse, setAiResponse] = useState("");
  const [dismissedNotifs, setDismissedNotifs] = useState<string[]>([]);
  const [caseLoaded, setCaseLoaded] = useState(!user || forceSample);
  const [hasPersonalSnapshot, setHasPersonalSnapshot] = useState(false);
  const [remoteConflict, setRemoteConflict] = useState<{ state: CaseState; revision: number } | null>(null);
  const stateRef = useRef(state);
  const serverRevision = useRef(0);
  const dirty = useRef(false);
  const changeVersion = useRef(0);
  const saving = useRef(false);
  const loaded = useRef(!user || forceSample);
  const fileInput = useRef<HTMLInputElement>(null);
  const folderInput = useRef<HTMLInputElement>(null);
  const replacementId = useRef<string | null>(null);
  const failedFiles = useRef<File[]>([]);
  const failedUploadContext = useRef("");
  const personalSnapshot = useRef<CaseState | null>(null);
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);
  const page = evidenceSetup ? "evidence" : routePage ?? normalizeWorkspacePage(state.lastPage);
  const hasSetupEvidence = state.documents.some(document => !document.sample) || (state.folders ?? []).some(folder => folder.origin === "external" && connectedLocations.some(location => location.id === folder.connectionId && location.caseId === state.id && location.evidenceFolderId === folder.id));

  useEffect(() => {
    try { setSidebarCollapsed(window.localStorage.getItem("harness-law:sidebar-collapsed") === "1"); } catch { /* Keep navigation usable when browser storage is unavailable. */ }
  }, []);
  useEffect(() => {
    failedFiles.current = []; failedUploadContext.current = "";
    failedFolderId.current = null; failedReplacementId.current = null; failedDirectory.current = false; failedStripDirectoryRoot.current = false; deviceLocationRef.current = null;
    setUploadError(""); setUploadNotice("");
  }, [state.id, state.mode, user?.userId]);
  function toggleSidebar() {
    const next = !sidebarCollapsed;
    setSidebarCollapsed(next);
    try { window.localStorage.setItem("harness-law:sidebar-collapsed", next ? "1" : "0"); } catch { /* The toggle still works for this session. */ }
  }

  const notify = useCallback((message: string) => setToast(message), []);
  const [harnessRequests, setHarnessRequests] = useState(0);
  useEffect(() => { if (!toast) return; const timer = setTimeout(() => setToast(""), 5500); return () => clearTimeout(timer); }, [toast]);
  useEffect(() => () => timers.current.forEach(clearTimeout), []);
  useEffect(() => {
    if (!user || forceSample) return;
    let active = true;
    fetch("/api/case", { credentials: "same-origin", headers: { "X-Harness-Account": user.userId } }).then(async response => {
      if (!response.ok) throw new Error(response.status === 401 ? "Your session has expired. Sign in again to recover your saved case." : "We could not load your case. Try again before making changes.");
      const result = await response.json() as { state: CaseState; revision: number };
      if (!active) return;
      serverRevision.current = result.revision;
      const caseInitialPage = initialPage === "account" ? undefined : initialPage;
      const openedState = evidenceSetup || caseInitialPage ? { ...result.state, lastPage: caseInitialPage || "evidence" } : showOverview ? { ...result.state, lastPage: "dashboard" } : result.state;
      stateRef.current = openedState;
      setState(openedState);
      loaded.current = true;
      setCaseLoaded(true);
      setSaveStatus("saved");
    }).catch(error => { if (active) { setSaveStatus("error"); setSaveMessage(error.message); } });
    return () => { active = false; };
  }, [user, forceSample, showOverview, evidenceSetup, initialPage]);

  const persist = useCallback(async () => {
    if (!user || forceSample || !loaded.current || saving.current || !dirty.current || stateRef.current.mode === "sample") return;
    saving.current = true;
    const version = changeVersion.current;
    const snapshot = { ...stateRef.current, revision: serverRevision.current };
    setSaveStatus("saving");
    try {
      const response = await fetch("/api/case", { method: "PUT", headers: { "Content-Type": "application/json", "X-Harness-Account": user.userId }, credentials: "same-origin", body: JSON.stringify({ state: snapshot, expectedRevision: serverRevision.current }) });
      const result = await response.json() as { state: CaseState; revision: number; error?: string };
      if (response.status === 409) { setRemoteConflict({ state: result.state, revision: result.revision }); setSaveStatus("conflict"); setSaveMessage("This case changed in another window. Your local changes are still here. Choose which version to keep."); return; }
      if (!response.ok) throw new Error(response.status === 401 ? "Your session expired. Your edits are still in this window. Sign in again, then retry." : result.error || "Your changes could not be saved. Check your connection and retry.");
      serverRevision.current = result.revision;
      // Consent belongs to the account. Adopt the server's permission without
      // replacing edits made while this case save was in flight.
      stateRef.current = { ...stateRef.current, revision: result.revision, consent: result.state.consent };
      setState(stateRef.current);
      if (version === changeVersion.current) { dirty.current = false; setSaveStatus("saved"); setSaveMessage(""); } else { setSaveStatus("saving"); setSavePulse(value => value + 1); }
    } catch (error) { setSaveStatus("error"); setSaveMessage(error instanceof Error ? error.message : "Save failed. Your local changes are preserved."); }
    finally { saving.current = false; }
  }, [user, forceSample]);

  useEffect(() => {
    if (!user || !loaded.current || !dirty.current || uploading || deleting || saveStatus === "conflict" || saveStatus === "error") return;
    const timer = setTimeout(() => { void persist(); }, 900);
    return () => clearTimeout(timer);
  }, [state, saveStatus, savePulse, persist, user, uploading, deleting]);
  useEffect(() => {
    const handler = (event: BeforeUnloadEvent) => { if (dirty.current && stateRef.current.mode === "personal") { event.preventDefault(); event.returnValue = ""; } };
    window.addEventListener("beforeunload", handler);
    return () => window.removeEventListener("beforeunload", handler);
  }, []);

  const dispatch = useCallback((action: Action) => {
    if (finishingSetupRef.current) return;
    if (user && !loaded.current) { notify("Load your saved case before making changes."); return; }
    if (deletingRef.current && action.type !== "navigate") { notify("Wait for the evidence update to finish before editing your case."); return; }
    if (action.type === "remove_document" && uploadInFlight.current) { notify("Finish the current upload before removing a source."); return; }
    try {
      const next = applyAction(stateRef.current, action);
      stateRef.current = next;
      setState(next);
      dirty.current = next.mode === "personal";
      changeVersion.current++;
      if (user && next.mode === "personal" && saveStatus !== "conflict") setSaveStatus("saving");
    } catch (error) { notify(error instanceof Error ? error.message : "This change is not available."); }
  }, [notify, saveStatus, user]);
  useEffect(() => {
    if (evidenceSetup) return;
    const restore = () => {
      if (window.location.pathname !== "/workspace") return;
      const url = new URL(window.location.href);
      const sampleRoute = url.searchParams.get("sample") === "1";
      if (user && sampleRoute !== forceSample) { window.location.reload(); return; }
      const next = normalizeWorkspacePage(url.searchParams.get("view") ?? stateRef.current.lastPage);
      if (url.searchParams.get("view") === "forms") { url.searchParams.set("view", "review"); window.history.replaceState(window.history.state, "", url.pathname + url.search); }
      routePageRef.current = next; setRoutePage(next);
      setEvidenceFilter(evidenceFilterFromSearch(url.search));
      if (next === "evidence") setEvidenceNavigationKey(value => value + 1);
      setParentPage(criterionParent(url.search)); setMobileOpen(false); setModal(null);
    };
    if (caseLoaded) {
      const url = new URL(window.location.href);
      if (!url.searchParams.has("view")) window.history.replaceState(window.history.state, "", workspaceHref(routePageRef.current ?? stateRef.current.lastPage, forceSample || !user));
      restore();
    }
    window.addEventListener("popstate", restore);
    return () => window.removeEventListener("popstate", restore);
  }, [caseLoaded, evidenceSetup, forceSample, user]);

  function navigate(destination: string, evidenceCriterion?: string) {
    const next = normalizeWorkspacePage(destination);
    if (next !== "account" && accountExitHref) { window.location.assign(accountExitHref); return; }
    if (evidenceSetup) { window.location.assign(workspaceHref(next, stateRef.current.mode === "sample")); return; }
    const from = next.startsWith("criterion:") ? (page.startsWith("criterion:") ? parentPage : page) : undefined;
    const href = workspaceHref(next, stateRef.current.mode === "sample", from, evidenceCriterion);
    if (window.location.pathname + window.location.search !== href) window.history.pushState(window.history.state, "", href);
    if (next === "draft" && page !== "draft") draftReturnPage.current = page;
    routePageRef.current = next; setRoutePage(next); setParentPage(from ?? "criteria");
    if (next === "evidence") {
      setEvidenceFilter(evidenceFilterFromSearch(new URL(href, window.location.origin).search));
      setEvidenceNavigationKey(value => value + 1);
    }
    if (next !== "account") { const snapshot = { ...stateRef.current, lastPage: next }; stateRef.current = snapshot; setState(snapshot); }
    setMobileOpen(false); setModal(null);
    window.scrollTo({ top: 0, behavior: "instant" });
    requestAnimationFrame(() => document.getElementById("main-content")?.focus({ preventScroll: true }));
  }
  function downloadText(text: string, name: string, type = "text/plain;charset=utf-8") { const url = URL.createObjectURL(new Blob([text], { type })); const anchor = document.createElement("a"); anchor.href = url; anchor.download = name; anchor.click(); setTimeout(() => URL.revokeObjectURL(url), 1000); }
  function downloadLocal() { downloadText(JSON.stringify(stateRef.current, null, 2), "harness-law-local-recovery.json", "application/json"); notify("Your local case copy has been downloaded."); }

  function exploreSample() {
    if (uploadInFlight.current) { notify("Finish the current upload before switching cases."); return; }
    if (dirty.current || saving.current) { notify("Finish saving your case before switching workspaces."); return; }
    window.location.assign(workspaceHref("dashboard", state.mode !== "sample"));
  }
  function resetCase() {
    if (forceSample) { window.location.assign('/workspace'); return; }
    if (uploadInFlight.current) { notify("Finish the current upload before creating another case."); return; }
    failedFiles.current = []; failedReplacementId.current = null; setUploadError("");
    const next = createEmptyCase();
    // A new case keeps the account's existing choice; saving confirms it with
    // the server, including a withdrawal made in another session.
    next.consent = stateRef.current.mode === "personal" && stateRef.current.consent;
    if (user) next.profile.email = user.email;
    next.onboarding = { version: 1, step: 1 };
    routePageRef.current = "dashboard"; setRoutePage("dashboard");
    window.history.replaceState(window.history.state, "", workspaceHref("dashboard", !user));
    stateRef.current = next; setState(next); personalSnapshot.current = null; setHasPersonalSnapshot(false); dirty.current = true; changeVersion.current++; setSaveStatus(user ? "saving" : "sample"); setModal(null); notify("Your new personal workspace is ready.");
  }
  function startRun(criterion: string) {
    const blockers = runBlockers(stateRef.current, criterion);
    if (blockers.length) { notify(blockers[0]); return; }
    dispatch({ type: "start_run", criterion });
    const generation = stateRef.current.runs[criterion].generation;
    timers.current.push(setTimeout(() => { dispatch({ type: "finish_run", criterion, generation }); notify("Sample run completed. Evidence support and human review are separate checks."); }, 1800));
  }
  function requestUpload(sourceId: string | null = null, folderId: string | null = null, kind: "files" | "folder" = "files") {
    if (finishingSetupRef.current || uploadInFlight.current) { notify("Wait for the current upload batch to finish."); return; }
    if (!user) { notify("Sign in and start a personal case to upload private documents. Sample files are fictional."); return; }
    if (state.mode === "sample") { notify("Return to your personal case before uploading a document."); return; }
    if (!state.consent) { navigate("settings"); return; }
    replacementId.current = sourceId; uploadFolderId.current = folderId;
    if (kind === "folder") { if (folderInput.current) { folderInput.current.value = ""; folderInput.current.click(); } return; }
    if (fileInput.current) { fileInput.current.multiple = !sourceId; fileInput.current.click(); }
  }
  function evidenceFailure(error: unknown) {
    if (error instanceof EvidenceRequestError && error.status === 409 && error.state && error.revision !== undefined) {
      setRemoteConflict({ state: error.state, revision: error.revision }); setSaveStatus("conflict");
      setSaveMessage("Your case changed during the evidence update. Compare the saved version before retrying.");
    }
    return error instanceof Error ? error.message : "The file could not be saved. Retry this file.";
  }
  async function retainFile(file: File, folderId: string | null = null, replacementSourceId: string | null = null): Promise<Evidence> {
    if (!user || stateRef.current.mode !== "personal" || !loaded.current) throw new Error("Open your signed-in personal case to upload files.");
    if (!stateRef.current.consent) throw new Error("Enable uploads in Workspace settings before adding evidence.");
    if (saving.current) throw new Error("Wait for your current changes to finish saving, then try again.");
    if (dirty.current) { await persist(); if (dirty.current) throw new Error("Save your current case changes successfully before uploading."); }
    const base = { ...stateRef.current, revision: serverRevision.current };
    const localVersion = changeVersion.current;
    const result = await uploadEvidenceFile(file, user.userId, base, folderId, replacementSourceId);
    if (stateRef.current.id !== base.id || stateRef.current.mode !== "personal") throw new Error("The case changed. Your upload stays with its original case.");
    if (changeVersion.current !== localVersion && (result.replayed || result.revision !== base.revision + 1)) {
      throw new EvidenceRequestError("A newer case version was saved. Compare it before continuing.", 409, result.state, result.revision);
    }
    const changed = changeVersion.current !== localVersion;
    const next = changed ? { ...applyAction(stateRef.current, { type: "complete_upload", caseId: base.id, document: result.document, replacementSourceId }), revision: result.revision } : result.state;
    serverRevision.current = result.revision; stateRef.current = next; setState(next);
    dirty.current = changed; setSaveStatus(changed ? "saving" : "saved");
    return next.documents.find(document => document.objectId === result.document.objectId) ?? result.document;
  }

  /** Direct browser -> S3 upload (up to 100 MB). Results can arrive in any order: the server attaches each file
   * on top of the latest case revision, so the highest revision seen holds every file saved so far. */
  async function retainFileDirect(file: File, folderId: string | null, onProgress: (fraction: number) => void): Promise<void> {
    if (!user || stateRef.current.mode !== "personal" || !loaded.current) throw new Error("Open your signed-in personal case to upload files.");
    const caseId = stateRef.current.id;
    const result = await uploadEvidenceFileDirect(file, user.userId, caseId, folderId, onProgress);
    if (stateRef.current.id !== caseId || stateRef.current.mode !== "personal") throw new Error("The case changed. Your upload stays with its original case.");
    if (result.revision <= serverRevision.current && stateRef.current.documents.some(document => document.objectId === result.document.objectId)) return;
    const next = dirty.current || result.revision <= serverRevision.current
      ? { ...applyAction(stateRef.current, { type: "complete_upload", caseId, document: result.document, replacementSourceId: null }), revision: Math.max(result.revision, serverRevision.current) }
      : result.state;
    serverRevision.current = Math.max(result.revision, serverRevision.current); stateRef.current = next; setState(next);
    if (!dirty.current) setSaveStatus("saved");
  }

  async function uploadFiles(files: File[], replacementSourceId: string | null = null, folderId: string | null = null, directory = false, strict = false, stripDirectoryRoot = false) {
    if (!files.length) { if (strict) throw new Error("Choose at least one file."); return; }
    if (finishingSetupRef.current || uploadInFlight.current) { if (strict) throw new Error("Wait for the current evidence update to finish."); notify("Wait for the current evidence update to finish."); return; }
    if (!user || stateRef.current.mode === "sample") { if (strict) throw new Error("Private uploads require a signed-in personal case."); notify("Private uploads require a signed-in personal case."); return; }
    if (!stateRef.current.consent) { if (strict) throw new Error("Enable uploads in Workspace settings before adding evidence."); navigate("settings"); return; }
    if (replacementSourceId && files.length !== 1) { if (strict) throw new Error("Choose exactly one file to replace this source."); setUploadError("Choose exactly one file to replace this source."); return; }
    uploadInFlight.current = true; setUploading(true); setUploadError(""); setUploadNotice("");
    failedFiles.current = []; failedReplacementId.current = replacementSourceId; failedFolderId.current = folderId; failedDirectory.current = directory; failedStripDirectoryRoot.current = stripDirectoryRoot;
    failedUploadContext.current = `${user.userId}:${stateRef.current.id}`;
    let completed = 0;
    try {
      if (saving.current) throw new Error("Wait for your current changes to finish saving, then choose the folder or files again.");
      const plan = planEvidenceUpload(files, stateRef.current.folders ?? [], folderId, stateRef.current.documents.length - (replacementSourceId ? 1 : 0), directory, undefined, stripDirectoryRoot);
      if (plan.skipped.length) setUploadNotice(`Skipped ${plan.skipped.length}: ${plan.skipped.slice(0, 5).join("; ")}${plan.skipped.length > 5 ? "; plus additional unsupported files" : ""}.`);
      if (!plan.entries.length || strict && plan.skipped.length) throw new Error(plan.skipped.length ? `Some selected files cannot be uploaded: ${plan.skipped.slice(0, 3).join("; ")}. Choose supported files up to 100 MB each (20 MB for text files).` : "No supported files were selected.");
      if (plan.folders.length) {
        let next = stateRef.current;
        for (const folder of plan.folders) next = applyAction(next, { type: "folder_create", folder });
        stateRef.current = next; setState(next); dirty.current = true; changeVersion.current++;
      }
      if (dirty.current) { await persist(); if (dirty.current) throw new Error("Your folder structure could not be saved. Resolve the save message, then retry."); }
      const batch = `${++uploadBatch.current}`;
      if (!replacementSourceId) setPendingUploads(plan.entries.map((entry, index) => ({ key: `${batch}:${index}`, name: entry.file.name, folderId: entry.folderId ?? null, bytes: entry.file.size, status: "queued" })));
      let direct = !replacementSourceId;            // new files: straight to S3, 10 at once
      if (direct) {
        const queue = [...plan.entries.entries()], failures: { index: number; error: unknown }[] = [];
        const worker = async () => {
          for (let next = queue.shift(); next && direct; next = queue.shift()) {
            const [index, entry] = next, key = `${batch}:${index}`;
            setPendingUploads(items => items.map(item => item.key === key ? { ...item, status: "uploading", progress: 0 } : item));
            try {
              await retainFileDirect(entry.file, entry.folderId ?? null, fraction => setPendingUploads(items => items.map(item => item.key === key ? { ...item, progress: fraction } : item)));
              completed++; setUploadProgress(`Saved ${completed} of ${plan.entries.length}`);
              setPendingUploads(items => items.filter(item => item.key !== key));
            } catch (error) {
              if (error instanceof DirectUploadUnavailable) { direct = false; queue.unshift(next); return; }
              failures.push({ index, error });
              setPendingUploads(items => items.filter(item => item.key !== key));
            }
          }
        };
        setUploadProgress(`Uploading ${plan.entries.length} ${plan.entries.length === 1 ? "file" : "files"}…`);
        await Promise.all(Array.from({ length: Math.min(10, plan.entries.length) }, worker));   // 10 files at once
        if (failures.length) {
          failedFiles.current.push(...failures.map(item => plan.entries[item.index].file));
          setUploadError(`${failures.length} ${failures.length === 1 ? "file was" : "files were"} not saved: ${evidenceFailure(failures[0].error)}`);
          if (strict) throw failures[0].error;
        }
        if (!direct) plan.entries.splice(0, plan.entries.length, ...queue.map(([, entry]) => entry));   // portal without direct uploads
      }
      if (!direct) for (const [index, entry] of plan.entries.entries()) {
        setUploadProgress(`Uploading ${index + 1} of ${plan.entries.length}: ${entry.file.name}`);
        setPendingUploads(items => items.map(item => item.name === entry.file.name && item.status === "queued" ? { ...item, status: "uploading" } : item));
        try { await retainFile(entry.file, entry.folderId, replacementSourceId); completed++; setPendingUploads(items => items.filter(item => !(item.name === entry.file.name && item.status === "uploading"))); }
        catch (error) { failedFiles.current.push(...plan.entries.slice(index).map(item => item.file)); setUploadError(evidenceFailure(error)); if (strict) throw error; break; }
      }
      if (completed) notify(`${completed} ${completed === 1 ? "file saved" : "files saved"} to Evidence${directory ? " with their folder structure" : ""}.`);
    } catch (error) { if (!failedFiles.current.length) failedFiles.current = files; setUploadError(evidenceFailure(error)); if (strict) throw new Error(`${completed ? `${completed} files saved. ` : ""}${evidenceFailure(error)} Your selected files are kept for retry.`); }
    finally { uploadInFlight.current = false; setUploading(false); setUploadProgress(""); setPendingUploads([]); if (fileInput.current) fileInput.current.value = ""; if (folderInput.current) folderInput.current.value = ""; }
  }
  function retryUpload() {
    if (failedUploadContext.current !== `${user?.userId}:${stateRef.current.id}` || stateRef.current.mode !== "personal") {
      failedFiles.current = []; setUploadError(""); notify("The upload belonged to another case. Choose files again in this case."); return;
    }
    void uploadFiles([...failedFiles.current], failedReplacementId.current, failedFolderId.current, failedDirectory.current, false, failedStripDirectoryRoot.current);
  }
  async function beforeEvidenceMutation(completingSetup = false) {
    if (finishingSetupRef.current && !completingSetup) throw new Error("Wait for setup to finish.");
    if (!user || !loaded.current || stateRef.current.mode !== "personal") throw new Error("Open your personal case first.");
    if (uploadInFlight.current || saving.current) throw new Error("Wait for the current save or upload to finish.");
    if (saveStatus === "conflict" || saveStatus === "error") throw new Error("Resolve the save message before continuing.");
    if (dirty.current) { await persist(); if (dirty.current) throw new Error("Your changes could not be saved. Please retry."); }
  }
  async function runEvidenceMutation(operation: (base: CaseState) => Promise<{ state: CaseState; revision: number }>) {
    await beforeEvidenceMutation();
    uploadInFlight.current = true; deletingRef.current = true; setDeleting(true);
    const base = { ...stateRef.current, revision: serverRevision.current };
    const version = changeVersion.current;
    try {
      const result = await operation(base);
      if (stateRef.current.id !== base.id || stateRef.current.mode !== "personal") throw new Error("Your case changed. Reload to see the saved update.");
      const changed = changeVersion.current !== version;
      const next = changed ? { ...result.state, lastPage: stateRef.current.lastPage } : result.state;
      serverRevision.current = result.revision; stateRef.current = next; setState(next); dirty.current = changed;
      setSaveStatus(changed ? "saving" : "saved"); setSaveMessage("");
    } catch (error) { evidenceFailure(error); throw error; }
    finally { uploadInFlight.current = false; deletingRef.current = false; setDeleting(false); }
  }
  async function updateStorageConsent(action: "accept" | "withdraw") {
    if (privacyBusy || (action === "accept" && !privacyChecked)) return;
    setPrivacyBusy(true); setPrivacyError(""); setPrivacyMessage("");
    try {
      await runEvidenceMutation(async base => {
        const response = await fetch("/api/account/consent", {
          method: "POST", credentials: "same-origin", signal: AbortSignal.timeout(30000),
          headers: { "Content-Type": "application/json", "X-Harness-Account": user!.userId },
          body: JSON.stringify({ action, accepted: action === "accept" && privacyChecked, version: STORAGE_CONSENT_VERSION }),
        });
        const result = await response.json() as { error?: string; state?: CaseState; revision?: number };
        if (!response.ok) throw new Error(result.error || "Your privacy preference could not be saved. Please try again.");
        if (!result.state || result.revision === undefined) throw new Error("Reload your workspace to confirm your saved privacy preference.");
        if (result.state.id !== base.id) throw new EvidenceRequestError("Your case changed in another window. Review the saved version before continuing.", 409, result.state, result.revision);
        return { state: result.state, revision: result.revision };
      });
      setPrivacyChecked(false);
      setPrivacyMessage(action === "accept" ? "Upload permission saved for your account." : "New uploads and imports are paused. Your existing files have not been deleted.");
    } catch (error) { setPrivacyError(error instanceof Error ? error.message : "Your privacy preference could not be saved. Please try again."); }
    finally { setPrivacyBusy(false); }
  }
  async function addDeviceLocation(name: string, files: File[], directory: boolean) {
    await beforeEvidenceMutation();
    if (!user) throw new Error("Sign in to upload evidence.");
    if (!stateRef.current.consent) throw new Error("Enable uploads in Workspace settings before adding evidence.");
    if (!files.length) throw new Error("Choose at least one file.");
    const previous = deviceLocationRef.current;
    const resume = previous?.accountId === user.userId && previous.caseId === stateRef.current.id && previous.name === name.trim() && previous.directory === directory && sameUploadSelection(files, previous.selection) && stateRef.current.folders?.some(folder => folder.id === previous.folderId);
    const remaining = resume ? previous.pending : files;
    // Check the entire destination/tree before persisting anything. Confirmed
    // files are omitted on retry; uncertain attempts keep their File identity.
    const plan = planNamedEvidenceUpload(remaining, stateRef.current.folders ?? [], stateRef.current.documents.length, name, directory, resume ? previous.folderId : null);
    const attempt = { name: plan.folder.name, folderId: plan.folder.id, caseId: stateRef.current.id, accountId: user.userId, directory, selection: files, pending: remaining };
    deviceLocationRef.current = attempt;
    if (plan.folders.length) {
      let next = stateRef.current;
      for (const folder of plan.folders) next = applyAction(next, { type: "folder_create", folder });
      stateRef.current = next; setState(next); dirty.current = true; changeVersion.current++;
      await persist();
      if (dirty.current) throw new Error("The folder could not be saved. Resolve the save message before uploading.");
    }
    try {
      await uploadFiles(remaining, null, plan.folder.id, directory, true, directory);
      deviceLocationRef.current = null;
    } catch (error) {
      attempt.pending = failedUploadContext.current === `${user.userId}:${attempt.caseId}` && failedFolderId.current === attempt.folderId && failedFiles.current.length ? [...failedFiles.current] : remaining;
      throw error;
    }
  }
  async function renameEvidence(document: Evidence, name: string) {
    if (!user || !document.objectId) throw new Error("Personal saved files can be renamed.");
    await runEvidenceMutation(base => renameEvidenceItem(document.objectId!, name, user.userId, base));
    notify("File name updated. Source links are preserved.");
  }
  async function createHarnessDocument(folder: EvidenceFolder) {
    if (!user || stateRef.current.mode === "sample") return;
    const folders = stateRef.current.folders ?? [];
    // the folder and every folder inside it (a folder upload keeps its sub-folders)
    const folderIds = folders.filter(item => folderTrail(folders, item.id).some(parent => parent.id === folder.id)).map(item => item.id).slice(0, 50);
    // No questions: the applicant is the workspace's own profile (may be empty; the document adapts).
    const name = (stateRef.current.profile.fullName || "").trim();
    try {
      const response = await fetch("/api/evidence/harness-documents", { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json", "X-Harness-Account": user.userId }, body: JSON.stringify({ caseId: stateRef.current.id, folderId: folder.id, folderIds, folderName: folder.name, beneficiary: name }) });
      const body = await response.json().catch(() => ({})) as { error?: string };
      if (!response.ok) throw new Error(body.error || "The Harness document could not be requested.");
      setHarnessRequests(count => count + 1);
      notify("Harness is sorting this folder's evidence by EB-1A criterion. The document appears under Harness document shortly.");
      navigate("harness");
    } catch (failure) { notify(failure instanceof Error ? failure.message : "The Harness document could not be requested."); }
  }

  async function renameFolder(folderId: string, name: string) {
    const folder = stateRef.current.folders?.find(item => item.id === folderId);
    if (!folder?.connectionId || !user) { dispatch({ type: "folder_rename", folderId, name }); return; }
    await runEvidenceMutation(async base => {
      const response = await fetch("/api/drives", { method: "PATCH", credentials: "same-origin", headers: { "Content-Type": "application/json", "X-Harness-Account": user.userId }, body: JSON.stringify({ id: folder.connectionId, displayName: name, caseId: base.id, expectedRevision: base.revision }) });
      const result = await response.json() as { state: CaseState; revision: number; error?: string };
      if (response.status === 404) {
        const next = applyAction(base, { type: "folder_rename", folderId, name });
        next.folders = next.folders?.map(item => item.id === folderId ? { ...item, connectionId: undefined } : item);
        const saved = await fetch("/api/case", { method: "PUT", credentials: "same-origin", headers: { "Content-Type": "application/json", "X-Harness-Account": user.userId }, body: JSON.stringify({ state: next, expectedRevision: base.revision }) });
        const data = await saved.json() as { state: CaseState; revision: number; error?: string };
        if (!saved.ok) throw new EvidenceRequestError(data.error || "The folder could not be renamed.", saved.status, data.state, data.revision);
        return data;
      }
      if (!response.ok) throw new EvidenceRequestError(result.error || "The folder could not be renamed.", response.status, result.state, result.revision);
      return result;
    });
  }
  async function finishEvidenceSetup(choice: "continue" | "skip") {
    if (finishingSetupRef.current) return;
    finishingSetupRef.current = true;
    setFinishingSetup(true);
    try {
      await beforeEvidenceMutation(true);
      uploadInFlight.current = true; deletingRef.current = true;
      const response = await fetch("/api/onboarding/evidence", { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json", "X-Harness-Account": user!.userId }, body: JSON.stringify({ choice }) });
      const result = await response.json() as { redirectTo?: string; error?: string };
      if (!response.ok) throw new Error(result.error || "Your progress could not be saved. Try again.");
      window.location.assign(result.redirectTo || "/workspace?view=overview");
    } catch (error) { notify(error instanceof Error ? error.message : "Please try again."); uploadInFlight.current = false; deletingRef.current = false; finishingSetupRef.current = false; setFinishingSetup(false); }
  }
  async function deleteEvidence(target: { kind: "file" | "folder"; id: string }) {
    if (uploadInFlight.current) throw new Error("Wait for the current evidence update to finish.");
    if (stateRef.current.mode === "sample") {
      dispatch({ type: "delete_evidence", target });
      notify("Deleted from this fictional sample session."); return;
    }
    if (!user || !loaded.current) throw new Error("Sign in and load your personal case before deleting evidence.");
    if (saving.current || saveStatus === "conflict" || saveStatus === "error") throw new Error("Finish saving or resolve the workspace message before deleting evidence.");
    uploadInFlight.current = true; deletingRef.current = true; setDeleting(true);
    try {
      if (dirty.current) { await persist(); if (dirty.current) throw new Error("Save your changes successfully before deleting evidence."); }
      const base = { ...stateRef.current, revision: serverRevision.current };
      const localVersion = changeVersion.current;
      if (target.kind === "folder") {
        const linked = (base.folders ?? []).filter(folder => folder.connectionId && folderTrail(base.folders ?? [], folder.id).some(parent => parent.id === target.id));
        for (const folder of linked) {
          const response = await fetch(`/api/drives?id=${encodeURIComponent(folder.connectionId!)}`, { method: "DELETE", credentials: "same-origin", headers: { "X-Harness-Account": user.userId } });
          if (!response.ok && response.status !== 404) throw new Error("This cloud location could not be disconnected. Please retry before deleting its copies.");
        }
      }
      const result = await deleteEvidenceItem(target, user.userId, base);
      if (stateRef.current.id !== base.id || stateRef.current.mode !== "personal") throw new Error("Your case changed. Refresh to see the saved deletion.");
      // Only navigation can change locally while deletion is in flight.
      const changed = changeVersion.current !== localVersion;
      const next = changed ? { ...result.state, lastPage: stateRef.current.lastPage } : result.state;
      serverRevision.current = result.revision; stateRef.current = next; setState(next); dirty.current = changed;
      setSaveStatus(changed ? "saving" : "saved"); setSaveMessage("");
      notify(result.cleanupPending ? "Removed from Evidence. Private storage cleanup will retry when you reopen the workspace." : target.kind === "folder" ? "Folder and its contents deleted." : "File deleted from Evidence and private storage.");
    } catch (error) { evidenceFailure(error); throw error; }
    finally { uploadInFlight.current = false; deletingRef.current = false; setDeleting(false); }
  }
  async function downloadEvidence(document: Evidence) {
    try {
      const file = await readEvidenceFile(document, user?.userId ?? null, stateRef.current.id);
      const url = URL.createObjectURL(file); const link = window.document.createElement("a"); link.href = url; link.download = file.name; link.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (error) { notify(evidenceFailure(error)); }
  }
  function downloadDraft() {
    const gaps = getBlockers(state);
    const claims = state.composition?.claims || state.criteria.flatMap(id => currentResult(state, id)?.claims || []);
    const text = ["HARNESS LAW — WORKING DRAFT", "NOT FOR FILING · Preparation only", state.mode === "sample" ? "FICTIONAL SAMPLE CASE — all names and documents are illustrative." : "Personal applicant preparation", `Case: ${state.name}`, `Composition: ${state.composition ? `version ${state.composition.version}${state.composition.stale ? " (out of date)" : ""}` : "Not yet assembled"}`, `Exported: ${new Date().toISOString()}`, "", "OPEN ITEMS", ...gaps.map(g => `• ${g.title}: ${g.detail}`), "", "APPLICANT", state.profile.fullName || "[Full name missing]", state.professional.field || "[Professional field missing]", ...(state.professional.intendedWork.trim() ? [state.professional.intendedWork] : []), "", "DRAFT SECTIONS", ...claims.flatMap(c => [c.text, `Revision ${c.revision} · support: ${readable(c.supportStatus)} · review: ${readable(c.reviewStatus)}`, ...c.citations.map(citation => { const doc = state.documents.find(d => d.id === citation.sourceId); return `Source: ${doc?.name || citation.sourceId}, version ${citation.sourceVersion}, exhibit ${doc?.exhibit || "unassigned"}, page ${citation.page}\nQuoted passage: ${citation.quote}`; }), c.citations.length ? "" : "[Evidence missing]\n"]), claims.length ? "" : "[No draft paragraphs yet]", "EXHIBIT INDEX — working references, no final pagination", ...state.documents.map(d => `${d.exhibit} · ${d.name} · version ${d.version} · ${readable(d.status)}`), "", "Official form templates, final exhibit pagination, immutable package approval, and finalization are unavailable."].join("\n");
    downloadText(text, `harness-law-working-draft-v${state.composition?.version || 0}.txt`); notify("Working draft downloaded with source references and open items.");
  }
  const openSource = (citation: Claim["citations"][number], claim: string) => setModal({ kind: "source", citation, claim });
  const progress = getWorkspaceProgress(state);
  const isSample = state.mode === "sample";
  const controlsDisabled = !caseLoaded || uploading || deleting || finishingSetup || saveStatus === "saving" || saveStatus === "conflict" || saveStatus === "error";

  const setupFocus = !state.intake && state.onboarding?.completedAt ? getOnboardingNextStep(state.onboarding.goal) : null;
  const firstName = state.profile.preferredName || state.profile.fullName.split(" ")[0] || user?.displayName.split(" ")[0] || "there";
  const criterionId = page.startsWith("criterion:") ? page.split(":")[1] : null;
  const activeCriterion = CRITERIA.find(c => c.id === criterionId);
  const pageTitle = activeCriterion ? criterionDisplayName(activeCriterion.id) : page === "composition" ? "Case draft" : NAV.find(n => n.id === page)?.label || (page === "account" ? "Account & security" : page === "settings" ? "Workspace settings" : "Help & guidance");

  const refreshMessages = useCallback(async () => {
    if (!user || forceSample || isSample) return;
    const read = ++messageRead.current;
    setLoadingMessages(true);
    setMessageError("");
    try {
      const res = await fetch("/api/case/messages", { cache: "no-store", headers: { "X-Harness-Account": user.userId } });
      if (!res.ok) throw new Error("Could not load the conversation. Use Refresh to try again.");
      const payload = await res.json() as { messages?: typeof messages; assignedAttorney?: typeof assignedAttorney; draftReviews?: typeof draftReviews };
      if (read !== messageRead.current) return;
      setMessages(payload.messages ?? []);
      setAssignedAttorney(payload.assignedAttorney ?? null);
      setDraftReviews(payload.draftReviews ?? []);
    } catch {
      if (read === messageRead.current) setMessageError("Could not load the conversation. Use Refresh to try again.");
    } finally {
      if (read === messageRead.current) setLoadingMessages(false);
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.userId, forceSample, isSample]);

  useEffect(() => {
    setMessages([]);
    setDraftReviews([]);
    setAssignedAttorney(null);
    setLoadingMessages(false);
    void refreshMessages();
    return () => { messageRead.current++; };
  }, [refreshMessages]);

  async function sendApplicantMessage() {
    if (!user || isSample || !messageDraft.trim() || sendingMessage) return;
    setSendingMessage(true);
    setMessageError("");
    try {
      const res = await fetch("/api/case/messages", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Harness-Account": user.userId },
        body: JSON.stringify({ body: messageDraft }),
      });
      const json = await res.json() as { messages?: typeof messages; assignedAttorney?: typeof assignedAttorney; error?: string };
      if (!res.ok) throw new Error(json.error || "Could not send message.");
      messageRead.current++;
      setLoadingMessages(false);
      setMessages(json.messages ?? []);
      setAssignedAttorney(json.assignedAttorney ?? null);
      setMessageDraft(current => current === messageDraft ? "" : current);
      notify("Message sent.");
    } catch (err) {
      setMessageError(err instanceof Error ? err.message : "Could not send message.");
    } finally {
      setSendingMessage(false);
    }
  }

  function runWorkspaceAssistant(prompt: string) {
    const clean = prompt.trim() || "Summarize my EB-1A preparation status";
    const gaps = getBlockers(state);
    const readyCount = state.criteria.filter(id => criterionReady(state, id)).length;
    const unresolvedFacts = state.facts.filter(f => f.status === "unresolved" || f.status === "issue");
    const lines = [
      `EB-1A Workspace Assistant (Advisory Only)`,
      `Query: ${clean}`,
      ``,
      `Case Snapshot (${state.name || "My EB-1A preparation"}):`,
      `• Profile: ${state.profile.confirmed ? "Confirmed" : "Needs confirmation"}`,
      `• Criteria selected: ${state.criteria.length}/10 (${readyCount} ready; USCIS requires at least 3 regulatory criteria + Final Merits Determination)`,
      `• Evidence files uploaded: ${state.documents.length}`,
      `• Open fact checks: ${unresolvedFacts.length}`,
      ``,
      gaps.length
        ? `Recommended Next Actions:\n${gaps.slice(0, 5).map((g, i) => `${i + 1}. ${g.title} — ${g.detail}`).join("\n")}`
        : `All core preparation items look complete. Proceed to Review & download or coordinate with your assigned attorney.`,
    ];
    setAiResponse(lines.join("\n"));
  }

  const notificationItems = [
    ...messages
      .filter(m => m.senderRole === "attorney")
      .slice(-5)
      .reverse()
      .map(m => ({
        id: `msg-${m.id}`,
        tone: "amber" as const,
        title: `Message from ${m.senderName}`,
        detail: m.body,
        actionLabel: "Open Messages",
        page: "messages",
      })),
    ...state.facts
      .filter(f => f.status === "unresolved" || f.status === "issue")
      .map(f => ({
        id: `fact-${f.id}`,
        tone: "amber" as const,
        title: `Fact needs confirmation: ${f.label}`,
        detail: f.reason || "Compare against your uploaded source document.",
        actionLabel: "Review evidence",
        page: "evidence",
      })),
    ...state.documents
      .filter(d => d.status === "needs_attention")
      .map(d => ({
        id: `doc-${d.id}`,
        tone: "amber" as const,
        title: `Document needs attention: ${d.name}`,
        detail: d.issue || "Review or replace this file in your Evidence library.",
        actionLabel: "Open Evidence library",
        page: "evidence",
      })),
    ...(state.activities || []).slice(0, 5).map(a => ({
      id: `act-${a.id}`,
      tone: "gray" as const,
      title: a.title,
      detail: `${a.detail} (${dateLabel(a.at)})`,
      actionLabel: "View Overview",
      page: "dashboard",
    })),
  ].filter(item => !dismissedNotifs.includes(item.id));

  function selectedSectionRow(id: string) {
    const result = currentResult(state, id);
    const sources = state.documents.filter(document => document.associations.some(association => association.criterion === id && association.status === "confirmed")).length;
    const ready = criterionReady(state, id);
    const status = result?.stale ? "Update needed" : ready ? "Evidence and review complete" : result ? "Review needed" : "Not started";
    return <button key={id} className={`overview-section-row ${progress.actions[0]?.page === `criterion:${id}` ? "is-next" : ""}`} onClick={() => navigate(`criterion:${id}`)} aria-label={`${progress.actions[0]?.page === `criterion:${id}` ? "Next step. " : ""}Open ${criterionDisplayName(id)}: ${status}`}><CriterionSymbol id={id} size={22} /><span className="overview-section-name">{progress.actions[0]?.page === `criterion:${id}` && <span className="overview-next-badge">Next step</span>}<strong>{criterionDisplayName(id)}</strong><small>{sources} {sources === 1 ? "source" : "sources"} · {result?.claims.length ? "Draft available" : "No draft yet"}</small></span><span className={`overview-section-status ${ready ? "complete" : result ? "attention" : ""}`}>{status}</span><ChevronRight size={17} aria-hidden="true" /></button>;
  }

  function intakeCard() {
    const intake = state.intake;
    const completed = !!intake && !requiredIntakeError(intake.answers);
    const visa = VISA_OPTIONS.find(option => option.id === intake?.answers.visaType)?.label ?? "Your immigration plans";
    const birthplace = intake?.answers.birthCountry === "OTHER" ? intake.answers.birthCountryOther : countryName(intake?.answers.birthCountry ?? "");
    const citizenships = intake?.answers.citizenships.map(countryName).filter(Boolean).join(", ");
    return <section className="overview-intake" aria-labelledby="overview-intake-title">
      <div className="overview-intake-heading"><span className="overview-intake-symbol" aria-hidden="true"><FolderOpen size={20} /></span><h2 id="overview-intake-title">Your intake</h2><span className={`overview-intake-state ${completed ? "complete" : "pending"}`}>{completed ? intake?.completedAt ? "Intake complete" : "Required details complete" : intake ? "In progress" : "Not started"}</span><a className="overview-intake-edit" href="/onboarding?edit=1"><PencilLine size={16} aria-hidden="true" />{completed ? "Edit intake" : intake ? "Continue intake" : "Start intake"}</a></div>
      {completed ? <dl className="overview-intake-facts"><div><dt>Visa interest</dt><dd>{visa}</dd></div>
        <div><dt>Country of birth</dt><dd>{birthplace || "Not provided"}</dd></div>
        <div><dt>Citizenship</dt><dd>{citizenships || "Not provided"}</dd></div>
      </dl> : <p className="overview-intake-description">{intake ? "Your saved answers are here whenever you’re ready to continue." : "Add your background and immigration plans when you’re ready. You can update them here at any time."}</p>}
      {completed && intake?.answers.visaType !== "eb1a" && <p className="overview-intake-note">Your visa interest is recorded. This workspace provides EB-1A preparation tools.</p>}
    </section>;
  }

  function dashboard() {
    const showIntake = !isSample && caseLoaded;
    const nextAction = progress.actions[0];
    const shortcuts = [
      { page: "profile", title: "Your profile", detail: "Your personal and contact details", icon: UserRound },
      { page: "evidence", title: "Evidence library", detail: "Files, folders and cloud locations", icon: FolderOpen },
      { page: "criteria", title: "EB-1A Guide", detail: "Explore the USCIS criteria", icon: ListChecks },
    ];
    const additionalActions = progress.actions.filter(action => !shortcuts.some(item => item.page === action.page) && !action.page.startsWith("criterion:"));
    return <div className="overview-page">
      <header className="overview-welcome">
        <div><span className="eyebrow">OVERVIEW</span><h1>Welcome back, {firstName}.</h1><p>Let’s take the next step in your preparation.</p></div>
        <span className="overview-case-label">{isSample ? <BookOpen size={15} aria-hidden="true" /> : <LockKeyhole size={15} aria-hidden="true" />}{isSample ? "Fictional sample" : "Personal workspace"}</span>
      </header>

      <div className={`overview-summary ${showIntake ? "has-intake" : ""}`}>
        <section className="overview-progress-summary" aria-label="Preparation progress">
          <h2>Your preparation</h2>
          <dl className="progress-metrics">
            <div><dt>Evidence files</dt><dd>{state.documents.length}</dd></div>
            <div><dt>Sections drafted</dt><dd>{progress.counts.drafted} <small>/ {progress.counts.selected}</small></dd></div>
            <div><dt>Sections reviewed</dt><dd>{progress.counts.reviewed} <small>/ {progress.counts.selected}</small></dd></div>
            <div><dt>Evidence supported</dt><dd>{progress.counts.supported} <small>/ {progress.counts.selected}</small></dd></div>
          </dl>
        </section>
        {showIntake && intakeCard()}
      </div>

      <nav className="overview-shortcuts" aria-label="Your preparation">
        {shortcuts.map(item => {
          const action = progress.actions.find(task => task.page === item.page);
          const isNext = action?.id === nextAction?.id;
          return <button key={item.page} className={isNext ? "is-next" : undefined} onClick={() => navigate(item.page)}><span className={"shortcut-icon " + item.page}><item.icon size={23} aria-hidden="true" /></span><span className="shortcut-copy"><span className="shortcut-title"><strong>{item.title}</strong>{isNext && <span className="overview-next-badge">Next step</span>}</span><small>{action?.description || item.detail}</small></span></button>;
        })}
      </nav>
      {state.criteria.length > 0 && <section className="overview-sections" aria-labelledby="overview-sections-title">
        <div className="section-heading"><div><h2 id="overview-sections-title">Your selected sections</h2><p>Continue your work. Manage your selection in the EB-1A Guide.</p></div></div>
        <div className="panel overview-section-list">{state.criteria.map(selectedSectionRow)}</div>
        <p className="footer-note"><ShieldCheck size={14} />Workspace progress reflects preparation, never the likelihood of approval.</p>
      </section>}

      {(additionalActions.length > 0 || state.activities.length > 0) && <div className={`overview-details ${additionalActions.length && state.activities.length ? "" : "activity-only"}`}>
        {additionalActions.length > 0 && <section className="panel overview-actions" aria-labelledby="overview-actions-title">
          <div className="panel-header"><h2 id="overview-actions-title">Next actions</h2><span className="nav-count">{additionalActions.length}</span></div>
          <div className="task-list">{additionalActions.map(task => <button className="task-row" key={task.title} onClick={() => navigate(task.page)}><span className="overview-task-icon" aria-hidden="true"><ListChecks size={18} /></span><span>{task.id === nextAction?.id && <span className="overview-next-badge">Next step</span>}<strong>{task.title}</strong><small>{task.description}</small></span></button>)}</div>
        </section>}
        {state.activities.length > 0 && <section className="panel overview-activity" aria-labelledby="overview-activity-title">
          <div className="panel-header"><h2 id="overview-activity-title">Recent activity</h2><Clock3 size={18} aria-hidden="true" /></div>
          <div className="activity-list">{state.activities.slice(0, 3).map(activity => <div className="activity-row" key={activity.id}><span className="activity-dot" aria-hidden="true" /><div><strong>{activity.title}</strong><p>{activity.detail}</p><small>{dateLabel(activity.at)}</small></div></div>)}</div>
        </section>}
      </div>}

    </div>;
  }

  function savedWorksheetDetails() {
    const details = legacyApplicantDetails(state).filter(item => item.target === "profile");
    if (!details.length) return null;
    return <details className="legacy-applicant-details"><summary>Previously saved worksheet details</summary><p>Your current profile is used throughout your case. These earlier answers are preserved here if you need them.</p>{details.map(item => <div className="legacy-applicant-row" key={item.key}><div><strong>{item.label}</strong><p>Earlier answer: {item.savedValue}</p><p className="field-help">Current profile: {item.currentValue || "Not provided"}</p></div><button className="button secondary small" disabled={controlsDisabled} onClick={() => { dispatch({ type: "profile", patch: { [item.key]: item.savedValue, confirmed: false } }); notify("Saved answer applied to your profile."); }}>Use earlier answer</button></div>)}</details>;
  }

  function profileScreen() {
    return <>
      <div className="page-heading"><div><span className="eyebrow">01 · YOUR FOUNDATION</span><h1>Your profile</h1><p className="title-subtitle">Your personal details, kept together.</p></div><Pill tone={state.profile.confirmed ? "green" : "amber"}>{state.profile.confirmed ? "Profile confirmed" : "Confirmation needed"}</Pill></div>
      <div className="panel form-section">
        <div className="panel-header"><div><h2>Personal details</h2><p>Your saved contact and identity details are shown below. Update them here when something changes.</p></div></div>
        <div className="panel-body">
          {savedWorksheetDetails()}
          <div className="field-grid">
            <SavedProfileField key={state.id + ":full-name"} label="Full legal name" value={state.profile.fullName} onChange={fullName => dispatch({ type: "profile", patch: { fullName, confirmed: false } })} />
            <Field label="Preferred name" value={state.profile.preferredName} onChange={preferredName => dispatch({ type: "profile", patch: { preferredName } })} />
            <Field label="Email address" type="email" value={state.profile.email} onChange={email => dispatch({ type: "profile", patch: { email, confirmed: false } })} />
            <SavedProfileField key={state.id + ":phone"} label="Phone number (including country code)" type="tel" value={state.profile.phone} onChange={phone => dispatch({ type: "profile", patch: { phone, confirmed: false } })} />
            <Field label="Country of residence" value={state.profile.country} onChange={country => dispatch({ type: "profile", patch: { country, confirmed: false } })} />
            <Field label="Prior names (if applicable)" value={state.profile.priorNames} onChange={priorNames => dispatch({ type: "profile", patch: { priorNames, confirmed: false } })} />
            <Field label="Mailing address" value={state.profile.address} multiline onChange={address => dispatch({ type: "profile", patch: { address, confirmed: false } })} hint="Use the format appropriate for your country, including postal code if applicable." />
          </div>
          <div className="notice info"><Fingerprint size={19} /><p>These details are reused throughout your case. Changes flag dependent drafts for renewed review. Identity documents are optional during preparation.</p></div>
          <button className="button primary" disabled={!state.profile.fullName.trim() || !state.profile.country.trim()} onClick={() => { dispatch({ type: "profile", patch: { confirmed: true } }); notify("Profile facts confirmed. You can still update them at any time."); }}><CheckCheck size={16} />Confirm my profile details</button>
        </div>
      </div>
    </>;
  }

  function criteriaScreen() {
    return <EB1AGuide selectedCriteria={state.criteria}
      onToggle={id => { const selected = state.criteria.includes(id); dispatch({ type: "toggle_criterion", criterion: id }); notify(selected ? "Removed from your selection. Your source documents are preserved." : "Added to your workspace."); }}
      onOpen={id => navigate(`criterion:${id}`)}
      onOpenEvidence={() => navigate("evidence")}
      updates={<UscisGuidanceUpdates />} />;
  }

  function evidenceScreen() {
    return <>

      <EvidenceDrive setup={evidenceSetup} sources={user && !isSample ? <DriveConnect compact={state.documents.length > 0 || !!state.folders?.length} userId={user.userId} returnTo={evidenceSetup ? evidenceSetupEdit ? "/evidence-setup?edit=1" : "/evidence-setup" : "/workspace?view=evidence"} disabled={controlsDisabled || !state.consent} openConnectionId={openConnectionId} onCloseConnection={() => setOpenConnectionId(null)} onNotify={notify} onCaseMutation={runEvidenceMutation} onDeviceUpload={addDeviceLocation} beforeConnect={beforeEvidenceMutation} onConnectedLocationsChange={setConnectedLocations} /> : undefined} onOpenConnection={setOpenConnectionId} onRename={renameEvidence} onRenameFolder={renameFolder} onReplace={document => requestUpload(document.id, document.folderId ?? null)} onHarnessDocument={user && !isSample ? folder => void createHarnessDocument(folder) : undefined} pendingUploads={pendingUploads} state={state} initialFilter={evidenceFilter} navigationKey={evidenceNavigationKey} disabled={!caseLoaded || uploading || deleting || finishingSetup || saveStatus === "conflict" || saveStatus === "error"} uploading={uploading} uploadError={uploadError} onUpload={(files, folderId) => void uploadFiles(files, null, folderId)} onRequestUpload={(folderId, kind) => requestUpload(null, folderId, kind)} onDelete={deleteEvidence} onOpen={document => setModal({ kind: "evidence", sourceId: document.id })} onDownload={document => void downloadEvidence(document)} onAction={dispatch} />
      {uploadProgress && <p className="field-help" role="status">{uploadProgress}</p>}
      {uploadNotice && <p className="field-help" role="status">{uploadNotice}</p>}
      {uploadError && failedFiles.current.length > 0 && <button className="button secondary small" disabled={uploading || deleting || saveStatus === "conflict"} onClick={retryUpload}>Retry upload</button>}
    </>;
  }

  function criterionScreen() {
    if (!activeCriterion) return criteriaScreen();
    const id = activeCriterion.id, run = state.runs[id], result = currentResult(state, id);
    const blockers = runBlockers(state, id);
    const sources = state.documents.filter(d => d.associations.some(a => a.criterion === id && a.status !== "removed"));
    return <><button className="link-button back-link" onClick={() => navigate(parentPage)}><ArrowLeft size={15} />Back to {parentPage === "dashboard" ? "overview" : parentPage === "criteria" ? "EB-1A Guide" : parentPage === "composition" || parentPage === "draft" ? "case draft" : NAV.find(item => item.id === parentPage)?.label.toLowerCase() || "EB-1A Guide"}</button><div className="page-heading"><div><span className="eyebrow">{id} · CRITERION WORKSPACE</span><h1>{criterionDisplayName(activeCriterion.id)}</h1><p className="title-subtitle">{activeCriterion.description}</p></div><Pill tone={criterionReady(state, id) ? "green" : "amber"}>{criterionReady(state, id) ? "Evidence and review complete" : "Preparation in progress"}</Pill></div>{!state.criteria.includes(id) && <div className="notice info"><ListChecks size={18} /><p>Add this criterion to your case to begin preparing its section.</p><button className="button primary small" onClick={() => dispatch({ type: "toggle_criterion", criterion: id })}>Select criterion</button></div>}
      <div className="criterion-banner"><div><span className="field-label">Section draft</span><strong>{result?.claims.length ? result.stale ? "Update needed" : "Drafted" : "Not started"}</strong><span>{result?.claims.length || 0} {result?.claims.length === 1 ? "paragraph" : "paragraphs"}</span></div><div><span className="field-label">Evidence support</span><strong>{result?.stale ? "Needs another check" : result?.claims.length && result.claims.every(c => c.supportStatus === "supported") ? "Claims supported" : "Support pending"}</strong><span>Separate from applicant review</span></div><div><span className="field-label">Applicant review</span><strong>{result?.claims.length ? `${result.claims.filter(c => c.reviewStatus !== "unreviewed").length} of ${result.claims.length} reviewed` : "Not reviewed yet"}</strong><span>Applies to this revision</span></div></div>
      <div className="detail-grid"><section>{result?.stale && <div className="notice warning"><AlertCircle size={20} /><p>A source, fact, or association changed. This result remains visible for comparison, but requires an updated run before composition or renewed review.</p></div>}<div className="section-heading"><div><h2>{isSample ? "Evidence-linked draft" : "Your section draft"}</h2><p>{isSample ? "Fictional sample output. A completed run does not establish the criterion." : "Write a manual section while production processing is unavailable."}</p></div></div>{result?.claims.map(claim => <ClaimCard key={claim.id} claim={claim} target={id} stale={result.stale} dispatch={dispatch} openSource={openSource} openHistory={claim => setModal({ kind: "history", claim })} notify={notify} />)}<div className="panel"><div className="panel-header"><h3>Write a section manually</h3><Pill tone="gray">Applicant statement</Pill></div><div className="panel-body"><label className="field"><span className="field-label">Your draft text</span><textarea className="textarea" rows={5} placeholder="Describe this achievement in your own words…" value={manualText} onChange={e => setManualText(e.target.value)} /></label><p className="field-help">This creates an unsupported, unreviewed section. {result ? "It replaces the current section; the previous result remains in history." : "It can be included in a working draft with its evidence gap identified."}</p><button className="button secondary" disabled={!manualText.trim() || !state.criteria.includes(id)} onClick={() => { dispatch({ type: "manual_section", criterion: id, text: manualText }); setManualText(""); notify("Manual section created with evidence missing and human review pending."); }}><PencilLine size={15} />Save manual section</button></div></div>{!!run?.history.length && <div className="panel history-panel"><div className="panel-header"><h3>Previous section results</h3></div><div className="panel-body">{run.history.map((item, i) => <details className="history-entry" key={`${item.id}-${i}`}><summary>Result revision {item.revision} · {dateLabel(item.createdAt)}</summary>{item.claims.map(c => <p key={c.id}>{c.text}</p>)}</details>)}</div></div>}</section>
        <aside className="secondary-column"><details className="technical-details" open={run?.status === "running" || !!run?.error || undefined}><summary>{isSample ? "Sample processing details" : "Processing availability"}</summary><div><p className="field-help">{isSample ? "Explore an independent run using fixed fictional examples. No external AI is called." : "Production AI modules and approved rules are not connected. Manual drafting remains available."}</p>{blockers.length > 0 && <ul className="compact-list">{blockers.map(problem => <li key={problem}>{problem}</li>)}</ul>}{run?.error && <p className="notice warning">{run.error}</p>}<button className="button primary full-width" disabled={!!blockers.length || run?.status === "running" || !isSample} onClick={() => startRun(id)}>{run?.status === "running" ? <Loader2 className="spin" size={15} /> : <RefreshCw size={15} />}{isSample ? "Start sample run" : "Processing unavailable"}</button>{run?.status === "running" && <button className="button ghost small" onClick={() => { dispatch({ type: "cancel_run", criterion: id }); notify("Sample run canceled. Previous output is preserved."); }}>Cancel run</button>}<div className="metadata-list"><span>Module <strong>{result?.moduleVersion || "Unavailable"}</strong></span><span>Rules <strong>{result?.ruleVersion || "Unavailable"}</strong></span></div></div></details><div className="panel"><div className="panel-header"><h3>Questions to resolve</h3></div><div className="panel-body">{run?.questions.length ? run.questions.map(q => <div className="question-row" key={q}><AlertCircle size={16} /><p>{q}</p></div>) : <p className="field-help">Check source support and the complete record. No unresolved question here is a finding of eligibility.</p>}</div></div><div className="panel"><div className="panel-header"><h3>Linked evidence</h3><span className="nav-count">{sources.length}</span></div><div className="panel-body">{sources.map(doc => <button className="source-list-row" key={doc.id} onClick={() => setModal({ kind: "evidence", sourceId: doc.id })}><FileText size={18} /><span><strong>{doc.name}</strong><small>v{doc.version} · {readable(doc.associations.find(a => a.criterion === id)!.status)}</small></span><ChevronRight size={15} /></button>)}{!sources.length && <p className="field-help">No source associations yet.</p>}<button className="link-button" onClick={() => navigate("evidence", id)}>Manage evidence for this section</button></div></div></aside></div></>;
  }

  function compositionScreen() {
    const available = state.criteria.filter(id => { const r = currentResult(state, id); return r && !r.stale && state.runs[id].status === "succeeded"; });
    const chosen = selectedCriteria.filter(id => available.includes(id));
    return <><div className="page-heading"><div><span className="eyebrow">05 · BRING IT TOGETHER</span><h1>Case draft</h1><p className="title-subtitle">Choose the exact section revisions for your next working draft.</p></div>{state.composition && <Pill tone={state.composition.stale ? "amber" : "green"}>Composition v{state.composition.version}</Pill>}</div><nav className="case-draft-tabs" aria-label="Case draft views"><button className={page === "composition" ? "active" : ""} aria-current={page === "composition" ? "page" : undefined} onClick={() => navigate("composition")}>Choose sections</button><button className={page === "draft" ? "active" : ""} aria-current={page === "draft" ? "page" : undefined} onClick={() => navigate("draft")}>Working draft</button></nav><div className="notice info"><BookOpen size={20} /><p>A working draft can include sections that still need support or review. Every gap stays visible. You can assemble a draft before evidence support and applicant review are complete.</p></div><div className="detail-grid"><div className="panel"><div className="panel-header"><h2>Select your sections</h2><button className="link-button" disabled={!available.length} onClick={() => setSelectedCriteria(available)}>Select all current</button></div><div className="composition-options">{state.criteria.map(id => { const c = CRITERIA.find(c => c.id === id)!; const result = currentResult(state, id); const canSelect = available.includes(id); return <div className="option-row" key={id}><label className="option-label"><input type="checkbox" checked={chosen.includes(id)} disabled={!canSelect} onChange={e => setSelectedCriteria(e.target.checked ? [...selectedCriteria, id] : selectedCriteria.filter(x => x !== id))} /><span><strong>{c.title}</strong><small>{id} · {result ? `Result revision ${result.revision}` : "No result yet"} · {result?.stale ? "Out of date" : criterionReady(state, id) ? "Evidence and review complete" : canSelect ? "Available to include · support or review pending" : result ? "Section update needed" : "Write this section first"}</small></span></label><button className="icon-button" aria-label={`Review ${c.title}`} onClick={() => navigate(`criterion:${id}`)}><ChevronRight size={16} /></button></div>; })}{!state.criteria.length && <EmptyState title="Start with a criterion" action={<button className="button secondary" onClick={() => navigate("criteria")}>Choose criteria</button>}>Your selected criteria will appear here when a section result is available.</EmptyState>}</div></div><aside><div className="panel"><div className="panel-header"><h3>Your next composition</h3></div><div className="panel-body"><span className="big-number">{chosen.length}</span><p>section {chosen.length === 1 ? "revision" : "revisions"} selected</p><div className="divider" /><p className="field-help">{state.criteria.length - chosen.length} selected criteria will be omitted. A later source or result change will mark this composition out of date.</p><button className="button primary full-width" disabled={!chosen.length} onClick={() => { if (state.composition?.claims.some(c => c.locked) && !window.confirm("This creates a new composition. Existing locked paragraphs remain in composition history but are not carried into the new draft. Continue?")) return; dispatch({ type: "compose", criteria: chosen }); navigate("draft"); notify("Working draft assembled from the selected result revisions."); }}><BookOpen size={16} />Create working draft</button></div></div>{state.composition && <button className="button secondary full-width" onClick={() => navigate("draft")}>Open current draft<ChevronRight size={16} /></button>}</aside></div></>;
  }

  function draftScreen() {
    const claimReviews = draftReviews
      .filter(r => r.targetType === "claim")
      .map(r => ({ id: r.id, targetId: r.targetId, authorName: r.attorneyName, status: r.status, note: r.note, createdAt: r.createdAt }));

    return <>
      <GrammarlyDraftEditor
        role="petitioner"
        onBack={() => navigate(draftReturnPage.current)}
        onChooseCriteria={() => navigate("criteria")}
        onChooseSections={() => navigate("composition")}
        caseState={state}
        comments={claimReviews}
        saveFeedback={isSample ? "Sample draft" : saveStatus === "saving" ? "Saving changes..." : saveStatus === "saved" ? "Saved" : saveStatus === "conflict" ? "Save conflict" : saveStatus === "error" ? "Save failed" : ""}
        onSaveClaimEdit={(target, claimId, text) => {
          dispatch({ type: "edit_claim", target, claimId, text });
          notify(isSample ? "Sample paragraph updated." : "Paragraph updated in your draft.");
        }}
        onChangeAccess={access => {
          dispatch({ type: "attorney_draft_access", access });
          notify(access === "edit" ? "Attorney granted Read, comment & edit access." : "Attorney access set to Read & comment only.");
        }}
        onToggleLock={(target, claimId, locked) => {
          dispatch({ type: "lock_claim", target, claimId, locked });
          notify(locked ? "Section locked." : "Section unlocked.");
        }}
        onMarkApplicantReviewed={(target, claimId) => {
          dispatch({ type: "review_claim", target, claimId, reviewStatus: "applicant_reviewed" });
          notify("Marked applicant reviewed.");
        }}
        onAddManualSection={(criterion, text) => {
          dispatch({ type: "manual_section", criterion, text, append: true });
          notify(`Added manual section for ${criterion}.`);
        }}
        onOpenEvidence={sourceId => setModal({ kind: "evidence", sourceId })}
        onDownload={downloadDraft}
      />

      {!!state.compositionHistory?.length && <section className="panel history-panel" style={{ marginTop: 16 }}><div className="panel-header"><h3>Composition history</h3><History size={17} /></div><div className="panel-body">{state.compositionHistory.map((item, index) => <details className="history-entry" key={`${item.id}-${item.version}-${index}`}><summary>Composition v{item.version} · {dateLabel(item.createdAt)} · {item.claims.length} paragraphs</summary><p className="field-help">Pinned results: {item.selected.map(s => `${s.criterion} r${s.revision}`).join(", ")}. Historical reviews apply only to this version.</p>{item.claims.map(c => <p key={c.id}>{c.text}</p>)}<button className="link-button" onClick={() => downloadText([`HARNESS LAW — HISTORICAL WORKING DRAFT v${item.version}`, "NOT FOR FILING. This is a historical snapshot and may have outdated sources.", ...item.claims.map(c => c.text)].join("\n\n"), `harness-law-history-v${item.version}.txt`)}><ArrowDownToLine size={14} />Download this version</button></details>)}</div></section>}
    </>;
  }

  function reviewScreen() {
    const allItems = getBlockers(state);
    const blockers = allItems.filter(item => !["sample", "official-forms", "final-service"].includes(item.id));
    return <><div className="page-heading"><div><span className="eyebrow">08 · SEE THE WHOLE PICTURE</span><h1>Review & download</h1><p className="title-subtitle">Know what is ready, what needs care, and what comes next.</p></div><button className="button primary" onClick={downloadDraft}><ArrowDownToLine size={16} />Download working draft</button></div><div className="notice info"><ShieldCheck size={21} /><p>Review your open tasks and download a working draft for your own review. This workspace does not produce a filing-ready packet.</p></div><details className="service-availability"><summary>What is available in this workspace?</summary><div><p>You can organize evidence, write and review sections, and download a working draft. Official form templates, final pagination, and filing-ready packet assembly are not available. These are service limitations, not tasks you need to complete.</p>{isSample && <p>This is a fictional sample. Its documents and statements cannot be used for filing.</p>}</div></details><div className="detail-grid"><section><details className="panel applicant-summary"><summary><span><strong>Your saved details</strong><small>{state.profile.fullName || "Applicant details"} · Reused from intake and profile</small></span><ChevronRight size={17} aria-hidden="true" /></summary><div className="panel-body"><dl>{[{ label: "Full legal name", value: state.profile.fullName }, { label: "Country of residence", value: state.profile.country }, { label: "Mailing address", value: state.profile.address }].map(item => <div key={item.label}><dt>{item.label}</dt><dd>{item.value || <button className="link-button" onClick={() => navigate("profile")}>Add in profile</button>}</dd></div>)}{state.professional.intendedWork.trim() && <div><dt>Previously saved intended work</dt><dd>{state.professional.intendedWork}</dd></div>}</dl><button className="link-button" onClick={() => navigate("profile")}><PencilLine size={14} />Edit profile details</button></div></details><div className="panel"><div className="panel-header"><h2>Your review tasks</h2><Pill tone="amber">{blockers.length} open items</Pill></div><div className="blocker-list">{!blockers.length && <p className="field-help">Your current preparation tasks are complete. You can download the working draft for review.</p>}{blockers.map(blocker => <div className="blocker-row" key={blocker.id}><AlertCircle size={18} /><div><h3>{blocker.title}</h3><p>{blocker.detail}</p></div><button className="link-button" onClick={() => navigate(blocker.page === "final" ? "settings" : blocker.page === "overview" ? "dashboard" : blocker.page)}>Review<ChevronRight size={14} /></button></div>)}</div></div><div className="panel"><div className="panel-header"><h2>Working exhibit index</h2><span className="field-help">Final pagination unavailable</span></div><div className="panel-body">{state.documents.map(doc => <button className="exhibit-row" key={doc.id} onClick={() => setModal({ kind: "evidence", sourceId: doc.id })}><span className="criterion-number">{doc.exhibit}</span><span><strong>{doc.name}</strong><small>Source version {doc.version} · {doc.pages || "—"} source pages</small></span><ChevronRight size={16} /></button>)}{!state.documents.length && <p className="field-help">Add evidence to build an exhibit index.</p>}</div></div></section><aside><div className="panel"><div className="panel-header"><h3>Your preparation packet</h3><FileCheck2 size={18} /></div><div className="panel-body"><div className="summary-line"><span>Composition</span><strong>{state.composition ? `v${state.composition.version}` : "Not assembled"}</strong></div><div className="summary-line"><span>Selected sections</span><strong>{state.composition?.selected.length || 0}</strong></div><div className="summary-line"><span>Source exhibits</span><strong>{state.documents.length}</strong></div><div className="summary-line"><span>Official forms</span><Pill tone="amber">Unavailable</Pill></div><div className="summary-line"><span>Final package</span><Pill tone="amber">Unavailable</Pill></div><div className="divider" /><button className="button secondary full-width" onClick={downloadDraft}><ArrowDownToLine size={16} />Download working draft</button><p className="field-help">Finalization requires current official templates, a complete review, and approval of the exact assembled package. No filing-ready output is produced here.</p></div></div><div className="quiet-note"><Scale size={22} /><h3>The whole record matters.</h3><p>Preparation status does not assess eligibility or predict an immigration decision.</p></div></aside></div></>;
  }

  function privacyPreferences() {
    if (isSample) return <Pill tone="gray">Fictional sample</Pill>;
    const disabled = controlsDisabled || privacyBusy;
    return <form aria-label="Evidence storage permission" aria-busy={privacyBusy} onSubmit={event => { event.preventDefault(); void updateStorageConsent(state.consent ? "withdraw" : "accept"); }}>
      <Pill tone={state.consent ? "green" : "gray"}>{state.consent ? "Upload permission active" : "Uploads paused"}</Pill>
      <p className="field-help">Withdrawing permission stops new uploads and imports. Your existing files remain available to download or delete.</p>
      {!state.consent && <label className="consent-check"><input type="checkbox" checked={privacyChecked} onChange={event => setPrivacyChecked(event.target.checked)} disabled={disabled} required /><span>I consent to private storage of the evidence I choose to upload or import. Files are not sent to an external AI provider. Safety scanning and verified extraction are not connected.</span></label>}
      {privacyError && <p className="field-help" role="alert">{privacyError}</p>}
      {privacyMessage && <p className="field-help" role="status">{privacyMessage}</p>}
      <div className="inline-actions"><button type="submit" className="button secondary small" disabled={disabled || (!state.consent && !privacyChecked)}>{privacyBusy ? "Saving…" : state.consent ? "Withdraw upload permission" : "Enable uploads"}</button></div>
    </form>;
  }

  function messagesScreen() {
    return <><div className="page-heading"><div><span className="eyebrow">ATTORNEY &amp; CASE COMMUNICATION</span><h1>Messages</h1><p className="title-subtitle">{assignedAttorney ? `Direct thread with your assigned attorney: ${assignedAttorney.name} (${assignedAttorney.email})` : "Secure case messages and document requests from your legal team."}</p></div>{!isSample && user && <button type="button" className="button secondary small" disabled={loadingMessages || sendingMessage} onClick={() => void refreshMessages()}><RefreshCw size={14} className={loadingMessages ? "spin" : undefined} />{loadingMessages ? "Refreshing" : "Refresh"}</button>}</div><section className="panel"><div className="panel-header"><h2>Case Conversation</h2><Pill tone={assignedAttorney ? "green" : "gray"}>{assignedAttorney ? `Assigned: ${assignedAttorney.name}` : "No attorney assigned yet"}</Pill></div><div className="panel-body">{isSample || !user ? <p className="field-help">Sign in to your personal workspace to exchange messages with an assigned attorney.</p> : <>{messages.length === 0 && loadingMessages ? <p role="status">Loading conversation...</p> : messages.length === 0 && messageError ? null : messages.length === 0 ? <EmptyState icon={<MessageSquare size={26} />} title="No messages yet">Messages and document requests from your attorney will appear here.</EmptyState> : <div style={{ display: "grid", gap: 10 }}>{messages.map(m => <div key={m.id} className={`case-message ${m.senderRole === "applicant" ? "outgoing" : ""}`}><div style={{ width: "100%" }}><div style={{ display: "flex", justifyContent: "space-between", gap: 8, marginBottom: 4 }}><strong>{m.senderName} ({m.senderRole === "attorney" ? "Attorney" : "You"})</strong><small>{new Date(m.createdAt * 1000).toLocaleString()}</small></div><p style={{ margin: 0 }}>{m.body}</p></div></div>)}</div>}{messageError && <div className="notice warning" role="alert"><AlertCircle size={18} /><div>{messageError}</div></div>}<div style={{ display: "grid", gap: 8, marginTop: 12 }}><label className="field"><span className="field-label">Reply or ask a question</span><textarea className="textarea" rows={3} value={messageDraft} onChange={e => setMessageDraft(e.target.value)} onKeyDown={e => { if ((e.ctrlKey || e.metaKey) && e.key === "Enter") { e.preventDefault(); void sendApplicantMessage(); } }} placeholder="Write a message to your attorney… (Ctrl+Enter to send)" /></label><div><button type="button" className="button primary small" disabled={sendingMessage || !messageDraft.trim()} onClick={() => void sendApplicantMessage()}><Send size={14} />{sendingMessage ? "Sending…" : "Send message"}</button></div></div></> }</div></section></>;
  }

  function assistantScreen() {
    return <><div className="page-heading"><div><span className="eyebrow">PREPARATION GUIDANCE</span><h1>AI Assistant</h1><p className="title-subtitle">Case-aware EB-1A preparation checks grounded in your profile, criteria, and uploaded evidence.</p></div></div><section className="panel"><div className="panel-header"><h2>Ask about your EB-1A case</h2><Pill tone="amber">Advisory only</Pill></div><div className="panel-body"><div className="inline-actions" style={{ flexWrap: "wrap", gap: 8 }}><button type="button" className="button secondary small" onClick={() => runWorkspaceAssistant("What should I work on next?")}>What should I do next?</button><button type="button" className="button secondary small" onClick={() => runWorkspaceAssistant("Check my criteria & evidence readiness")}>Check evidence readiness</button><button type="button" className="button secondary small" onClick={() => runWorkspaceAssistant("Identify missing facts or potential gaps")}>Identify gaps</button></div><form style={{ display: "flex", gap: 8, marginTop: 12 }} onSubmit={e => { e.preventDefault(); runWorkspaceAssistant(aiPrompt); }}><input className="input" value={aiPrompt} onChange={e => setAiPrompt(e.target.value)} placeholder="Ask a question about your EB-1A case…" /><button type="submit" className="button primary small"><Bot size={14} /> Ask</button></form>{aiResponse && <pre style={{ marginTop: 12, padding: 14, borderRadius: 6, background: "rgba(15, 23, 42, 0.06)", whiteSpace: "pre-wrap", fontSize: 13, lineHeight: 1.55 }}>{aiResponse}</pre>}</div></section></>;
  }

  function notificationsScreen() {
    return <><div className="page-heading"><div><span className="eyebrow">ALERTS &amp; UPDATES</span><h1>Notifications</h1><p className="title-subtitle">Attorney requests, unresolved facts, document alerts, and recent case activity.</p></div>{notificationItems.length > 0 && <button type="button" className="button secondary small" onClick={() => setDismissedNotifs(prev => [...prev, ...notificationItems.map(i => i.id)])}>Dismiss all</button>}</div><section className="panel"><div className="panel-header"><h2>Recent Notifications ({notificationItems.length})</h2></div><div className="panel-body">{notificationItems.length === 0 ? <EmptyState icon={<Bell size={26} />} title="You're all caught up">No pending alerts, document requests, or unresolved facts right now.</EmptyState> : <div style={{ display: "grid", gap: 10 }}>{notificationItems.map(item => <div key={item.id} className={`notice ${item.tone === "amber" ? "warning" : "info"}`} style={{ justifyContent: "space-between", alignItems: "center" }}><div><strong>{item.title}</strong><p style={{ margin: "2px 0 0" }}>{item.detail}</p></div><div className="inline-actions"><button type="button" className="button secondary small" onClick={() => navigate(item.page)}>{item.actionLabel}<ChevronRight size={14} /></button><button type="button" className="icon-button" aria-label="Dismiss notification" onClick={() => setDismissedNotifs(prev => [...prev, item.id])}><X size={15} /></button></div></div>)}</div>}</div></section></>;
  }

  function settingsScreen() {
    return <><div className="page-heading"><div><span className="eyebrow">YOUR WORKSPACE, YOUR CONTROL</span><h1>Workspace settings</h1><p className="title-subtitle">A clear view of how this workspace works.</p></div></div><div className="settings-grid"><section className="panel"><div className="panel-header"><h2>Service availability</h2><Settings2 size={19} /></div><div className="panel-body"><div className="summary-line"><span>Case save & recovery</span><Pill tone={user ? "green" : "gray"}>{user ? "Connected" : "Sign-in required"}</Pill></div><div className="summary-line"><span>Private file storage</span><Pill tone="amber">Quarantine only</Pill></div>{["Evidence safety scanning & extraction", "AI criterion processing", "Approved production rules", "Official form templates", "Final packet assembly"].map(label => <div className="summary-line" key={label}><span>{label}</span><Pill tone="amber">Not connected</Pill></div>)}<p className="field-help">Fictional sample runs demonstrate status and version handling. Personal documents are never sent to an external AI provider by this release.</p></div></section><section className="panel"><div className="panel-header"><h2>Privacy & consent</h2><ShieldCheck size={19} /></div><div className="panel-body"><p>Your case and uploaded evidence are saved privately to your authenticated account. Consent is recorded once during signup.</p><p>Server safety scanning, evidence extraction, and external AI processing are not connected in this release. Uploading a file does not mark it verified.</p><p>Site analytics measure visits, devices, and approximate locations without including your case answers or document contents. <a className="link-button" href="/privacy">Read our privacy notice</a></p>{privacyPreferences()}</div></section><section className="panel"><div className="panel-header"><h2>Optional attorney review</h2><UsersRound size={19} /></div><div className="panel-body"><p>A qualified attorney can help assess the record and your circumstances. Attorney engagement, invitations, and secure sharing are not connected in this release.</p><p>No attorney has been invited or engaged through this workspace. Applicant self-review and working-draft downloads remain available.</p><button className="button secondary small" onClick={downloadDraft}><ArrowDownToLine size={15} />Download for your own review</button></div></section><section className="panel"><div className="panel-header"><h2>Your case</h2><FolderOpen size={19} /></div><div className="panel-body"><Field label="Case name" value={state.name} onChange={name => dispatch({ type: "rename", name })} /><p className="field-help">{isSample ? "Sample changes stay in this browser session. Sign in to create a private saved case." : "You can bookmark any workspace section and use Back or Forward to return to it."}</p><div className="inline-actions">{user && state.mode === "personal" && <button className="button secondary small" onClick={exploreSample}>Explore fictional sample</button>}{forceSample && user ? <a className="button secondary small" href="/workspace">Open my personal case</a> : user ? <button className="button danger small" onClick={() => setModal({ kind: "reset" })}>Start a new personal case</button> : <a className="button primary small" href="/signup">Sign in to save<ChevronRight size={14} /></a>}<button className="link-button" onClick={downloadLocal}>Export local case copy</button></div></div></section></div></>;
  }

  return <div className={`app-shell ${page === "draft" ? "draft-workspace" : ""} ${mobileOpen ? "nav-open" : ""} ${sidebarCollapsed ? "sidebar-collapsed" : ""} ${evidenceSetup ? "evidence-setup-shell" : ""}`}>
    <AnalyticsTracker page={isSample ? 'workspace/sample' : `workspace/${page}`} />
    <a className="skip-link" href="#main-content">Skip to content</a>
    {mobileOpen && <button className="nav-overlay" aria-label="Close navigation" onClick={() => setMobileOpen(false)} />}
    <aside id="workspace-navigation" className="sidebar" aria-label="Primary navigation">
      <div className="sidebar-brand-row"><button className="brand" onClick={() => { if (user) navigate("dashboard"); else window.location.assign("/"); }} aria-label={user ? "Harness Law overview" : "Harness Law home"} title={user ? "Overview" : "Home"}>
        <span className="sidebar-brand-full"><BrandLogo inverse /></span>
        <span className="sidebar-brand-mark" aria-hidden="true"><BrandMark /></span>
      </button>
      <button className="icon-button sidebar-toggle" type="button" onClick={toggleSidebar} aria-label={sidebarCollapsed ? "Expand sidebar" : "Collapse sidebar"} title={sidebarCollapsed ? "Expand sidebar" : "Collapse sidebar"} aria-expanded={!sidebarCollapsed} aria-controls="workspace-navigation">{sidebarCollapsed ? <PanelLeftOpen size={20} /> : <PanelLeftClose size={20} />}</button></div>
      <section className="case-context" aria-labelledby="sidebar-case-label"><span className="case-context-icon" aria-hidden="true"><FolderOpen size={18} /></span><div className="case-context-copy"><span id="sidebar-case-label" className="case-context-label">CURRENT CASE</span><strong>{state.name || "My EB-1A preparation"}</strong><span className="case-context-status">{isSample ? "Fictional sample" : "Private workspace"}</span></div></section>
      <nav>
        <div className="nav-group"><span className="nav-label">YOUR WORKSPACE</span>{NAV.slice(0, 5).map(item => <button key={item.id} className={`nav-item ${page === item.id || item.id === "criteria" && criterionId ? "active" : ""}`} onClick={() => navigate(item.id)} aria-label={item.label} title={sidebarCollapsed ? item.label : undefined} aria-current={page === item.id || item.id === "draft" && page === "composition" || item.id === "criteria" && !!criterionId ? "page" : undefined}><item.icon size={18} aria-hidden="true" /><span>{item.label}</span>{item.id === "evidence" && <span className="nav-count">{state.documents.length}</span>}</button>)}</div>
        <div className="nav-group"><span className="nav-label">YOUR APPLICATION</span>{NAV.slice(5, 7).map(item => <button key={item.id} className={`nav-item ${(page === item.id || item.id === "draft" && page === "composition") ? "active" : ""}`} onClick={() => navigate(item.id)} aria-label={item.label} title={sidebarCollapsed ? item.label : undefined} aria-current={page === item.id || item.id === "draft" && page === "composition" || item.id === "criteria" && !!criterionId ? "page" : undefined}><item.icon size={18} aria-hidden="true" /><span>{item.label}</span>{item.id === "draft" && state.composition && <span className="tiny-label">DRAFT</span>}</button>)}</div>
        <div className="nav-group"><span className="nav-label">COMMUNICATION &amp; TOOLS</span>{NAV.slice(7).map(item => <button key={item.id} className={`nav-item ${page === item.id ? "active" : ""}`} onClick={() => navigate(item.id)} aria-label={item.label} title={sidebarCollapsed ? item.label : undefined} aria-current={page === item.id ? "page" : undefined}><item.icon size={18} aria-hidden="true" /><span>{item.label}</span>{item.id === "messages" && messages.length > 0 && <span className="nav-count">{messages.length}</span>}{item.id === "notifications" && notificationItems.length > 0 && <span className="nav-count">{notificationItems.length}</span>}</button>)}</div>
      </nav>
      <div className="sidebar-bottom">
        <WorkspaceAccountMenu
          user={user}
          page={page}
          collapsed={sidebarCollapsed}
          mobileOpen={mobileOpen}
          canAccessAdmin={canAccessAdmin}
          canAccessAttorney={canAccessAttorney}
          onNavigate={navigate}
          sampleAction={forceSample && user ? { label: "Back to my case", href: "/workspace" } : user ? {
            label: isSample ? hasPersonalSnapshot ? "Back to my case" : "Start my case" : "Explore sample",
            disabled: saveStatus === "loading" || saveStatus === "saving",
            onSelect: () => { setMobileOpen(false); if (isSample && !hasPersonalSnapshot) setModal({ kind: "reset" }); else exploreSample(); },
          } : undefined}
        />
      </div>
    </aside>
    <div className="app-body"><header className="topbar"><div className="breadcrumbs"><button className="icon-button mobile-only" aria-label={mobileOpen ? "Close navigation" : "Open navigation"} aria-controls="workspace-navigation" aria-expanded={mobileOpen} onClick={() => setMobileOpen(!mobileOpen)}><Menu size={21} /></button>{page !== "dashboard" && <><button className="link-button" onClick={() => navigate("dashboard")}>Overview</button><ChevronRight size={13} /></>}{criterionId && <><button className="link-button" onClick={() => navigate("criteria")}>EB-1A Guide</button><ChevronRight size={13} /></>}<strong>{pageTitle}</strong></div><div className="topbar-actions">{page === "account" ? <span className="save-state"><ShieldCheck size={15} />Account settings</span> : <span className={`save-state ${saveStatus}`} role="status" aria-live="polite">{saveStatus === "saving" || saveStatus === "loading" ? <Loader2 className="spin" size={14} /> : saveStatus === "saved" ? <CheckCheck size={15} /> : saveStatus === "error" || saveStatus === "conflict" ? <AlertCircle size={14} /> : <span className="dot" />}{saveStatus === "sample" ? "Sample · changes temporary" : saveStatus === "saving" ? "Saving…" : saveStatus === "saved" ? "All changes saved" : saveStatus === "loading" ? "Loading your case…" : saveStatus === "conflict" ? "Save conflict" : "Save failed"}</span>}</div></header>
      <main className="workspace" id="main-content" tabIndex={-1}>{evidenceSetup && <><header className="evidence-setup-header"><a href={user ? "/workspace" : "/"} aria-label={user ? "Harness Law workspace" : "Harness Law home"}><BrandLogo /></a><span className="setup-progress-label"><CheckCircle2 size={17} /> Intake saved</span><form action="/api/auth/logout" method="post" target="_top"><button className="link-button" type="submit">Sign out</button></form></header><section className="evidence-setup-intro"><div><span className="eyebrow">YOUR WORKSPACE IS READY</span><h1>Add your evidence.</h1><p>Upload files or connect a cloud folder. You can also add evidence later from your workspace.</p></div><div className="evidence-setup-actions"><button className="button primary" disabled={controlsDisabled || finishingSetup} onClick={() => void finishEvidenceSetup(hasSetupEvidence ? "continue" : "skip")}>{finishingSetup ? "Saving…" : hasSetupEvidence ? "Continue to overview" : "Add evidence later"}</button></div></section></>}{!evidenceSetup && page !== "account" && !isSample && setupFocus && <section className="notice info" aria-label="Your preparation focus"><ListChecks size={20} /><div><strong>Your focus: {setupFocus.title}</strong><p>{setupFocus.description}</p><button className="link-button" onClick={() => navigate(setupFocus.page)}>{setupFocus.action}<ChevronRight size={14} /></button></div></section>}{page !== "account" && (saveStatus === "error" || saveStatus === "conflict") && <div className="notice warning" role="alert"><AlertCircle size={20} /><div><strong>{saveStatus === "conflict" ? "Your local edits are preserved" : "Your changes need attention"}</strong><p>{saveMessage}</p><div className="inline-actions">{saveStatus === "error" && <button className="button secondary small" onClick={() => loaded.current ? void persist() : window.location.reload()}>Retry {caseLoaded ? "save" : "load"}</button>}<button className="link-button" onClick={downloadLocal}>Download local copy</button>{saveStatus === "conflict" && remoteConflict && <><button className="link-button" onClick={() => { if (!window.confirm("Replace the other saved version with the changes in this window? Download a local copy first if you need both versions.")) return; serverRevision.current = remoteConflict.revision; dirty.current = true; changeVersion.current++; setRemoteConflict(null); setSaveStatus("saving"); setSaveMessage(""); void persist(); }}>Keep my local version</button><button className="link-button" onClick={() => { if (!window.confirm("Discard the changes in this window and use the saved version? Download a local copy first to preserve them.")) return; stateRef.current = remoteConflict.state; setState(remoteConflict.state); serverRevision.current = remoteConflict.revision; dirty.current = false; setRemoteConflict(null); setSaveStatus("saved"); }}>Use saved version</button></>}{saveMessage.includes("session") && <a className="link-button" target="_blank" rel="noreferrer" href="/signin">Sign in again<ExternalLink size={13} /></a>}</div></div></div>}{page === "account" ? <AccountPanel user={user} onNavigate={navigate} isSample={isSample} /> : page === "dashboard" ? dashboard() : page === "profile" ? profileScreen() : page === "criteria" ? criteriaScreen() : page === "evidence" ? evidenceScreen() : page === "ask" ? <EvidenceAsk userId={user?.userId ?? ""} isSample={isSample} canSearchAll={canAccessAdmin} folders={(state.folders ?? []).map(folder => ({ id: folder.id, name: folder.name }))} documents={state.documents} onOpenDocument={id => setModal({ kind: "evidence", sourceId: id })} /> : page === "harness" ? <HarnessDocuments userId={user?.userId ?? ""} isSample={isSample} pending={harnessRequests} /> : criterionId ? criterionScreen() : page === "composition" ? compositionScreen() : page === "draft" ? draftScreen() : page === "review" ? reviewScreen() : page === "messages" ? messagesScreen() : page === "assistant" ? assistantScreen() : page === "notifications" ? notificationsScreen() : page === "help" ? <WorkspaceHelp onNavigate={navigate} /> : settingsScreen()}<footer className="workspace-footer"><span>Thoughtfully prepared. Always your story.</span><span><BrandLogo className="footer-brand" /><small>·</small>{isSample ? "Fictional sample workspace" : "Private applicant workspace"}</span></footer></main>
    </div>
    <input ref={node => { folderInput.current = node; node?.setAttribute("webkitdirectory", ""); }} className="sr-only" type="file" multiple aria-label="Upload evidence folder" onChange={event => void uploadFiles(Array.from(event.target.files || []), null, uploadFolderId.current, true)} />
    <input ref={fileInput} className="sr-only" type="file" multiple accept=".pdf,.docx,.jpg,.jpeg,.png,.txt,.md,.markdown,.csv,.json" aria-label="Upload evidence files" onChange={e => { const target = replacementId.current; replacementId.current = null; void uploadFiles(Array.from(e.target.files || []), target, uploadFolderId.current); }} />
    {toast && <div className="toast" role="status" aria-live="polite"><CheckCircle2 size={18} /><span>{toast}</span><button className="icon-button" aria-label="Dismiss notification" onClick={() => setToast("")}><X size={16} /></button></div>}
    {modal && renderModal()}
  </div>;

  function renderModal() {
    if (!modal) return null;
    if (modal.kind === "reset") return <Dialog title="Start a new personal case" onClose={() => setModal(null)}><p>This creates an empty personal workspace and replaces the current saved case. Download a local copy first if you want to keep the existing preparation record.</p><div className="notice warning"><AlertCircle size={19} /><p>Source references and drafts in the current case will be removed from this workspace. Uploaded files are not automatically deleted from private storage.</p></div><div className="modal-footer"><button className="button secondary" onClick={downloadLocal}>Download current case</button><button className="button ghost" onClick={() => setModal(null)}>Cancel</button><button className="button primary" onClick={resetCase}>Create empty personal case</button></div></Dialog>;

    if (modal.kind === "history") return <Dialog title="Paragraph version history" onClose={() => setModal(null)}><div className="history-entry"><Pill tone="green">Current · revision {modal.claim.revision}</Pill><p>{modal.claim.text}</p><p className="field-help">{readable(modal.claim.supportStatus)} · {readable(modal.claim.reviewStatus)}</p></div>{modal.claim.history.map((item, index) => <div className="history-entry" key={`${item.revision}-${index}`}><span className="eyebrow">REVISION {item.revision} · {dateLabel(item.at)}</span><p>{item.text}</p><small>{item.author}</small></div>)}{!modal.claim.history.length && <p className="field-help">No text revisions yet. Editing creates a new revision and resets support and human review.</p>}</Dialog>;
    if (modal.kind === "source") {
      const source = state.documents.find(d => d.id === modal.citation.sourceId);
      const historic = source?.version !== modal.citation.sourceVersion ? source?.previousVersions?.find(v => v.version === modal.citation.sourceVersion) : undefined;
      const validVersion = source?.version === modal.citation.sourceVersion || !!historic;
      const safe = validVersion && (historic?.status || source?.status) === "ready";
      const excerpt = historic?.excerpt ?? source?.excerpt;
      return <Dialog drawer title="A closer look at the source" onClose={() => setModal(null)}><div className="source-metadata"><span className="file-icon"><FileText size={24} /></span><div><h3>{historic?.name || source?.name || "Source unavailable"}</h3><p>Version {modal.citation.sourceVersion} · Exhibit {source?.exhibit || "unassigned"} · Page {modal.citation.page}</p></div></div>{source?.sample && <Pill tone="amber">Fictional sample document</Pill>}<div className="source-claim"><span className="eyebrow">THE CLAIM YOU ARE REVIEWING</span><p>{modal.claim}</p></div><span className="eyebrow">EXACT CITED PASSAGE · SOURCE TEXT</span>{safe ? <><blockquote className="source-excerpt"><Quote size={22} /><mark>{modal.citation.quote}</mark></blockquote><p className="field-help">The highlighted passage is source text. It is separate from the claim and does not by itself establish eligibility.</p><details className="source-context"><summary>Read full sample source context</summary><pre>{excerpt}</pre></details></> : <div className="notice warning"><AlertCircle size={20} /><p>{!validVersion ? "The cited source version is no longer available in this case. Restore or replace the source and review the claim." : "This source has not completed scanning and extraction. Its contents are not rendered."}</p></div>}<div className="modal-footer"><button className="button secondary" onClick={() => setModal(null)}>Back to the draft<ChevronRight size={15} /></button></div></Dialog>;
    }
    const document = state.documents.find(d => d.id === modal.sourceId);
    if (!document) return <Dialog title="Source removed" onClose={() => setModal(null)}><p>This source is no longer part of the case. Dependent results require review.</p></Dialog>;
    return <Dialog drawer title="Source details & associations" onClose={() => setModal(null)}><div className="source-metadata"><span className="file-icon"><FileText size={25} /></span><div><h3>{document.name}</h3><p>{document.exhibit} · Version {document.version} · {document.kind}</p></div></div><Pill tone={document.status === "ready" ? "green" : document.status === "rejected" ? "red" : "amber"}>{document.sample ? "Fictional sample source" : readable(document.status)}</Pill>{document.status !== "ready" && <div className={`notice ${document.status === "rejected" ? "error" : "warning"}`}><AlertCircle size={19} /><p>{document.issue || "Stored privately in quarantine. Safety scanning and extraction are not connected; file contents cannot be previewed or used as support."}</p></div>}<div className="section-heading"><div><h3>Criterion associations</h3><p>Confirm this exact version for each section.</p></div></div><div className="association-list">{CRITERIA.map(c => { const association = document.associations.find(a => a.criterion === c.id); return <label className="association-row" key={c.id}><span><strong>{c.id} · {c.shortTitle}</strong><small>{association ? `Association revision ${association.revision}` : "Not associated"}</small></span><select className="select" aria-label={`${c.id} association`} value={association?.status || "removed"} onChange={e => { if (association?.status === "confirmed" && e.target.value !== "confirmed") { const result = state.runs[c.id]?.result; const composition = state.composition?.selected.some(s => s.criterion === c.id) ? ` Composition v${state.composition.version} will also need review.` : ""; if (result && !window.confirm(`Changing this association will invalidate ${c.id} result revision ${result.revision}.${composition} The source remains stored for other criteria. Continue?`)) return; } dispatch({ type: "association", sourceId: document.id, criterion: c.id, status: e.target.value as "proposed" | "confirmed" | "removed" }); notify("Association updated. Dependent criterion results have been marked for review."); }}><option value="removed">Not included</option><option value="proposed">Proposed</option><option value="confirmed" disabled={document.status !== "ready"}>Confirmed</option></select></label>; })}</div>{document.status === "ready" && <details className="source-context"><summary>View fictional source text</summary><pre>{document.excerpt}</pre></details>}{state.facts.filter(fact => fact.sourceId === document.id).map(fact => <FactCard key={fact.id} fact={fact} document={document} dispatch={dispatch} openSource={openSource} notify={notify} />)}{!!document.previousVersions?.length && <details className="source-context"><summary>Previous source versions ({document.previousVersions.length})</summary>{document.previousVersions.map(v => <div className="history-entry" key={v.version}><strong>Version {v.version} · {v.name}</strong><p>{dateLabel(v.at)} · {readable(v.status)}</p></div>)}</details>}<div className="modal-footer">{document.sample ? <button className="button secondary small" onClick={() => { dispatch({ type: "replace_document", sourceId: document.id, document: { ...document, excerpt: `${document.excerpt}\nFictional sample version updated for review practice.` } }); notify("New sample source version created. Dependent results are stale; reconfirm its associations."); }}>Create sample version</button> : <button className="button secondary small" onClick={() => requestUpload(document.id)}><Upload size={14} />Replace file</button>}<button className="button danger small" disabled={uploading || deleting} onClick={async () => { if (!window.confirm(`Delete ${document.name}${document.sample ? " from this fictional sample" : " and its stored versions"}? Dependent sections will need review. This cannot be undone.`)) return; try { await deleteEvidence({ kind: "file", id: document.id }); setModal(null); } catch (error) { notify(error instanceof Error ? error.message : "Deletion failed. Please retry."); } }}><Trash2 size={14} />{deleting ? "Deleting…" : "Delete file"}</button></div><p className="field-help">Removing one association preserves the source and other associations. Replacing a source creates a new version and requires renewed confirmation.</p></Dialog>;
  }
}


