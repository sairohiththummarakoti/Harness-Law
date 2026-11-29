"use client";

import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from "react";
import { ArrowLeft, ArrowRight, Check, ChevronDown, FileCheck2, FolderOpen, Loader2, Search, ShieldCheck, UserRound, X } from "lucide-react";
import { createEmptyCase, type CaseState } from "@/lib/model";
import { applyIntakeStep, currentIntakeAnswers, currentIntakeStep, getIntakeSteps, INTAKE_STEP_FIELDS, type IntakeAnswers, type CurrentIntakeStep } from "@/lib/intake";
import { fieldCategories, INTAKE_STEP_LABELS, VISA_OPTIONS, USCIS_EB1_URL, USCIS_O1_URL } from "@/lib/intake-catalog";
import { BIRTH_COUNTRIES, CITIZENSHIP_OPTIONS, COUNTRIES, countryName } from "@/lib/countries";
import { requestCase } from "@/lib/case-request";
import styles from "./setup.module.css";
import { BrandLogo, BrandMark } from "@/components/brand-logo";
import { accountGreeting } from "@/lib/account-greeting";

type Choice = { value: string; label: string; description?: string };
const headings: Record<CurrentIntakeStep, { title: string; description: string }> = {
  profile: { title: "Let’s start with you.", description: "Your personal and professional details, kept together in your profile." },
  countries: { title: "Where does your story begin?", description: "Your birthplace, where you live, and your citizenship are separate details." },
  address: { title: "Where can you receive mail?", description: "Add your current mailing address. You can update it from your profile at any time." },
  field: { title: "What is your field of expertise?", description: "Choose a broad category, then describe the specific work you do." },
};
const equal = (left: unknown, right: unknown) => JSON.stringify(left) === JSON.stringify(right);

function Picker({ label, placeholder, options, selected, multiple = false, disabled = false, onChoose }: { label: string; placeholder: string; options: Choice[]; selected: string[]; multiple?: boolean; disabled?: boolean; onChoose: (value: string) => void }) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const container = useRef<HTMLDivElement>(null);
  const summary = useRef<HTMLElement>(null);
  const searchId = useId();
  const optionId = useId();
  const chosen = options.filter(option => selected.includes(option.value));
  const filtered = options.filter(option => `${option.label} ${option.description ?? ""}`.toLowerCase().includes(query.trim().toLowerCase()));
  useEffect(() => {
    if (!open) return;
    const dismiss = (event: Event) => {
      if (event.target instanceof Node && !container.current?.contains(event.target)) { setOpen(false); setQuery(""); }
    };
    document.addEventListener("pointerdown", dismiss);
    document.addEventListener("focusin", dismiss);
    return () => { document.removeEventListener("pointerdown", dismiss); document.removeEventListener("focusin", dismiss); };
  }, [open]);
  useEffect(() => { if (disabled) setOpen(false); }, [disabled]);
  function choose(value: string) {
    onChoose(value);
    if (!multiple) { setOpen(false); setQuery(""); summary.current?.focus(); }
  }
  return <div className={styles.picker} ref={container}>
    <span className={styles.pickerLabel}>{label}</span>
    <details open={open} onKeyDown={event => { if (event.key === "Escape") { event.preventDefault(); setOpen(false); setQuery(""); summary.current?.focus(); } }}>
      <summary ref={summary} aria-disabled={disabled} aria-controls={optionId} aria-expanded={open} onClick={event => { event.preventDefault(); if (!disabled) setOpen(value => !value); }}><span>{chosen.length ? multiple ? `${chosen.length} selected` : chosen[0].label : placeholder}</span><ChevronDown size={20} aria-hidden="true" /></summary>
      <div className={styles.pickerPanel} id={optionId}>
        <div className={styles.search}><Search size={18} aria-hidden="true" /><label className={styles.srOnly} htmlFor={searchId}>Search {label.toLowerCase()}</label><input id={searchId} type="search" value={query} onChange={event => setQuery(event.target.value)} placeholder={`Search ${label.toLowerCase()}`} autoComplete="off" disabled={disabled} /></div>
        <div className={styles.pickerOptions} role="group" aria-label={label}>
          {filtered.map(option => multiple ? <label key={option.value} className={`${styles.pickerOption} ${selected.includes(option.value) ? styles.pickerSelected : ""}`}>
            <input type="checkbox" name={optionId} checked={selected.includes(option.value)} onChange={() => choose(option.value)} disabled={disabled} />
            <span><strong>{option.label}</strong>{option.description && <small>{option.description}</small>}</span>
          </label> : <button key={option.value} type="button" className={`${styles.pickerOption} ${styles.pickerOptionButton} ${selected.includes(option.value) ? styles.pickerSelected : ""}`} aria-pressed={selected.includes(option.value)} onClick={() => choose(option.value)} disabled={disabled}>
            <span className={styles.selectionIndicator} aria-hidden="true">{selected.includes(option.value) && <Check size={13} />}</span>
            <span><strong>{option.label}</strong>{option.description && <small>{option.description}</small>}</span>
          </button>)}
          {!filtered.length && <p className={styles.noResults}>No matches. Try a different search.</p>}
        </div>
        {multiple && <button className={styles.pickerDone} type="button" onClick={() => { setOpen(false); setQuery(""); summary.current?.focus(); }}>Done selecting</button>}
      </div>
    </details>
    {multiple && chosen.length > 0 && <ul className={styles.chips} aria-label={`Selected ${label.toLowerCase()}`}>{chosen.map(option => <li key={option.value}><span>{option.label}</span><button type="button" disabled={disabled} aria-label={`Remove ${option.label}`} onClick={() => onChoose(option.value)}><X size={14} /></button></li>)}</ul>}
  </div>;
}

