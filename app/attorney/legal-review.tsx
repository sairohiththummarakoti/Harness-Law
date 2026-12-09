"use client";

import { useEffect, useMemo, useState } from "react";
import {
  AlertTriangle, BookOpen, CheckCircle2, FileText, FolderOpen, Gavel, Save, Scale, Send, ShieldCheck, Sparkles,
} from "lucide-react";
import { CRITERIA, GUIDANCE_URL } from "@/lib/model";
import type {
  CriterionAssessmentRecord,
  CriterionReviewStatus,
  EvidenceReviewRecord,
  FinalMeritsRecord,
  FinalMeritsStatus,
  PortalCaseItem,
} from "@/lib/attorney/portal";
import styles from "./attorney.module.css";

interface CriterionMeta {
  cfr: string;
  attorneyFocus: string;
  regulatoryDefinition: string;
  defaultAuthorities: string;
  checklist: string[];
}

const CRITERION_LEGAL_META: Record<string, CriterionMeta> = {
  C01: {
    cfr: "8 C.F.R. § 204.5(h)(3)(i)",
    attorneyFocus: "Verify award recognition and selectivity",
    regulatoryDefinition: "Documentation of the alien's receipt of lesser nationally or internationally recognized prizes or awards for excellence in the field of endeavor.",
    defaultAuthorities: "8 C.F.R. § 204.5(h)(3)(i); USCIS Policy Manual Vol. 6, Part F, Ch. 2 (B)(1); Kazarian v. USCIS, 596 F.3d 1115 (9th Cir. 2010).",
    checklist: [
      "Verify award was granted for excellence in the field (not mere participation or student/employer internal recognition).",
      "Confirm national or international scope of the awarding body and competition.",
      "Document selection criteria, number of nominees/entrants, and selectivity rate.",
    ],
  },
  C02: {
    cfr: "8 C.F.R. § 204.5(h)(3)(ii)",
    attorneyFocus: "Review membership requirements",
    regulatoryDefinition: "Documentation of the alien's membership in associations in the field for which classification is sought, which require outstanding achievements of their members, as judged by recognized national or international experts.",
    defaultAuthorities: "8 C.F.R. § 204.5(h)(3)(ii); USCIS Policy Manual Vol. 6, Part F, Ch. 2 (B)(2).",
    checklist: [
      "Verify association bylaws/charter require 'outstanding achievements' (not merely fee payment, years of experience, or degree).",
      "Confirm admission is judged by recognized national or international experts in the discipline.",
      "Distinguish Fellow/elected tiers from standard general memberships.",
    ],
  },
  C03: {
    cfr: "8 C.F.R. § 204.5(h)(3)(iii)",
    attorneyFocus: "Verify publications about applicant",
    regulatoryDefinition: "Published material about the alien in professional or major trade publications or other major media, relating to the alien's work in the field for which classification is sought (must include title, date, author, and translation if needed).",
    defaultAuthorities: "8 C.F.R. § 204.5(h)(3)(iii); USCIS Policy Manual Vol. 6, Part F, Ch. 2 (B)(3).",
    checklist: [
      "Confirm article is primarily ABOUT the applicant and their work (not merely quoting or citing them in passing).",
      "Verify title, publication date, author credit, and certified English translation if non-English.",
      "Document circulation, readership, or major media / trade publication standing.",
    ],
  },
  C04: {
    cfr: "8 C.F.R. § 204.5(h)(3)(iv)",
    attorneyFocus: "Verify judging participation",
    regulatoryDefinition: "Evidence of the alien's participation, either individually or on a panel, as a judge of the work of others in the same or an allied field of specialization.",
    defaultAuthorities: "8 C.F.R. § 204.5(h)(3)(iv); USCIS Policy Manual Vol. 6, Part F, Ch. 2 (B)(4).",
    checklist: [
      "Verify actual COMPLETED judging (invitations alone do not satisfy the plain language).",
      "Confirm judged work is by peers/others in the same or allied field (not grading own students).",
      "Document venue standing (peer-reviewed journal, conference PC, grant panel, competition jury).",
    ],
  },
  C05: {
    cfr: "8 C.F.R. § 204.5(h)(3)(v)",
    attorneyFocus: "Assess significance and impact",
    regulatoryDefinition: "Evidence of the alien's original scientific, scholarly, artistic, athletic, or business-related contributions of major significance in the field.",
    defaultAuthorities: "8 C.F.R. § 204.5(h)(3)(v); Visinscaia v. Beers, 4 F. Supp. 3d 126 (D.D.C. 2013); USCIS Policy Manual Vol. 6, Part F, Ch. 2 (B)(5).",
    checklist: [
      "Separate originality (novel work/IP/method) from 'major significance' (widespread adoption, citations, licensing, industry use).",
      "Verify objective third-party corroboration beyond self-serving or co-worker letters.",
      "Tie each claimed impact directly to measurable field-wide outcomes.",
    ],
  },
  C06: {
    cfr: "8 C.F.R. § 204.5(h)(3)(vi)",
    attorneyFocus: "Review publications and authorship",
    regulatoryDefinition: "Evidence of the alien's authorship of scholarly articles in the field, in professional or major trade publications or other major media.",
    defaultAuthorities: "8 C.F.R. § 204.5(h)(3)(vi); USCIS Policy Manual Vol. 6, Part F, Ch. 2 (B)(6).",
    checklist: [
      "Verify full publication records (journal/conference name, volume, year, authorship list).",
      "Confirm venue qualifies as scholarly/professional/major trade publication.",
      "Separate plain-language authorship (Stage 1) from citation impact/ranking (Stage 2).",
    ],
  },
  C07: {
    cfr: "8 C.F.R. § 204.5(h)(3)(vii)",
    attorneyFocus: "Verify artistic exhibitions",
    regulatoryDefinition: "Evidence of the display of the alien's work in the field at artistic exhibitions or showcases.",
    defaultAuthorities: "8 C.F.R. § 204.5(h)(3)(vii); USCIS Policy Manual Vol. 6, Part F, Ch. 2 (B)(7).",
    checklist: [
      "Confirm the work displayed was created by the applicant.",
      "Verify the venue is an artistic exhibition or showcase (exhibition programs, catalog, curatorial records).",
      "Document venue reputation for Stage 2 Final Merits.",
    ],
  },
  C08: {
    cfr: "8 C.F.R. § 204.5(h)(3)(viii)",
    attorneyFocus: "Verify role and organization reputation",
    regulatoryDefinition: "Evidence that the alien has performed in a leading or critical role for organizations or establishments that have a distinguished reputation.",
    defaultAuthorities: "8 C.F.R. § 204.5(h)(3)(viii); USCIS Policy Manual Vol. 6, Part F, Ch. 2 (B)(8).",
    checklist: [
      "Verify detailed role letter explaining concrete leading OR critical responsibilities and measurable outcomes.",
      "Corroborate the organization's 'distinguished reputation' with independent third-party evidence.",
      "Ensure the role relates to the organization/division as a whole, not an isolated minor task.",
    ],
  },
  C09: {
    cfr: "8 C.F.R. § 204.5(h)(3)(ix)",
    attorneyFocus: "Analyze remuneration and comparisons",
    regulatoryDefinition: "Evidence that the alien has commanded a high salary or other significantly high remuneration for services, in relation to others in the field.",
    defaultAuthorities: "8 C.F.R. § 204.5(h)(3)(ix); USCIS Policy Manual Vol. 6, Part F, Ch. 2 (B)(9).",
    checklist: [
      "Verify actual remuneration (W-2, tax returns, pay stubs, equity/contract compensation) — not speculative future offers.",
      "Compare against authoritative geographic & role-matched wage surveys (BLS, OES, Levels.fyi, Radford).",
      "Confirm applicant sits well above peers in the same occupation and region.",
    ],
  },
  C10: {
    cfr: "8 C.F.R. § 204.5(h)(3)(x)",
    attorneyFocus: "Assess performing arts success",
    regulatoryDefinition: "Evidence of commercial successes in the performing arts, as shown by box office receipts or record, cassette, compact disk, or video sales.",
    defaultAuthorities: "8 C.F.R. § 204.5(h)(3)(x); USCIS Policy Manual Vol. 6, Part F, Ch. 2 (B)(10).",
    checklist: [
      "Confirm applicant works in the performing arts.",
      "Verify box office receipts, ticket sales, or verified streaming/recording sales figures.",
      "Benchmark commercial performance relative to comparable productions.",
    ],
  },
};

