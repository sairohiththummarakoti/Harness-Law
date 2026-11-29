"use client";

import { useCallback, useEffect, useId, useRef, useState, type FormEvent, type MouseEvent } from "react";
import { ArrowLeft, ArrowRight, Check, ChevronDown, FileCheck2, FileText, FolderOpen, Loader2, Search, ShieldCheck, UserRound, X } from "lucide-react";
import { CRITERIA, GUIDANCE_URL, type CaseState } from "@/lib/model";
import { applyIntakeEdit, applyIntakeStep, getIntakeSteps, hasCompletedRequiredIntake, intakeAnswersForDisplay, mergeIntakeStepAnswers, REQUIRED_INTAKE_STEPS, INTAKE_STEP_FIELDS, type IntakeAnswers, type IntakeStep } from "@/lib/intake";
import { INTAKE_STEP_LABELS, VISA_OPTIONS } from "@/lib/intake-catalog";
import { BIRTH_COUNTRIES, CITIZENSHIP_OPTIONS, countryName } from "@/lib/countries";
import { requestCase } from "@/lib/case-request";
import { FileFormImport } from "@/components/file-form-import";
import { applyIntakeImportPatch, intakeImportFields } from "@/lib/form-import-fields";
import styles from "./setup.module.css";
import { BrandLogo, BrandMark } from "@/components/brand-logo";
import { EvidenceLibraryProvider } from "@/components/evidence-library-context";
import { EvidenceRequestError, uploadEvidenceFile, readEvidenceFile } from "@/lib/evidence-client";
import { accountGreeting } from "@/lib/account-greeting";

type Choice = { value: string; label: string; description?: string; availability?: string };
const blankAnswers: IntakeAnswers = { fullName: "", phone: "", helpFor: "", visaType: "", birthCountry: "", birthCountryOther: "", citizenships: [], field: "", role: "", criteria: [], criteriaUnsure: false, majorAward: "", notes: "" };
const headings: Record<IntakeStep, { title: string; description: string }> = {
  basics: { title: "Let’s start with you.", description: "A few details will help us shape your preparation around the right person." },
  visa: { title: "Which visa are you considering?", description: "Choose the option you have in mind. It’s okay if you’re still exploring." },
  birth: { title: "In what country were you born?", description: "Select your country of birth. We’ll ask about your citizenship separately." },
  citizenships: { title: "What is your country of citizenship?", description: "Select every country you are a citizen of, including dual or multiple citizenships." },
  background: { title: "Tell us about your work.", description: "Your field and role give context to your experience and the evidence you may collect." },
  criteria: { title: "Which EB-1A criteria do you think you can support?", description: "Select all that may match your experience. Your selections help organize your evidence; they do not determine eligibility." },
  review: { title: "Does everything look right?", description: "Review your answers before finishing. You can return and update them at any time." },
};
const equal = (left: unknown, right: unknown) => JSON.stringify(left) === JSON.stringify(right);
const visaLabel = (value: string) => VISA_OPTIONS.find(option => option.id === value)?.label ?? "Not selected";
const awardLabel = (value: string) => value === "yes" ? "Yes" : value === "no" ? "No" : value === "unsure" ? "Not sure yet" : "Not answered";

function Picker({ label, placeholder, options, selected, multiple = false, disabled = false, onChoose }: { label: string; placeholder: string; options: Choice[]; selected: string[]; multiple?: boolean; disabled?: boolean; onChoose: (value: string) => void }) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const summary = useRef<HTMLElement>(null);
  const searchId = useId();
  const optionId = useId();
  const chosen = options.filter(option => selected.includes(option.value));
  const filtered = options.filter(option => `${option.label} ${option.description ?? ""}`.toLowerCase().includes(query.trim().toLowerCase()));
  function choose(value: string) {
    onChoose(value);
    if (!multiple) { setOpen(false); setQuery(""); summary.current?.focus(); }
  }
  return <div className={styles.picker}>
    <span className={styles.pickerLabel}>{label}</span>
    <details open={open} onToggle={event => setOpen(event.currentTarget.open)} onKeyDown={event => { if (event.key === "Escape") { event.preventDefault(); setOpen(false); summary.current?.focus(); } }}>
      <summary ref={summary} aria-disabled={disabled} aria-controls={optionId} onClick={event => { if (disabled) event.preventDefault(); }}><span>{chosen.length ? multiple ? `${chosen.length} selected` : chosen[0].label : placeholder}</span><ChevronDown size={20} aria-hidden="true" /></summary>
      <div className={styles.pickerPanel} id={optionId}>
        <div className={styles.search}><Search size={18} aria-hidden="true" /><label className={styles.srOnly} htmlFor={searchId}>Search {label.toLowerCase()}</label><input id={searchId} type="search" value={query} onChange={event => setQuery(event.target.value)} placeholder={`Search ${label.toLowerCase()}`} autoComplete="off" disabled={disabled} /></div>
        <div className={styles.pickerOptions} role="group" aria-label={label}>
          {filtered.map(option => <label key={option.value} className={`${styles.pickerOption} ${selected.includes(option.value) ? styles.pickerSelected : ""}`}>
            <input type={multiple ? "checkbox" : "radio"} name={optionId} checked={selected.includes(option.value)} onChange={() => choose(option.value)} disabled={disabled} />
            <span><strong>{option.label}</strong>{option.description && <small>{option.description}</small>}{option.availability && <span className={styles.optionAvailability}>{option.availability}</span>}</span>
          </label>)}
          {!filtered.length && <p className={styles.noResults}>No matches. Try a different search.</p>}
        </div>
        {multiple && <button className={styles.pickerDone} type="button" onClick={() => { setOpen(false); summary.current?.focus(); }}>Done selecting</button>}
      </div>
    </details>
    {multiple && chosen.length > 0 && <ul className={styles.chips} aria-label={`Selected ${label.toLowerCase()}`}>{chosen.map(option => <li key={option.value}><span>{option.label}</span><button type="button" disabled={disabled} aria-label={`Remove ${option.label}`} onClick={() => onChoose(option.value)}><X size={14} /></button></li>)}</ul>}
  </div>;
}