export default function Onboarding({ accountName, initialName, initialEmail, signInPath, accountId, editMode = false }: { accountName: string; initialName: string; initialEmail: string; signInPath: string; accountId: string; editMode?: boolean }) {
  const [caseState, setCaseState] = useState<CaseState | null>(null);
  const [answers, setAnswers] = useState<IntakeAnswers>(() => currentIntakeAnswers(createEmptyCase(), initialName, initialEmail));
  const [step, setStep] = useState<CurrentIntakeStep>("profile");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [sessionExpired, setSessionExpired] = useState(false);
  const [conflict, setConflict] = useState<CaseState | null>(null);
  const [conflictNeedsLoad, setConflictNeedsLoad] = useState(false);
  const saveInFlight = useRef(false);
  const savedAnswers = useRef<IntakeAnswers | null>(null);
  const currentAnswers = useRef(answers);
  const heading = useRef<HTMLHeadingElement>(null);
  currentAnswers.current = answers;
  const answersFromCase = useCallback((state: CaseState) => currentIntakeAnswers(state, initialName, initialEmail), [initialName, initialEmail]);
  const adoptSaved = useCallback((state: CaseState, requestedStep?: CurrentIntakeStep) => {
    const saved = answersFromCase(state);
    setCaseState(state); savedAnswers.current = saved; setAnswers(saved);
    const savedStep = currentIntakeStep(state);
    const sequence = getIntakeSteps();
    setStep(requestedStep && sequence.indexOf(requestedStep) <= sequence.indexOf(savedStep) ? requestedStep : editMode ? "profile" : savedStep);
    setConflict(null); setConflictNeedsLoad(false);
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
    } catch (cause) { if (!signal?.aborted) setError(cause instanceof Error ? cause.message : "We couldn’t open your saved answers."); }
    finally { if (!signal?.aborted) setLoading(false); }
  }, [accountId, adoptSaved]);
  useEffect(() => { const controller = new AbortController(); void loadCase(controller.signal); return () => controller.abort(); }, [loadCase]);
  useEffect(() => { if (!loading && caseState) { heading.current?.focus({ preventScroll: true }); window.scrollTo({ top: 0, behavior: "instant" }); } }, [step, loading, !!caseState]);
  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => {
      if (!saveInFlight.current && (!savedAnswers.current || equal(currentAnswers.current, savedAnswers.current))) return;
      event.preventDefault(); event.returnValue = "";
    };
    window.addEventListener("beforeunload", warn); return () => window.removeEventListener("beforeunload", warn);
  }, []);
  function patch<K extends keyof IntakeAnswers>(key: K, value: IntakeAnswers[K]) { setAnswers(current => ({ ...current, [key]: value })); }
  function toggleCitizenship(value: string) {
    setAnswers(current => ({ ...current, citizenships: current.citizenships.includes(value) ? current.citizenships.filter(code => code !== value) : value === "STATELESS" ? [value] : [...current.citizenships.filter(code => code !== "STATELESS"), value] }));
  }
  async function loadLatestForComparison() {
    setConflictNeedsLoad(true);
    try {
      const response = await requestCase({ headers: { "X-Harness-Account": accountId } });
      if (!response.ok || !response.data.state || response.data.revision === undefined) throw new Error("We couldn’t load the latest answers. Your draft is still here.");
      setConflict({ ...response.data.state, revision: response.data.revision }); setConflictNeedsLoad(false);
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Please retry loading the latest answers."); }
  }
  async function saveStep(event?: FormEvent, latest?: CaseState) {
    event?.preventDefault();
    const base = latest ?? caseState;
    if (!base || saveInFlight.current || conflictNeedsLoad || (conflict && !latest)) return;
    saveInFlight.current = true; setSaving(true); setError(""); setSessionExpired(false);
    const previous = savedAnswers.current;
    try {
      const updated = applyIntakeStep(base, step, answers);
      const response = await requestCase({ method: "PUT", headers: { "Content-Type": "application/json", "X-Harness-Account": accountId }, body: JSON.stringify({ state: updated, expectedRevision: base.revision }) });
      const result = response.data;
      if (response.status === 409) {
        setError("Your case changed in another window. Your draft is still here. Compare the saved answers before continuing.");
        if (result.state && result.revision !== undefined) setConflict({ ...result.state, revision: result.revision }); else await loadLatestForComparison();
        return;
      }
      if (!response.ok || !result.state || result.revision === undefined) {
        if (response.status === 401) setSessionExpired(true);
        throw new Error(result.error || "We couldn’t save your answers. Please try again.");
      }
      const acceptedState = { ...result.state, revision: result.revision };
      const accepted = answersFromCase(acceptedState);
      setCaseState(acceptedState); savedAnswers.current = accepted; setConflict(null); setConflictNeedsLoad(false);
      if (step === "field" && acceptedState.intake?.completedAt) {
        currentAnswers.current = accepted; setAnswers(accepted); saveInFlight.current = false;
        window.location.assign(editMode ? "/evidence-setup?edit=1" : "/evidence-setup"); return;
      }
      setAnswers(current => {
        const merged = { ...accepted };
        for (const key of Object.keys(current) as (keyof IntakeAnswers)[]) {
          if (!INTAKE_STEP_FIELDS[step].includes(key) && previous && !equal(current[key], previous[key])) Object.assign(merged, { [key]: current[key] });
        }
        return merged;
      });
      const sequence = getIntakeSteps(); setStep(sequence[Math.min(sequence.indexOf(step) + 1, sequence.length - 1)]);
    } catch (cause) { setError(cause instanceof Error ? cause.message : "We couldn’t save your answers."); }
    finally { saveInFlight.current = false; setSaving(false); }
  }
  const sequence = getIntakeSteps();
  const position = sequence.indexOf(step);
  const blocked = saving || !!conflict || conflictNeedsLoad || sessionExpired;
  const hasChanges = !!savedAnswers.current && !equal(answers, savedAnswers.current);
  const categories = fieldCategories(answers.visaType);
  const selectedCategory = categories.find(category => category.id === answers.fieldCategory);
  const conflictCanRetry = !!conflict && sequence.indexOf(step) <= sequence.indexOf(currentIntakeStep(conflict));

  return <div className={styles.setup}>
    <a className={styles.skipLink} href="#intake-form">Skip to intake</a>
    <main className={styles.main}>
      <section className={styles.content}>
        <header className={styles.header}><span className={styles.brand}><BrandLogo /></span>{editMode && <a className={styles.headerBack} href="/workspace?view=overview" onClick={event => { if (saving) event.preventDefault(); }} aria-disabled={saving}><ArrowLeft size={16} /><span>Back to overview</span></a>}</header>
        <div className={styles.contentInner} id="intake-form" tabIndex={-1}>
          <div className={styles.progressHeader}><span>{editMode ? "YOUR INTAKE" : "A LITTLE ABOUT YOU"}</span><span>Step {position + 1} of 4</span></div>
          <div className={styles.progressTrack} role="progressbar" aria-label="Intake progress" aria-valuemin={0} aria-valuemax={4} aria-valuenow={position + 1} aria-valuetext={`Step ${position + 1} of 4: ${INTAKE_STEP_LABELS[step]}`}>{sequence.map((item, index) => <span key={item} className={index <= position ? styles.filledSegment : undefined} />)}</div>
          {loading && <section className={styles.loading} aria-live="polite"><Loader2 className={styles.spinner} size={28} /><h1>Getting your intake ready…</h1><p>We’ll pick up from your saved answers.</p></section>}
          {!loading && !caseState && <section className={styles.loadError}><h1>Let’s try that again.</h1><p role="alert">{error}</p>{sessionExpired ? <a className={styles.primary} href={signInPath} target="_top">Sign in to your account</a> : <button className={styles.primary} onClick={() => void loadCase()}>Retry loading your answers</button>}</section>}
          {!loading && caseState && <form onSubmit={event => void saveStep(event)} className={styles.card}>
            <div className={styles.cardTop}><span className={styles.sectionLabel}>{INTAKE_STEP_LABELS[step]}</span><span className={styles.savedLabel}>{!hasChanges && <Check size={14} />}{saving ? "Saving…" : hasChanges ? "Unsaved answers" : caseState.intake ? "Progress saved" : "Signed in"}</span></div>
            <div className={styles.stepHeading}><h1 ref={heading} tabIndex={-1}>{step === "profile" && !editMode ? accountGreeting(accountName) : headings[step].title}</h1><p>{headings[step].description}</p></div>
            <fieldset className={styles.fields} disabled={blocked}>
              <legend className={styles.srOnly}>{INTAKE_STEP_LABELS[step]}</legend>
              {step === "profile" && <>
                <h2 className={styles.formSection}>Personal details</h2>
                <div className={styles.fieldGrid}>
                  <label className={styles.field}><span>Full legal name</span><input autoComplete="name" required maxLength={500} value={answers.fullName} onChange={event => patch("fullName", event.target.value)} /></label>
                  <label className={styles.field}><span>Preferred name <em>If different</em></span><input autoComplete="nickname" maxLength={500} value={answers.preferredName ?? ""} onChange={event => patch("preferredName", event.target.value)} /></label>
                  <label className={styles.field}><span>Contact email</span><input type="email" autoComplete="email" required maxLength={500} value={answers.email ?? ""} onChange={event => patch("email", event.target.value)} /></label>
                  <label className={styles.field}><span>Phone number</span><input type="tel" autoComplete="tel" required maxLength={100} value={answers.phone} onChange={event => patch("phone", event.target.value)} placeholder="Include country code" /></label>
                </div>
                <label className={styles.field}><span>Prior names <em>If applicable</em></span><input maxLength={50000} value={answers.priorNames ?? ""} onChange={event => patch("priorNames", event.target.value)} placeholder="Leave blank if you have no prior names" /></label>
                <div className={styles.questionLabel}>I’m preparing for…</div>
                <div className={styles.twoOptions}>{([{ id: "myself", label: "Myself or my family" }, { id: "employees", label: "My employees" }] as const).map(option => <label key={option.id} className={styles.choice}><input type="radio" name="help-for" required checked={answers.helpFor === option.id} onChange={() => patch("helpFor", option.id)} /><span>{option.label}</span></label>)}</div>
                <div className={styles.questionLabel}>Visa interest</div>
                <div className={styles.visaOptions}>{VISA_OPTIONS.map(option => <label key={option.id} className={`${styles.choice} ${styles.visaChoice} ${answers.visaType === option.id ? styles.selected : ""}`}><input type="radio" name="visa-interest" required checked={answers.visaType === option.id} onChange={() => patch("visaType", option.id)} /><span><strong>{option.label}</strong><small>{option.description}</small></span></label>)}</div>
                {answers.visaType === "o1" && <p className={styles.helpText}>You can save your O-1 interest and organize evidence. Case drafting tools currently focus on EB-1A.</p>}
                <h2 className={styles.formSection}>Professional background</h2>
                <div className={styles.fieldGrid}>
                  <label className={styles.field}><span>Current or most recent role</span><input autoComplete="organization-title" required maxLength={500} value={answers.role} onChange={event => patch("role", event.target.value)} placeholder="Your role, or current situation" /></label>
                  <label className={styles.field}><span>Organization</span><input autoComplete="organization" required maxLength={500} value={answers.organization ?? ""} onChange={event => patch("organization", event.target.value)} placeholder="Organization or Independent" /></label>
                </div>
                <label className={styles.field}><span>Employment and research timeline</span><textarea rows={3} required maxLength={50000} value={answers.timeline ?? ""} onChange={event => patch("timeline", event.target.value)} placeholder="Key roles, organizations, and dates" /></label>
                <label className={styles.field}><span>Key accomplishments</span><textarea rows={3} required maxLength={50000} value={answers.achievements ?? ""} onChange={event => patch("achievements", event.target.value)} placeholder="A brief summary of your work and impact" /></label>
                <label className={styles.field}><span>Intended work in the United States</span><textarea rows={3} required maxLength={50000} value={answers.intendedWork ?? ""} onChange={event => patch("intendedWork", event.target.value)} placeholder="The work you plan to continue or pursue" /></label>
              </>}
              {step === "countries" && <>
                <Picker label="Country of birth" placeholder="Select country of birth" options={BIRTH_COUNTRIES.map(country => ({ value: country.code, label: country.name }))} selected={answers.birthCountry ? [answers.birthCountry] : []} disabled={blocked} onChoose={value => setAnswers(current => ({ ...current, birthCountry: value, birthCountryOther: value === "OTHER" ? current.birthCountryOther : "" }))} />
                {answers.birthCountry === "OTHER" && <label className={styles.field}><span>Country or territory as recorded at birth</span><input required maxLength={200} value={answers.birthCountryOther} onChange={event => patch("birthCountryOther", event.target.value)} /></label>}
                <Picker label="Country of residence" placeholder="Select where you currently live" options={COUNTRIES.map(country => ({ value: country.code, label: country.name }))} selected={answers.residenceCountry ? [answers.residenceCountry] : []} disabled={blocked} onChoose={value => patch("residenceCountry", value)} />
                <Picker label="Citizenships" placeholder="Select all citizenships" options={CITIZENSHIP_OPTIONS.map(country => ({ value: country.code, label: country.name }))} selected={answers.citizenships} multiple disabled={blocked} onChoose={toggleCitizenship} />
                <p className={styles.helpText}>Choose every citizenship you hold. If you have none, select “Stateless / no citizenship.”</p>
              </>}
              {step === "address" && <>
                <label className={styles.field}><span>Complete mailing address</span><textarea autoComplete="street-address" required rows={5} maxLength={50000} value={answers.address ?? ""} onChange={event => patch("address", event.target.value)} placeholder={"Street and apartment or unit, if applicable\nCity, state or province\nPostal code and country"} /><small>Include the address where you can reliably receive mail.</small></label>
                <p className={styles.helpText}>Country of residence: <strong>{countryName(answers.residenceCountry ?? "")}</strong></p>
              </>}
              {step === "field" && <>
                <Picker label="USCIS field category" placeholder="Select the closest category" options={categories.map(category => ({ value: category.id, label: category.label, description: answers.visaType === "o1" ? category.id === "arts" || category.id === "film-tv" ? "O-1B" : "O-1A" : undefined }))} selected={answers.fieldCategory ? [answers.fieldCategory] : []} disabled={blocked} onChoose={value => patch("fieldCategory", value)} />
                {selectedCategory && <Picker label="Explore specializations" placeholder="Choose an example or enter your own below" options={selectedCategory.examples.map(value => ({ value, label: value }))} selected={[answers.field]} disabled={blocked} onChoose={value => patch("field", value)} />}
                <label className={styles.field}><span>Your specific field of expertise</span><input required maxLength={500} value={answers.field} onChange={event => patch("field", event.target.value)} placeholder="e.g. Medical imaging and machine learning" /><small>Use your own description or refine an example above.</small></label>
                <p className={styles.helpText}>Broad categories follow <a href={answers.visaType === "o1" ? USCIS_O1_URL : USCIS_EB1_URL} target="_blank" rel="noopener noreferrer">USCIS {answers.visaType === "o1" ? "O-1" : "EB-1A"} guidance</a>. Specializations are examples to help describe your work, not a USCIS occupation list or an eligibility decision.</p>
              </>}
            </fieldset>
            {error && <div className={styles.error} role="alert"><p>{error}</p>{sessionExpired && <a href={signInPath} target="_top">Sign in again</a>}{conflictNeedsLoad && <button type="button" disabled={saving} onClick={() => void loadLatestForComparison()}>Load latest saved answers</button>}</div>}
            {conflict && <section className={styles.conflict} aria-label="Compare saved intake"><h2>This case has newer answers</h2><dl>{INTAKE_STEP_FIELDS[step].map(key => <div key={key}><dt>{key.replace(/([A-Z])/g, " $1")}</dt><dd>{String(answersFromCase(conflict)[key] ?? "Not added")}</dd></div>)}</dl><p>Your draft remains above. Use the saved answers, or keep this step’s answers and retry. Other steps stay unchanged.</p><div className={styles.conflictActions}><button type="button" className={styles.secondary} onClick={() => { adoptSaved(conflict, step); setError(""); }}>Use saved answers</button>{conflictCanRetry && <button type="button" className={styles.primary} disabled={saving} onClick={() => void saveStep(undefined, conflict)}>Keep this step and retry</button>}</div></section>}
            <div className={styles.actions}><div className={styles.actionButtons}>{position > 0 && <button type="button" className={styles.back} disabled={blocked} onClick={() => { setStep(sequence[position - 1]); setError(""); }}><ArrowLeft size={16} />Back</button>}<button type="submit" className={styles.primary} disabled={blocked}>{saving ? <><Loader2 className={styles.spinner} size={17} />Saving…</> : <>{step === "field" ? "Continue to evidence" : "Next"}<ArrowRight size={17} /></>}</button></div></div>
            <p className={styles.saveNote}>All four steps are required. Each step saves when you choose Next. These details also update your profile.</p>
          </form>}
        </div>
        <footer className={styles.footer}><ShieldCheck size={15} /><span>Private to your account{initialEmail && <span className={styles.accountEmail}> · {initialEmail}</span>}</span></footer>
      </section>
      <aside className={styles.journey} aria-label="Build with confidence">
        <div className={styles.journeyInner}>
          <div className={styles.journeyIntro}>
            <p className={styles.journeyEyebrow}>BUILD WITH CONFIDENCE</p>
            <h2>{step === "field" ? <>Ready for your<span>next step.</span></> : step === "profile" ? <>Your experience.<span>A clearer story.</span></> : step === "countries" ? <>Your ambitions.<span>A direction.</span></> : <>Every detail.<span>Part of your story.</span></>}</h2>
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
  </div>;
}