const STATUS_LABELS: Record<CriterionReviewStatus, string> = {
  not_reviewed: "Not reviewed",
  under_review: "Under review",
  satisfied: "Satisfied (Stage 1)",
  needs_clarification: "Needs clarification",
  not_met: "Not met",
};

interface LegalReviewProps {
  mode: "stage1" | "stage2";
  selectedCase: PortalCaseItem;
  assessments: CriterionAssessmentRecord[];
  finalMerits: FinalMeritsRecord | null;
  evidenceReviews: EvidenceReviewRecord[];
  busy: boolean;
  onSaveCriterion: (payload: Record<string, unknown>) => Promise<boolean>;
  onSaveFinalMerits: (payload: Record<string, unknown>) => Promise<boolean>;
  onRequestDocs: (message: string) => Promise<boolean>;
  onOpenEvidenceDoc: (objectId: string) => void;
  onSwitchStage: (stage: "stage1" | "stage2") => void;
}

export default function LegalReviewModule({
  mode,
  selectedCase,
  assessments,
  finalMerits,
  evidenceReviews,
  busy,
  onSaveCriterion,
  onSaveFinalMerits,
  onRequestDocs,
  onOpenEvidenceDoc,
  onSwitchStage,
}: LegalReviewProps) {
  const [selectedCritId, setSelectedCritId] = useState<string>(selectedCase.state.criteria[0] || "C01");

  const assessmentMap = useMemo(() => {
    const map = new Map<string, CriterionAssessmentRecord>();
    for (const a of assessments) {
      if (a.caseId === selectedCase.caseId) map.set(a.criterion, a);
    }
    return map;
  }, [assessments, selectedCase.caseId]);

  const satisfiedCount = useMemo(() => {
    return CRITERIA.filter(c => assessmentMap.get(c.id)?.reviewStatus === "satisfied").length;
  }, [assessmentMap]);

  const activeCriterion = CRITERIA.find(c => c.id === selectedCritId) ?? CRITERIA[0];
  const meta = CRITERION_LEGAL_META[activeCriterion.id];
  const savedCrit = assessmentMap.get(activeCriterion.id);

  // Stage 1 editable state
  const [reviewStatus, setReviewStatus] = useState<CriterionReviewStatus>("not_reviewed");
  const [assessmentNotes, setAssessmentNotes] = useState("");
  const [strengths, setStrengths] = useState("");
  const [weaknesses, setWeaknesses] = useState("");
  const [missingEvidence, setMissingEvidence] = useState("");
  const [legalAuthorities, setLegalAuthorities] = useState(meta.defaultAuthorities);
  const [checklist, setChecklist] = useState<string[]>([]);
  const [docRequestText, setDocRequestText] = useState("");

  useEffect(() => {
    const current = assessmentMap.get(selectedCritId);
    const m = CRITERION_LEGAL_META[selectedCritId];
    setReviewStatus(current?.reviewStatus ?? "not_reviewed");
    setAssessmentNotes(current?.assessmentNotes ?? "");
    setStrengths(current?.strengths ?? "");
    setWeaknesses(current?.weaknesses ?? "");
    setMissingEvidence(current?.missingEvidence ?? "");
    setLegalAuthorities(current?.legalAuthorities || m.defaultAuthorities);
    setChecklist(current?.checklist ?? []);
    setDocRequestText("");
  }, [selectedCritId, selectedCase.caseId, assessmentMap]);

  // Stage 2 Final Merits editable state
  const [fmdStatus, setFmdStatus] = useState<FinalMeritsStatus>("pending");
  const [sustainedAcclaim, setSustainedAcclaim] = useState("");
  const [overallImpact, setOverallImpact] = useState("");
  const [totalityAssessment, setTotalityAssessment] = useState("");
  const [topOfFieldConclusion, setTopOfFieldConclusion] = useState("");

  useEffect(() => {
    setFmdStatus(finalMerits?.determinationStatus ?? "pending");
    setSustainedAcclaim(finalMerits?.sustainedAcclaim ?? "");
    setOverallImpact(finalMerits?.overallImpact ?? "");
    setTotalityAssessment(finalMerits?.totalityAssessment ?? "");
    setTopOfFieldConclusion(finalMerits?.topOfFieldConclusion ?? "");
  }, [finalMerits, selectedCase.caseId]);

  // Submitted & AI-suggested evidence for the selected criterion
  const submittedDocs = useMemo(() => {
    return selectedCase.state.documents.filter(d => {
      const review = evidenceReviews.find(r => r.caseId === selectedCase.caseId && r.objectId === (d.objectId || d.id));
      const criteriaList = review?.associatedCriteria ?? d.associations.filter(a => a.status !== "removed").map(a => a.criterion);
      return criteriaList.includes(activeCriterion.id);
    });
  }, [selectedCase, evidenceReviews, activeCriterion.id]);

  const aiSuggestedDocs = useMemo(() => {
    return selectedCase.state.documents.filter(d =>
      d.associations.some(a => a.criterion === activeCriterion.id && a.status === "proposed"),
    );
  }, [selectedCase.state.documents, activeCriterion.id]);

  const runResult = selectedCase.state.runs[activeCriterion.id]?.result;

  function toggleChecklistItem(item: string) {
    setChecklist(prev => prev.includes(item) ? prev.filter(x => x !== item) : [...prev, item]);
  }

  return (
    <div style={{ display: "grid", gap: 12 }}>
      {/* Two-Stage Kazarian Header Banner */}
      <div className={styles.stageBanner}>
        <div className={styles.stageTabs}>
          <button
            type="button"
            className={`${styles.stageTab} ${mode === "stage1" ? styles.stageTabActive : ""}`}
            onClick={() => onSwitchStage("stage1")}
          >
            <Scale size={14} />
            <span>
              <strong>Stage 1 — Regulatory Criteria</strong>
              <small>Objective assessment · {satisfiedCount}/3+ satisfied</small>
            </span>
          </button>
          <button
            type="button"
            className={`${styles.stageTab} ${mode === "stage2" ? styles.stageTabActive : ""}`}
            onClick={() => onSwitchStage("stage2")}
          >
            <Gavel size={14} />
            <span>
              <strong>Stage 2 — Final Merits Determination</strong>
              <small>Holistic Kazarian Step 2 · {fmdStatus.replace("_", " ")}</small>
            </span>
          </button>
        </div>
        <div className={styles.stageMeta}>
          <span className={satisfiedCount >= 3 ? styles.pillGreen : styles.pillAmber}>
            {satisfiedCount}/10 Criteria Satisfied
          </span>
          <a className={styles.btnSecondary} href={GUIDANCE_URL} target="_blank" rel="noreferrer">
            <BookOpen size={13} /> USCIS Policy Manual
          </a>
        </div>
      </div>

      {mode === "stage1" ? (
        <div className={styles.legalSplit}>
          {/* Left: All 10 EB-1A Criteria */}
          <aside className={styles.card}>
            <div className={styles.cardHead}>
              <h2>All 10 EB-1A Criteria</h2>
              <span className={styles.pillCyan}>Stage 1</span>
            </div>
            <div className={styles.criteriaList}>
              {CRITERIA.map((c, idx) => {
                const st = assessmentMap.get(c.id)?.reviewStatus ?? "not_reviewed";
                const applicantSelected = selectedCase.state.criteria.includes(c.id);
                const cMeta = CRITERION_LEGAL_META[c.id];
                const pillClass = st === "satisfied"
                  ? styles.pillGreen
                  : st === "needs_clarification" || st === "not_met"
                    ? styles.pillRed
                    : st === "under_review"
                      ? styles.pillAmber
                      : styles.pillSlate;
                return (
                  <button
                    key={c.id}
                    type="button"
                    className={`${styles.criterionItem} ${selectedCritId === c.id ? styles.criterionItemActive : ""}`}
                    onClick={() => setSelectedCritId(c.id)}
                  >
                    <div style={{ display: "flex", justifyContent: "space-between", gap: 6, alignItems: "center" }}>
                      <strong>{idx + 1}. {c.shortTitle}</strong>
                      <span className={pillClass}>{STATUS_LABELS[st]}</span>
                    </div>
                    <small>{cMeta.attorneyFocus}</small>
                    {applicantSelected && <span className={styles.applicantTag}>Applicant Selected</span>}
                  </button>
                );
              })}
            </div>
          </aside>

          {/* Right: Dedicated Criterion Legal Assessment */}
          <section className={styles.card}>
            <div className={styles.cardHead}>
              <div>
                <h2>{activeCriterion.id} · {activeCriterion.title}</h2>
                <small style={{ color: "var(--muted)", fontSize: 12 }}>{meta.cfr} · {meta.attorneyFocus}</small>
              </div>
              <select
                className={styles.select}
                style={{ width: "auto" }}
                value={reviewStatus}
                onChange={e => setReviewStatus(e.target.value as CriterionReviewStatus)}
                aria-label="Criterion review status"
              >
                <option value="not_reviewed">Not reviewed</option>
                <option value="under_review">Under review</option>
                <option value="satisfied">Satisfied (Stage 1)</option>
                <option value="needs_clarification">Needs clarification</option>
                <option value="not_met">Not met</option>
              </select>
            </div>

            <div className={styles.cardBody} style={{ display: "grid", gap: 14 }}>
              {/* Regulatory Definition & Source */}
              <div className={styles.intelBlock}>
                <div className={styles.intelHead}><Scale size={13} /> Regulatory Definition &amp; Source ({meta.cfr})</div>
                <p style={{ margin: "6px 0 0", fontSize: 13, lineHeight: 1.5 }}>{meta.regulatoryDefinition}</p>
              </div>

              {/* Attorney Verification Checklist */}
              <div className={styles.intelBlock}>
                <div className={styles.intelHead}><ShieldCheck size={13} /> Attorney Verification Checklist</div>
                <div style={{ display: "grid", gap: 6, marginTop: 6 }}>
                  {meta.checklist.map(item => (
                    <label key={item} className={styles.verifyRow}>
                      <input
                        type="checkbox"
                        checked={checklist.includes(item)}
                        onChange={() => toggleChecklistItem(item)}
                      />
                      <span>{item}</span>
                    </label>
                  ))}
                </div>
              </div>

              {/* Applicant Submitted Evidence & AI-Suggested Mapping */}
              <div className={styles.twoCol}>
                <div className={styles.intelBlock}>
                  <div className={styles.intelHead}><FolderOpen size={13} /> Applicant Submitted Evidence ({submittedDocs.length})</div>
                  {submittedDocs.length === 0 ? (
                    <p className={styles.empty} style={{ padding: "8px 0" }}>No documents currently mapped to {activeCriterion.id}.</p>
                  ) : submittedDocs.map(d => (
                    <div key={d.id} className={styles.listRow} style={{ padding: "7px 0" }}>
                      <div>
                        <strong>{d.name}</strong>
                        <small>Exhibit {d.exhibit} · v{d.version} · {d.pages}p</small>
                      </div>
                      <button type="button" className={styles.btnSecondary} onClick={() => onOpenEvidenceDoc(d.objectId || d.id)}>
                        Review
                      </button>
                    </div>
                  ))}
                </div>

                <div className={styles.intelBlock}>
                  <div className={styles.intelHead}><Sparkles size={13} /> AI-Suggested Mapping (Advisory Only)</div>
                  <p style={{ margin: "4px 0 6px", fontSize: 11.5, color: "var(--muted)" }}>
                    AI recommendations never automatically satisfy a regulatory criterion.
                  </p>
                  {aiSuggestedDocs.length > 0 && (
                    <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginBottom: 6 }}>
                      {aiSuggestedDocs.map(d => (
                        <span key={d.id} className={styles.pillAmber}>Suggested: {d.name}</span>
                      ))}
                    </div>
                  )}
                  {runResult?.claims?.length ? (
                    runResult.claims.map(cl => (
                      <div key={cl.id} style={{ fontSize: 12, padding: "6px 0", borderTop: "1px solid var(--border)" }}>
                        {cl.text}
                      </div>
                    ))
                  ) : (
                    <p style={{ margin: 0, fontSize: 12, color: "var(--muted)" }}>No AI draft claims generated for {activeCriterion.id}.</p>
                  )}
                </div>
              </div>

              {/* Attorney Assessment */}
              <div>
                <label className={styles.fieldLabel} htmlFor="crit-assessment">Attorney Legal Assessment</label>
                <textarea
                  id="crit-assessment"
                  className={styles.textarea}
                  rows={3}
                  value={assessmentNotes}
                  onChange={e => setAssessmentNotes(e.target.value)}
                  placeholder={`Record objective Stage 1 legal analysis for ${activeCriterion.title}...`}
                />
              </div>

              <div className={styles.twoCol}>
                <div>
                  <label className={styles.fieldLabel} htmlFor="crit-strengths">Strengths</label>
                  <textarea
                    id="crit-strengths"
                    className={styles.textarea}
                    rows={3}
                    value={strengths}
                    onChange={e => setStrengths(e.target.value)}
                    placeholder="Corroborated facts, selectivity, independent proof..."
                  />
                </div>
                <div>
                  <label className={styles.fieldLabel} htmlFor="crit-weaknesses">Weaknesses</label>
                  <textarea
                    id="crit-weaknesses"
                    className={styles.textarea}
                    rows={3}
                    value={weaknesses}
                    onChange={e => setWeaknesses(e.target.value)}
                    placeholder="Self-serving letters, missing dates, unverified reach..."
                  />
                </div>
              </div>

              <div className={styles.twoCol}>
                <div>
                  <label className={styles.fieldLabel} htmlFor="crit-missing">Missing Evidence</label>
                  <textarea
                    id="crit-missing"
                    className={styles.textarea}
                    rows={2}
                    value={missingEvidence}
                    onChange={e => setMissingEvidence(e.target.value)}
                    placeholder="Specific proof needed before filing or RFE risk..."
                  />
                </div>
                <div>
                  <label className={styles.fieldLabel} htmlFor="crit-authorities">Supporting Legal Authorities</label>
                  <textarea
                    id="crit-authorities"
                    className={styles.textarea}
                    rows={2}
                    value={legalAuthorities}
                    onChange={e => setLegalAuthorities(e.target.value)}
                    placeholder="CFR citations, Kazarian, Policy Manual, AAO decisions..."
                  />
                </div>
              </div>

              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
                <small style={{ color: "var(--muted)" }}>
                  {savedCrit ? `Last saved ${new Date(savedCrit.updatedAt * 1000).toLocaleString()}` : "Not saved yet"}
                </small>
                <button
                  type="button"
                  className={styles.btnPrimary}
                  disabled={busy}
                  onClick={() => void onSaveCriterion({
                    action: "save_criterion_assessment",
                    caseId: selectedCase.caseId,
                    criterion: activeCriterion.id,
                    reviewStatus,
                    assessmentNotes,
                    strengths,
                    weaknesses,
                    missingEvidence,
                    legalAuthorities,
                    checklist,
                  })}
                >
                  <Save size={14} /> Save {activeCriterion.id} Legal Assessment
                </button>
              </div>

              {/* Additional Document Request */}
              <div className={styles.intelBlock}>
                <div className={styles.intelHead}><Send size={13} /> Request Additional Documents for {activeCriterion.id}</div>
                <div style={{ display: "flex", gap: 8, marginTop: 8 }}>
                  <input
                    className={styles.input}
                    value={docRequestText}
                    onChange={e => setDocRequestText(e.target.value)}
                    placeholder={`Request missing ${activeCriterion.shortTitle.toLowerCase()} proof from ${selectedCase.applicantName}...`}
                  />
                  <button
                    type="button"
                    className={styles.btnSecondary}
                    disabled={busy || !docRequestText.trim()}
                    onClick={async () => {
                      const msg = `[${activeCriterion.id} · ${activeCriterion.shortTitle} Document Request] ${docRequestText.trim()}`;
                      if (await onRequestDocs(msg)) setDocRequestText(current => current === docRequestText ? "" : current);
                    }}
                  >
                    <Send size={13} /> Send Request
                  </button>
                </div>
              </div>
            </div>
          </section>
        </div>
      ) : (
        /* Stage 2 — Final Merits Determination (Kazarian Step 2) */
        <section className={styles.card}>
          <div className={styles.cardHead}>
            <div>
              <h2>Stage 2 — Final Merits Determination (Kazarian Step 2)</h2>
              <small style={{ color: "var(--muted)", fontSize: 12 }}>
                Meeting 3+ Stage 1 criteria is necessary but not sufficient. Evaluate totality of evidence, sustained acclaim, and rise to the top of the field.
              </small>
            </div>
            <select
              className={styles.select}
              style={{ width: "auto" }}
              value={fmdStatus}
              onChange={e => setFmdStatus(e.target.value as FinalMeritsStatus)}
              aria-label="Final Merits Determination status"
            >
              <option value="pending">Pending Assessment</option>
              <option value="ready">Ready for Final Merits Review</option>
              <option value="recommended">Recommended for Filing (Extraordinary Ability Established)</option>
              <option value="insufficient">Insufficient — Strengthen Record Before Filing</option>
            </select>
          </div>

          <div className={styles.cardBody} style={{ display: "grid", gap: 14 }}>
            {satisfiedCount < 3 && (
              <div className={styles.warningBox} style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <AlertTriangle size={15} />
                <span>
                  Only <strong>{satisfiedCount}</strong> Stage 1 criteria are currently marked Satisfied. USCIS requires at least 3 satisfied regulatory criteria before Stage 2 Final Merits can succeed.
                </span>
              </div>
            )}

            <div className={styles.criteriaSummaryStrip}>
              {CRITERIA.filter(c => selectedCase.state.criteria.includes(c.id) || assessmentMap.has(c.id)).map(c => {
                const st = assessmentMap.get(c.id)?.reviewStatus ?? "not_reviewed";
                return (
                  <button
                    key={c.id}
                    type="button"
                    className={st === "satisfied" ? styles.pillGreen : st === "needs_clarification" || st === "not_met" ? styles.pillRed : styles.pillAmber}
                    onClick={() => { setSelectedCritId(c.id); onSwitchStage("stage1"); }}
                  >
                    {st === "satisfied" && <CheckCircle2 size={11} />}
                    {c.id} · {c.shortTitle}: {STATUS_LABELS[st]}
                  </button>
                );
              })}
            </div>

            <div className={styles.twoCol}>
              <div>
                <label className={styles.fieldLabel} htmlFor="fmd-acclaim">Sustained National or International Acclaim</label>
                <textarea
                  id="fmd-acclaim"
                  className={styles.textarea}
                  rows={4}
                  value={sustainedAcclaim}
                  onChange={e => setSustainedAcclaim(e.target.value)}
                  placeholder="Assess continuity, longevity, and geographic reach of acclaim over time (not a single isolated event)..."
                />
              </div>
              <div>
                <label className={styles.fieldLabel} htmlFor="fmd-impact">Overall Impact &amp; Field-Wide Recognition</label>
                <textarea
                  id="fmd-impact"
                  className={styles.textarea}
                  rows={4}
                  value={overallImpact}
                  onChange={e => setOverallImpact(e.target.value)}
                  placeholder="Synthesize citations, commercialization, adoption by independent institutions, media reach, and peer-review stature..."
                />
              </div>
            </div>

            <div>
              <label className={styles.fieldLabel} htmlFor="fmd-totality">Totality of the Evidence Analysis</label>
              <textarea
                id="fmd-totality"
                className={styles.textarea}
                rows={4}
                value={totalityAssessment}
                onChange={e => setTotalityAssessment(e.target.value)}
                placeholder="Weigh corroborating third-party evidence against potential USCIS RFE/NOID vulnerabilities across all criteria..."
              />
            </div>

            <div>
              <label className={styles.fieldLabel} htmlFor="fmd-conclusion">Rise to the Very Top of the Field — Legal Conclusion</label>
              <textarea
                id="fmd-conclusion"
                className={styles.textarea}
                rows={3}
                value={topOfFieldConclusion}
                onChange={e => setTopOfFieldConclusion(e.target.value)}
                placeholder="State attorney conclusion on whether the record establishes that the beneficiary is among the small percentage at the very top of the field..."
              />
            </div>

            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10 }}>
              <small style={{ color: "var(--muted)" }}>
                {finalMerits ? `Last updated ${new Date(finalMerits.updatedAt * 1000).toLocaleString()}` : "Final Merits assessment not saved yet"}
              </small>
              <button
                type="button"
                className={styles.btnPrimary}
                disabled={busy}
                onClick={() => void onSaveFinalMerits({
                  action: "save_final_merits",
                  caseId: selectedCase.caseId,
                  determinationStatus: fmdStatus,
                  sustainedAcclaim,
                  overallImpact,
                  totalityAssessment,
                  topOfFieldConclusion,
                })}
              >
                <FileText size={14} /> Save Final Merits Determination
              </button>
            </div>
          </div>
        </section>
      )}
    </div>
  );
}