function summaryRows(answers: IntakeAnswers): { step: IntakeStep; label: string; value: string }[] {
  const rows: { step: IntakeStep; label: string; value: string }[] = [
    { step: "basics", label: "Name", value: answers.fullName || "Not added" },
    { step: "basics", label: "Phone", value: answers.phone || "Not added" },
    { step: "basics", label: "Immigration help for", value: answers.helpFor === "employees" ? "My employees" : answers.helpFor === "myself" ? "Myself or my family" : "Not selected" },
    { step: "visa", label: "Visa interest", value: visaLabel(answers.visaType) },
    { step: "birth", label: "Country of birth", value: answers.birthCountry === "OTHER" ? answers.birthCountryOther : countryName(answers.birthCountry) || "Not selected" },
    { step: "citizenships", label: "Citizenship", value: answers.citizenships.map(countryName).join(", ") || "Not selected" },
    { step: "background", label: "Professional field", value: answers.field || "Not added" },
    { step: "background", label: "Current or recent role", value: answers.role || "Not added" },
  ];
  if (answers.visaType === "eb1a") rows.push(
    { step: "criteria", label: "EB-1A criteria to explore", value: answers.criteriaUnsure ? "Not sure yet" : CRITERIA.filter(criterion => answers.criteria.includes(criterion.id)).map(criterion => criterion.title).join("; ") || "None selected" },
    { step: "criteria", label: "Major international award", value: awardLabel(answers.majorAward) },
  );
  if (answers.notes) rows.push({ step: "review", label: "Additional context", value: answers.notes });
  return rows;
}

export default function Onboarding({ accountName, initialName, initialEmail, signInPath, accountId, editMode = false }: { accountName: string; initialName: string; initialEmail: string; signInPath: string; accountId: string; editMode?: boolean }) {
  // Welcome the signed-in person, even when they prepare another applicant's case.
  const greeting = accountGreeting(accountName);
  const [caseState, setCaseState] = useState<CaseState | null>(null);
  const [answers, setAnswers] = useState<IntakeAnswers>({ ...blankAnswers, fullName: initialName });
  const [step, setStep] = useState<IntakeStep>("basics");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [sessionExpired, setSessionExpired] = useState(false);
  const [conflict, setConflict] = useState<CaseState | null>(null);
  const [conflictNeedsLoad, setConflictNeedsLoad] = useState(false);
  const [completed, setCompleted] = useState(false);
  const saveInFlight = useRef(false);
  const caseRef = useRef(caseState);
  caseRef.current = caseState;
  const heading = useRef<HTMLHeadingElement>(null);
  const savedAnswers = useRef<IntakeAnswers | null>(null);
  const currentAnswers = useRef(answers);
  const intakeComplete = useRef(false);
  currentAnswers.current = answers;
  intakeComplete.current = completed;

  const answersFromCase = useCallback((state: CaseState) => intakeAnswersForDisplay(state, initialName), [initialName]);
  const adoptSaved = useCallback((state: CaseState, requestedStep?: IntakeStep) => {
    const saved = answersFromCase(state);
    setCaseState(state); savedAnswers.current = saved; setAnswers(saved);
    const savedSteps = getIntakeSteps(saved.visaType);
    const savedStep = state.intake?.step ?? "basics";
    // Explicit edits restart the visible questionnaire without rewinding saved
    // completion/progress. Conflict adoption keeps the active valid question.
    const visibleStep = editMode ? requestedStep ?? "basics" : savedStep;
    setStep(savedSteps.includes(visibleStep) && savedSteps.indexOf(visibleStep) <= savedSteps.indexOf(savedStep)
      ? visibleStep : savedSteps.includes(savedStep) ? savedStep : "visa");
    setCompleted(!editMode && !!state.intake?.completedAt); setConflict(null); setConflictNeedsLoad(false);
  }, [answersFromCase, editMode]);

  const loadCase = useCallback(async (signal?: AbortSignal) => {
    setLoading(true); setError(""); setSessionExpired(false);
    try {
      const response = await requestCase({ headers: { "X-Harness-Account": accountId }, signal });
      const result = response.data;
      if (!response.ok || !result.state || result.revision === undefined) {
        if (response.status === 401) setSessionExpired(true);
        throw new Error(response.status === 401 ? "Your session changed or expired. Sign in to this account again to continue." : result.error || "We couldn’t open your saved answers. Please try again.");
      }
      adoptSaved({ ...result.state, revision: result.revision });
    } catch (cause) {
      if (signal?.aborted) return;
      setError(cause instanceof Error ? cause.message : "We couldn’t open your saved answers. Please try again.");
    } finally { if (!signal?.aborted) setLoading(false); }
  }, [accountId, adoptSaved]);

  useEffect(() => { const controller = new AbortController(); void loadCase(controller.signal); return () => controller.abort(); }, [loadCase]);
  useEffect(() => {
    if (!loading && caseState) { heading.current?.focus({ preventScroll: true }); window.scrollTo({ top: 0, behavior: "instant" }); }
  }, [step, completed, loading, !!caseState]);
  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => {
      if (intakeComplete.current || (!saveInFlight.current && (!savedAnswers.current || equal(currentAnswers.current, savedAnswers.current)))) return;
      event.preventDefault(); event.returnValue = "";
    };
    window.addEventListener("beforeunload", warn); return () => window.removeEventListener("beforeunload", warn);
  }, []);

  function leaveIntake(event: MouseEvent<HTMLAnchorElement>) {
    if (saveInFlight.current) event.preventDefault();
    // The beforeunload guard protects unsaved answers; saved steps remain in the account.
  }
  function patch<K extends keyof IntakeAnswers>(key: K, value: IntakeAnswers[K]) { setAnswers(current => ({ ...current, [key]: value })); }
  function chooseVisa(value: IntakeAnswers["visaType"]) {
    setAnswers(current => ({ ...current, visaType: value, ...(value !== "eb1a" ? { criteria: [], criteriaUnsure: false, majorAward: "" as const } : {}) }));
  }
  function toggleCitizenship(value: string) {
    setAnswers(current => ({ ...current, citizenships: current.citizenships.includes(value) ? current.citizenships.filter(code => code !== value) : value === "STATELESS" ? [value] : [...current.citizenships.filter(code => code !== "STATELESS"), value] }));
  }
  function toggleCriterion(value: string) {
    setAnswers(current => ({ ...current, criteriaUnsure: false, criteria: current.criteria.includes(value) ? current.criteria.filter(code => code !== value) : [...current.criteria, value] }));
  }
  function editStep(value: IntakeStep) { if (saving || conflict || conflictNeedsLoad) return; setCompleted(false); setStep(value); setError(""); }

  async function loadLatestForComparison() {
    setConflictNeedsLoad(true); setSessionExpired(false);
    try {
      const response = await requestCase({ headers: { "X-Harness-Account": accountId } });
      const result = response.data;
      if (!response.ok || !result.state || result.revision === undefined) {
        if (response.status === 401) setSessionExpired(true);
        throw new Error(response.status === 401 ? "Sign in to this account again to compare saved answers. Your draft is still here." : "We couldn’t load the latest answers. Your draft is still here. Please retry.");
      }
      setConflict({ ...result.state, revision: result.revision }); setConflictNeedsLoad(false);
      setError("Review the latest saved answers below before continuing.");
    } catch (cause) { setError(cause instanceof Error ? cause.message : "We couldn’t load the latest saved answers. Please retry."); }
  }

  async function saveStep(event?: FormEvent, latest?: CaseState) {
    event?.preventDefault();
    const base = latest ?? caseState;
    if (!base || saveInFlight.current || conflictNeedsLoad || (conflict && !latest)) return;
    saveInFlight.current = true; setSaving(true); setError(""); setSessionExpired(false);
    const previousSaved = savedAnswers.current;
    try {
      const updatingCompletedIntake = !!(base.intake?.completedAt || base.intake?.firstCompletedAt || (editMode && hasCompletedRequiredIntake(base)));
      const updated = updatingCompletedIntake ? applyIntakeEdit(base, step, answers) : applyIntakeStep(base, step, answers);
      const response = await requestCase({ method: "PUT", headers: { "Content-Type": "application/json", "X-Harness-Account": accountId }, body: JSON.stringify({ state: updated, expectedRevision: base.revision }) });
      const result = response.data;
      if (response.status === 409) {
        if (result.state && result.revision !== undefined) setConflict({ ...result.state, revision: result.revision });
        setError("Your case changed in another window. Your draft is still here. Compare the saved answers before continuing.");
        if (!result.state || result.revision === undefined) await loadLatestForComparison();
        return;
      }
      if (!response.ok || !result.state || result.revision === undefined) {
        if (response.status === 401) setSessionExpired(true);
        throw new Error(response.status === 401 ? "Your session changed or expired. Sign in to this account again. Your draft stays in this window." : result.error || "We couldn’t save this answer. Your draft is still here. Please try again.");
      }
      const acceptedState = { ...result.state, revision: result.revision };
      const accepted = answersFromCase(acceptedState);
      setCaseState(acceptedState); setConflict(null); setConflictNeedsLoad(false); savedAnswers.current = accepted;
      setAnswers(current => {
        if (step === "review") return accepted;
        let merged = { ...accepted };
        const owns = INTAKE_STEP_FIELDS[step] as readonly (keyof IntakeAnswers)[];
        for (const key of Object.keys(current) as (keyof IntakeAnswers)[]) {
          if (!owns.includes(key) && previousSaved && !equal(current[key], previousSaved[key])) Object.assign(merged, { [key]: current[key] });
        }
        merged = mergeIntakeStepAnswers(merged, accepted, step);
        if (merged.visaType !== "eb1a") { merged.criteria = []; merged.criteriaUnsure = false; merged.majorAward = ""; }
        return merged;
      });
      setCompleted(!editMode && !!acceptedState.intake?.completedAt);
      if (acceptedState.intake?.completedAt && (editMode ? step === "review" : updatingCompletedIntake || step === "review")) {
        currentAnswers.current = accepted; intakeComplete.current = true; saveInFlight.current = false;
        window.location.assign(editMode ? "/evidence-setup?edit=1" : "/evidence-setup"); return;
      } else if (updatingCompletedIntake && !editMode) {
        setStep(acceptedState.intake?.step ?? "review");
        currentAnswers.current = accepted;
        setAnswers(accepted);
      } else if (step !== "review") {
        const sequence = getIntakeSteps(accepted.visaType);
        setStep(sequence[Math.min(sequence.indexOf(step) + 1, sequence.length - 1)]);
      }
    } catch (cause) { setError(cause instanceof Error ? cause.message : "We couldn’t save this answer. Your draft is still here. Please try again."); }
    finally { saveInFlight.current = false; setSaving(false); }
  }

  function recordEvidenceError(cause: unknown) {
    if (cause instanceof EvidenceRequestError) {
      if (cause.status === 401) setSessionExpired(true);
      if (cause.status === 409) {
        if (cause.state && cause.revision !== undefined) setConflict({ ...cause.state, revision: cause.revision });
        else setConflictNeedsLoad(true);
      }
    }
    setError(cause instanceof Error ? cause.message : "Your file could not be saved. Please retry.");
  }
  async function recheckSession() {
    if (saveInFlight.current) return;
    saveInFlight.current = true; setSaving(true);
    try {
      const response = await requestCase({ headers: { "X-Harness-Account": accountId } });
      const result = response.data;
      if (!response.ok || !result.state || result.revision === undefined) throw new EvidenceRequestError(result.error || "Sign in to the same account, then check again.", response.status);
      setSessionExpired(false);
      if (result.state.id !== caseRef.current?.id || result.revision !== caseRef.current.revision) {
        setConflict({ ...result.state, revision: result.revision });
        setError("Your saved case changed. Compare it below; your draft answers are still here.");
      } else setError("");
    } catch (cause) { recordEvidenceError(cause); }
    finally { saveInFlight.current = false; setSaving(false); }
  }
  async function grantFileConsent() {
    const base = caseRef.current;
    if (!base || saveInFlight.current || conflict || conflictNeedsLoad || sessionExpired) throw new Error("Resolve the current save or session message before continuing.");
    if (base.consent) return;
    saveInFlight.current = true; setSaving(true); setError("");
    try {
      const response = await requestCase({ method: "PUT", headers: { "Content-Type": "application/json", "X-Harness-Account": accountId }, body: JSON.stringify({ state: { ...base, consent: true }, expectedRevision: base.revision }) });
      const result = response.data;
      if (!response.ok || !result.state || result.revision === undefined) throw new EvidenceRequestError(result.error || "Consent could not be saved. Please retry.", response.status, result.state, result.revision);
      const accepted = { ...result.state, revision: result.revision };
      caseRef.current = accepted; setCaseState(accepted);
    } catch (cause) { recordEvidenceError(cause); throw cause; }
    finally { saveInFlight.current = false; setSaving(false); }
  }
  async function retainIntakeFile(file: File, signal?: AbortSignal) {
    if (signal?.aborted) throw new DOMException("Canceled", "AbortError");
    const base = caseRef.current;
    if (!base || saveInFlight.current || conflict || conflictNeedsLoad || sessionExpired) throw new Error("Resolve the current save or session message before uploading.");
    if (!base.consent) throw new Error("Save file storage consent before uploading.");
    saveInFlight.current = true; setSaving(true); setError("");
    try {
      const result = await uploadEvidenceFile(file, accountId, base);
      if (caseRef.current?.id !== base.id) throw new Error("Your case changed. This upload stays with its original case.");
      caseRef.current = result.state; setCaseState(result.state);
      // Preserve unsaved answers and the current intake step.
      return result.state.documents.find(document => document.objectId === result.document.objectId) ?? result.document;
    } catch (cause) { recordEvidenceError(cause); throw cause; }
    finally { saveInFlight.current = false; setSaving(false); }
  }

  const sequence = getIntakeSteps(answers.visaType);
  const position = Math.max(sequence.indexOf(step), 0);
  const blocked = saving || !!conflict || conflictNeedsLoad;
  const conflictSteps = conflict ? getIntakeSteps(answersFromCase(conflict).visaType) : [];
  const conflictCanRetry = !!conflict && conflictSteps.includes(step)
    && conflictSteps.indexOf(step) <= conflictSteps.indexOf(conflict.intake?.step ?? "basics");
  const hasDraftChanges = !!savedAnswers.current && !equal(answers, savedAnswers.current);
  const savedReview = caseState ? answersFromCase(caseState) : answers;
  const activeRows = summaryRows(step === "review" ? { ...savedReview, notes: answers.notes } : answers);
  const updatingCompletedIntake = !!(caseState?.intake?.completedAt || caseState?.intake?.firstCompletedAt || (editMode && caseState && hasCompletedRequiredIntake(caseState)));
  const isEB1A = answers.visaType === "eb1a";
  const coreSaved = !!caseState && hasCompletedRequiredIntake(caseState);
  const requiredStep = REQUIRED_INTAKE_STEPS.includes(step);
  const canLeaveIntake = coreSaved && (!editMode || !requiredStep);
  const exitPath = editMode ? "/evidence-setup?edit=1" : "/evidence-setup";
  const saveAction = step === "review" ? "Finish intake" : updatingCompletedIntake && !editMode ? "Save changes" : "Next";

  return <EvidenceLibraryProvider value={{ documents: caseState?.documents ?? [], folders: caseState?.folders ?? [], mode: "personal", caseId: caseState?.id ?? "loading", accountId, consent: !!caseState?.consent, disabled: loading || blocked || sessionExpired, upload: retainIntakeFile, read: (document, signal) => readEvidenceFile(document, accountId, caseState?.id ?? "", signal), grantConsent: grantFileConsent }}><div className={styles.setup}>
    <a className={styles.skipLink} href="#intake-form">Skip to intake</a>
    <main className={styles.main}>
      <section className={styles.content}>
      <header className={styles.header}>
        {editMode ? <a className={styles.brand} href="/workspace?view=overview" onClick={leaveIntake} aria-disabled={saving} aria-label="Harness Law overview"><BrandLogo /></a> : <span className={styles.brand}><BrandLogo /></span>}
        {editMode && <a className={styles.headerBack} href="/workspace?view=overview" onClick={leaveIntake} aria-disabled={saving}><ArrowLeft size={16} aria-hidden="true" /><span>Back to overview</span></a>}
      </header>
      <div className={styles.contentInner} id="intake-form" tabIndex={-1}>
      <div className={styles.progressHeader}><span>{completed || editMode ? "YOUR INTAKE" : "A LITTLE ABOUT YOU"}</span><span>{completed ? "Answers saved" : `Step ${position + 1} of ${sequence.length}`}</span></div>
      <div className={styles.progressTrack} role="progressbar" aria-label="Intake progress" aria-valuemin={0} aria-valuemax={sequence.length} aria-valuenow={completed ? sequence.length : position + 1} aria-valuetext={completed ? "Intake complete" : `Step ${position + 1} of ${sequence.length}: ${INTAKE_STEP_LABELS[step]}`}>{sequence.map((item, index) => <span key={item} className={completed || index <= position ? styles.filledSegment : undefined} />)}</div>

      {loading && <section className={styles.card}><div className={styles.loading} aria-live="polite"><Loader2 className={styles.spinner} size={28} /><h1>Getting your intake ready…</h1><p>We’ll pick up from your saved answers.</p></div></section>}
      {!loading && !caseState && <section className={`${styles.card} ${styles.loadError}`}><h1>Let’s try that again.</h1><p role="alert">{error}</p>{sessionExpired ? <a className={styles.primary} href={signInPath} target="_top">Sign in to your account</a> : <button className={styles.primary} onClick={() => void loadCase()}>Retry loading your answers</button>}<a className={styles.quietLink} href="/">Back to home</a></section>}

      {!loading && caseState && !completed && <form onSubmit={event => void saveStep(event)} className={styles.card}>
        <div className={styles.cardTop}><span className={styles.sectionLabel}>{INTAKE_STEP_LABELS[step]} <span className={styles.stepRequirement}>{requiredStep ? "Required" : "Optional"}</span></span><span className={styles.savedLabel}>{!hasDraftChanges && <Check size={14} />}{saving ? "Saving…" : hasDraftChanges ? "Unsaved answers" : caseState.intake ? "Progress saved" : "Signed in"}</span></div>
        <div className={styles.stepHeading}><h1 ref={heading} tabIndex={-1}>{step === "basics" ? greeting : headings[step].title}</h1><p>{step === "basics" ? "Welcome to your workspace. Let’s start with a few details about the person you’re preparing for." : headings[step].description}</p></div>
        <details key={`import-${step}`} className={styles.documentImport}>
          <summary><FileText size={17} aria-hidden="true" /><span>Fill from documents <em>Optional</em></span><ChevronDown size={16} aria-hidden="true" /></summary>
          <div className={styles.importBody}><FileFormImport compact={false} contextKey={`${accountId}:${caseState.id}:${step}`} fields={intakeImportFields(step)} values={{ ...answers }} disabled={blocked || sessionExpired} saveNote={`Only answers on this step are filled. Review them, then choose ${saveAction} to save this step.`} onApply={values => setAnswers(current => applyIntakeImportPatch(current, step, values))} /></div>
        </details>
        <fieldset className={styles.fields} disabled={saving}>
          <legend className={styles.srOnly}>{INTAKE_STEP_LABELS[step]}</legend>
          {step === "basics" && <>
            <label className={styles.field}><span>Full name</span><input name="full-name" autoComplete="name" required maxLength={500} value={answers.fullName} onChange={event => patch("fullName", event.target.value)} placeholder="Applicant’s full name" /><small>For you, a family member, or an employee.</small></label>
            <label className={styles.field}><span>Phone number <em>Optional</em></span><input type="tel" name="phone" autoComplete="tel" maxLength={100} value={answers.phone} onChange={event => patch("phone", event.target.value)} placeholder="Include your country code" /></label>
            <div className={styles.questionLabel}>I need immigration help for…</div>
            <div className={styles.twoOptions}>{([{ id: "myself", label: "Myself or my family" }, { id: "employees", label: "My employees" }] as const).map(option => <label key={option.id} className={`${styles.choice} ${answers.helpFor === option.id ? styles.selected : ""}`}><input type="radio" name="help-for" required checked={answers.helpFor === option.id} onChange={() => patch("helpFor", option.id)} /><span>{option.label}</span></label>)}</div>
          </>}
          {step === "visa" && <>
            <p className={styles.visaScope}>Preparation tools are currently available for EB-1A. You can save another visa interest, but its preparation workflow is not available yet.</p>
            <Picker key="visa-picker" label="Visa interest" placeholder="Select a visa or choose Not sure yet" options={VISA_OPTIONS.map(option => ({ value: option.id, label: option.label, description: option.description, availability: option.id === "eb1a" ? "Preparation workspace available" : "Save interest only" }))} selected={answers.visaType ? [answers.visaType] : []} disabled={saving} onChoose={value => { const option = VISA_OPTIONS.find(item => item.id === value); if (option) chooseVisa(option.id); }} />
            {answers.visaType && <aside className={styles.visaSelectionNote} aria-live="polite"><strong>{answers.visaType === "eb1a" ? "Your EB-1A workspace is available." : "This choice saves your interest only."}</strong><p>{answers.visaType === "eb1a" ? "After intake, you can add evidence, explore criteria, and prepare your working draft." : "Continue to save your background and organize evidence. The case-building tools currently support EB-1A; choosing this interest does not create a preparation workflow for it."}</p></aside>}
          </>}
          {step === "birth" && <>
            <Picker key="birth-picker" label="Country of birth" placeholder="Select your country of birth" options={BIRTH_COUNTRIES.map(country => ({ value: country.code, label: country.name }))} selected={answers.birthCountry ? [answers.birthCountry] : []} disabled={saving} onChoose={value => { patch("birthCountry", value); if (value !== "OTHER") patch("birthCountryOther", ""); }} />
            {answers.birthCountry === "OTHER" && <label className={styles.field}><span>Country or territory as recorded at birth</span><input required maxLength={200} value={answers.birthCountryOther} onChange={event => patch("birthCountryOther", event.target.value)} placeholder="Enter the country or territory" /></label>}
          </>}
          {step === "citizenships" && <>
            <Picker key="citizenships-picker" label="Citizenships" placeholder="Select countries" options={CITIZENSHIP_OPTIONS.map(country => ({ value: country.code, label: country.name }))} selected={answers.citizenships} multiple disabled={saving} onChoose={toggleCitizenship} />
            <p className={styles.helpText}>Choose all that apply. If you have no citizenship, select “Stateless / no citizenship.”</p>
            {answers.visaType === "e1" && <aside className={styles.guidance}><strong>A note about E-1 treaty traders</strong><p>E-1 generally requires nationality of a treaty country and qualifying international trade. Select all your citizenships, even if your country is not listed. You can continue and save your answers.</p><a href="https://travel.state.gov/content/travel/en/us-visas/visa-information-resources/fees/treaty.html" target="_blank" rel="noopener noreferrer">View the official E-1 treaty-country list and qualifications</a></aside>}
          </>}
          {step === "background" && <>
            <label className={styles.field}><span>Professional field</span><input name="professional-field" autoComplete="off" list="professional-fields" required maxLength={500} value={answers.field} onChange={event => patch("field", event.target.value)} placeholder="e.g. Technology and engineering" /></label>
            <datalist id="professional-fields"><option value="Science and research" /><option value="Technology and engineering" /><option value="Arts and creative work" /><option value="Business and entrepreneurship" /><option value="Education" /><option value="Athletics" /></datalist>
            <label className={styles.field}><span>Current or most recent role</span><input name="professional-role" autoComplete="organization-title" required maxLength={500} value={answers.role} onChange={event => patch("role", event.target.value)} placeholder="e.g. Software engineer" /><small>If you’re studying, between roles, or applying for someone else, tell us that here.</small></label>
          </>}
          {step === "criteria" && <>
            <Picker key="criteria-picker" label="EB-1A criteria" placeholder="Select the criteria that may apply" options={CRITERIA.map(criterion => ({ value: criterion.id, label: criterion.title, description: criterion.description }))} selected={answers.criteria} multiple disabled={saving} onChoose={toggleCriterion} />
            <label className={styles.unsure}><input type="checkbox" checked={answers.criteriaUnsure} onChange={event => setAnswers(current => ({ ...current, criteriaUnsure: event.target.checked, ...(event.target.checked ? { criteria: [] } : {}) }))} /><span>I’m not sure which criteria apply yet</span></label>
            <div className={styles.awardQuestion}><h2>Have you received a major, internationally recognized award?</h2><p>This is a separate evidence route, distinct from the ten criteria above.</p><div className={styles.awardOptions}>{([{ id: "yes", label: "Yes" }, { id: "no", label: "No" }, { id: "unsure", label: "Not sure" }] as const).map(option => <label key={option.id} className={`${styles.choice} ${answers.majorAward === option.id ? styles.selected : ""}`}><input type="radio" name="major-award" required checked={answers.majorAward === option.id} onChange={() => patch("majorAward", option.id)} /><span>{option.label}</span></label>)}</div></div>
            <p className={styles.helpText}>You can continue while you’re still exploring. <a href={GUIDANCE_URL} target="_blank" rel="noopener noreferrer">Read the USCIS EB-1A guidance</a>.</p>
          </>}
          {step === "review" && <>
            <dl className={styles.summary}>{activeRows.filter(row => row.step !== "review").map(row => <div key={row.label}><dt>{row.label}</dt><dd>{row.value}</dd><button type="button" disabled={blocked} onClick={() => editStep(row.step)} aria-label={`Edit ${row.label.toLowerCase()}`}>Edit</button></div>)}</dl>
            <label className={styles.field}><span>Anything else we should know? <em>Optional</em></span><textarea rows={4} maxLength={3000} value={answers.notes} onChange={event => patch("notes", event.target.value)} placeholder="Your plans, timeline, or questions you want to explore" /><small>{answers.notes.length.toLocaleString()} / 3,000 characters</small></label>
            <p className={styles.factNote}><ShieldCheck size={18} /><span>Your answers personalize your preparation. Case facts and evidence still need review.</span></p>
          </>}
        </fieldset>
        {error && <div className={styles.error} role="alert"><p>{error}</p>{sessionExpired && <><a href={signInPath} target="_blank" rel="noopener noreferrer">Sign in again (new tab)</a><p>Then return here. Use the same account and sign-in method.</p><button type="button" disabled={saving} onClick={() => void recheckSession()}>Check sign-in</button></>}{conflictNeedsLoad && <button type="button" disabled={saving} onClick={() => void loadLatestForComparison()}>Load latest saved answers</button>}</div>}
        {conflict && <section className={styles.conflict} aria-label="Compare saved intake"><h2>Latest saved answers</h2><dl>{summaryRows(answersFromCase(conflict)).map(row => <div key={row.label}><dt>{row.label}</dt><dd>{row.value}</dd></div>)}</dl><p>{!conflictCanRetry ? "The saved visa choice or intake progress changed. Continue from the saved answers to answer the questions in the updated flow. Your draft remains above for you to copy before replacing it." : step === "review" ? "Finishing uses the saved answers above and the additional context you entered. Use saved answers to review them first, or finish with those answers." : "Your draft remains above. Retry saves only this question onto the latest case. Use saved answers replaces this window’s draft with the latest saved intake."}</p><div className={styles.conflictActions}><button type="button" className={styles.secondary} disabled={saving} onClick={() => { adoptSaved(conflict, editMode ? step : undefined); setError(""); }}>Use saved answers</button>{conflictCanRetry && <button type="button" className={styles.primary} disabled={saving} onClick={() => void saveStep(undefined, conflict)}>{step === "review" ? "Finish with saved answers" : "Keep this answer and retry"}</button>}</div></section>}
        <div className={styles.actions}><div className={styles.actionButtons}>{position > 0 && <button type="button" className={styles.back} disabled={blocked} onClick={() => editStep(sequence[position - 1])}><ArrowLeft size={16} aria-hidden="true" />Back</button>}<button type="submit" className={styles.primary} disabled={blocked}>{saving ? <><Loader2 className={styles.spinner} size={17} />Saving…</> : <>{saveAction}<ArrowRight size={17} aria-hidden="true" /></>}</button></div>{canLeaveIntake && <a className={styles.laterLink} href={exitPath} onClick={leaveIntake} aria-disabled={saving}>Finish optional steps later</a>}</div>
        <p className={styles.saveNote}>{editMode ? requiredStep ? "Review your saved answers. Each step saves when you choose Next; your existing evidence stays in place." : "Your required details are saved. Finish these optional questions now or continue to your evidence." : requiredStep ? "Complete steps 1–4 to continue. Each step saves when you choose Next." : "Your required details are saved. Finish these optional questions now or return from Overview later."}</p>
      </form>}

      {!loading && caseState && completed && <section className={styles.card}>
        <div className={styles.stepHeading}><h1 ref={heading} tabIndex={-1}>Your intake, at a glance.</h1><p>Your starting point, kept in one place. Edit any answer as your plans evolve.</p></div>
        <dl className={styles.summary}>{summaryRows(answers).map(row => <div key={row.label}><dt>{row.label}</dt><dd>{row.value}</dd><button type="button" onClick={() => editStep(row.step)} aria-label={`Edit ${row.label.toLowerCase()}`}>Edit</button></div>)}</dl>
        {!isEB1A && <p className={styles.helpText}>Your {visaLabel(answers.visaType)} interest is saved. The preparation tools currently focus on EB-1A.</p>}
        <div className={styles.completionActions}><a className={styles.primary} href={exitPath} onClick={leaveIntake}>Continue to evidence<ArrowRight size={17} aria-hidden="true" /></a><button className={styles.back} type="button" onClick={() => editStep("review")}>Edit additional details</button></div>
      </section>}
      </div>
      <footer className={styles.footer}><ShieldCheck size={15} aria-hidden="true" /><span>Private to your account{initialEmail && <span className={styles.accountEmail}> · {initialEmail}</span>}</span></footer>
      </section>
      <aside className={styles.journey} aria-label="Build with confidence">
        <div className={styles.journeyInner}>
          <div className={styles.journeyIntro}>
            <p className={styles.journeyEyebrow}>BUILD WITH CONFIDENCE</p>
            <h2>{completed || step === "review" ? <>Ready for your<span>next step.</span></> : step === "background" || step === "criteria" ? <>Your experience.<span>A clearer story.</span></> : step === "visa" ? <>Your ambitions.<span>A direction.</span></> : <>Every detail.<span>Part of your story.</span></>}</h2>
            <p>A little context now. A more focused place to build, evaluate, and prepare your case.</p>
          </div>
          <div className={styles.illustration} aria-hidden="true">
            <div className={styles.orbit} /><div className={styles.dotField} />
            <div className={styles.paperBack} />
            <div className={styles.puzzleFloat}><BrandMark /></div>
            <div className={styles.caseCard}>
              <div className={styles.caseCardHeader}><span className={styles.folderIcon}><FolderOpen size={22} /></span><span><small>YOUR PREPARATION</small><strong>A place for the full picture.</strong></span><span className={styles.cardDots}>···</span></div>
              <div className={styles.storyLine} /><div className={styles.storyLineShort} />
              <div className={styles.milestones}>
                <div><span className={styles.milestoneIcon}><UserRound size={19} /></span><span><strong>Your background</strong><small>Start with what makes you, you.</small></span><span className={styles.milestoneCheck}><Check size={14} /></span></div>
                <div><span className={styles.milestoneIcon}><FolderOpen size={19} /></span><span><strong>Your evidence</strong><small>Bring the important pieces together.</small></span><span className={styles.emptyCheck} /></div>
                <div><span className={styles.milestoneIcon}><FileCheck2 size={19} /></span><span><strong>Your case</strong><small>Build, refine, and make it your own.</small></span><span className={styles.emptyCheck} /></div>
              </div>
              <div className={styles.caseCardFoot}><span /><span /><span /></div>
            </div>
            <div className={styles.floatingNote}><span><Check size={17} /></span>Your story. In your hands.</div>
            <svg className={styles.thread} viewBox="0 0 210 95" fill="none"><path d="M2 40C40 83 88 68 79 28C69-17 40 7 68 49C99 94 157 96 154 57C152 26 127 36 140 65C151 88 180 93 208 67" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" /></svg>
          </div>
          <p className={styles.journeyNote}>One introduction. Always yours to update.</p>
        </div>
      </aside>
    </main>
  </div></EvidenceLibraryProvider>;
}
