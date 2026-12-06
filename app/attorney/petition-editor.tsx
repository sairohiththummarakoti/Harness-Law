"use client";

import { useEffect, useMemo, useState } from "react";
import { strToU8, zipSync } from "fflate";
import {
  CheckCircle2, Download, FileDiff, FileText, GitCompare, Link2, Plus, Printer, Save, Scale, ShieldCheck, Sparkles,
} from "lucide-react";
import { CRITERIA } from "@/lib/model";
import type {
  CriterionAssessmentRecord,
  FinalMeritsRecord,
  PetitionCitationRef,
  PetitionDraftRecord,
  PetitionSectionRecord,
  PortalCaseItem,
} from "@/lib/attorney/portal";
import styles from "./attorney.module.css";

function xmlEscape(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function downloadDocx(title: string, sections: PetitionSectionRecord[], metadata?: Record<string, string>) {
  const paragraphs: string[] = [];
  const addParagraph = (text: string, bold = false, sizeHalfPt = 22) => {
    const lines = text.split(/\r?\n/);
    for (const line of lines) {
      paragraphs.push(
        `<w:p><w:r><w:rPr>${bold ? "<w:b/>" : ""}<w:sz w:val="${sizeHalfPt}"/></w:rPr><w:t xml:space="preserve">${xmlEscape(line)}</w:t></w:r></w:p>`,
      );
    }
  };

  addParagraph(title, true, 32);
  if (metadata?.recommenderName) {
    addParagraph(`Recommender: ${metadata.recommenderName} (${metadata.recommenderTitle || ""})`, false, 20);
  }
  addParagraph("", false, 22);

  for (const sec of sections) {
    addParagraph(sec.title, true, 26);
    addParagraph(sec.body || "", false, 22);
    if (sec.citations.length > 0) {
      addParagraph("Deterministic Exhibit Citations:", true, 20);
      for (const c of sec.citations) {
        addParagraph(`• [Exhibit ${c.exhibit} · ${c.name} · v${c.version} · p.${c.page}]`, false, 18);
      }
    }
    addParagraph("", false, 22);
  }

  const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    ${paragraphs.join("\n    ")}
    <w:sectPr/>
  </w:body>
</w:document>`;

  const contentTypesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>`;

  const relsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`;

  const zipped = zipSync({
    "[Content_Types].xml": strToU8(contentTypesXml),
    "_rels/.rels": strToU8(relsXml),
    "word/document.xml": strToU8(documentXml),
  });

  const safeBytes = new Uint8Array(zipped.byteLength);
  safeBytes.set(zipped);
  const blob = new Blob([safeBytes], {
    type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `${title.replace(/[^a-z0-9-_]+/gi, "_")}.docx`;
  a.click();
  URL.revokeObjectURL(url);
}

function printAsPdf(title: string, sections: PetitionSectionRecord[], metadata?: Record<string, string>) {
  const win = window.open("", "_blank", "width=900,height=750");
  if (!win) return;
  const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/\n/g, "<br/>");
  const bodyHtml = sections.map(s => `
    <section style="margin-bottom:22px;">
      <h2 style="font-size:15pt;border-bottom:1px solid #cbd5e1;padding-bottom:4px;margin-bottom:8px;">${esc(s.title)}</h2>
      <div style="font-size:11pt;line-height:1.6;">${esc(s.body || "")}</div>
      ${s.citations.length > 0 ? `<div style="margin-top:8px;font-size:9.5pt;color:#475569;"><strong>Exhibit Traceability:</strong> ${s.citations.map(c => `[Exhibit ${esc(c.exhibit)} · ${esc(c.name)} · v${c.version} · p.${c.page}]`).join("; ")}</div>` : ""}
    </section>
  `).join("");

  win.document.write(`<!doctype html><html><head><title>${esc(title)}</title>
    <style>body{font-family:Georgia,serif;margin:48px;color:#0f172a;} h1{font-size:18pt;margin-bottom:4px;} .meta{color:#475569;font-size:10.5pt;margin-bottom:24px;}</style>
    </head><body>
      <h1>${esc(title)}</h1>
      <div class="meta">${metadata?.recommenderName ? `Recommender: ${esc(metadata.recommenderName)} (${esc(metadata.recommenderTitle || "")})` : "Form I-140 Immigrant Petition for Extraordinary Ability (EB-1A)"}</div>
      ${bodyHtml}
    </body></html>`);
  win.document.close();
  win.focus();
  win.print();
}

const LEGAL_CITATIONS = [
  "8 C.F.R. § 204.5(h)(3)",
  "INA § 203(b)(1)(A), 8 U.S.C. § 1153(b)(1)(A)",
  "Kazarian v. USCIS, 596 F.3d 1115 (9th Cir. 2010)",
  "USCIS Policy Manual, Vol. 6, Part F, Ch. 2",
  "Matter of Chawathe, 25 I&N Dec. 369 (AAO 2010)",
];

interface PetitionEditorProps {
  docKind: "petition" | "recommendation";
  selectedCase: PortalCaseItem;
  drafts: PetitionDraftRecord[];
  assessments: CriterionAssessmentRecord[];
  finalMerits: FinalMeritsRecord | null;
  busy: boolean;
  onSaveDraft: (payload: Record<string, unknown>) => Promise<void>;
  onOpenEvidenceDoc: (objectId: string) => void;
}

export default function PetitionEditor({
  docKind,
  selectedCase,
  drafts,
  assessments,
  finalMerits,
  busy,
  onSaveDraft,
  onOpenEvidenceDoc,
}: PetitionEditorProps) {
  const caseDrafts = useMemo(
    () => drafts.filter(d => d.caseId === selectedCase.caseId && d.docKind === docKind),
    [drafts, selectedCase.caseId, docKind],
  );
  const latestDraft = caseDrafts[0] ?? null;

  const [title, setTitle] = useState("");
  const [approvalStatus, setApprovalStatus] = useState<"draft" | "under_review" | "approved">("draft");
  const [sections, setSections] = useState<PetitionSectionRecord[]>([]);
  const [activeSecId, setActiveSecId] = useState<string>("");
  const [recommenderName, setRecommenderName] = useState("");
  const [recommenderTitle, setRecommenderTitle] = useState("");
  const [targetCriterion, setTargetCriterion] = useState(selectedCase.state.criteria[0] || "C05");

  // Deterministic citation picker state
  const [citeDocId, setCiteDocId] = useState("");
  const [citePage, setCitePage] = useState(1);
  const [compareVersionId, setCompareVersionId] = useState<string>("");

  function buildAiOutline(): PetitionSectionRecord[] {
    if (docKind === "recommendation") {
      const crit = CRITERIA.find(c => c.id === targetCriterion);
      const docs = selectedCase.state.documents.slice(0, 2);
      return [
        {
          id: "rec-intro",
          title: "1. Recommender Qualifications & Independence",
          criterion: targetCriterion,
          aiGenerated: true,
          overridden: false,
          citations: [],
          body: `I write this letter in strong support of the Form I-140 EB-1A petition of ${selectedCase.applicantName} in the field of ${selectedCase.field || "their specialization"}.`,
        },
        {
          id: "rec-merits",
          title: `2. Specific Contributions & ${crit?.shortTitle || "Criterion"} Analysis`,
          criterion: targetCriterion,
          aiGenerated: true,
          overridden: false,
          citations: docs.map(d => ({ sourceId: d.objectId || d.id, exhibit: d.exhibit, name: d.name, version: d.version, page: 1 })),
          body: `${selectedCase.applicantName} has made original contributions of major significance in ${selectedCase.field || "the field"}. ${docs.map(d => `[Exhibit ${d.exhibit} · ${d.name} · v${d.version} · p.1]`).join(" ")}`,
        },
        {
          id: "rec-conclusion",
          title: "3. Conclusion on Extraordinary Ability",
          criterion: "FMD",
          aiGenerated: true,
          overridden: false,
          citations: [],
          body: `Based on sustained acclaim and measurable impact, ${selectedCase.applicantName} stands among the small percentage at the very top of the field.`,
        },
      ];
    }

    const critSections: PetitionSectionRecord[] = (selectedCase.state.criteria.length ? selectedCase.state.criteria : ["C05", "C06", "C08"]).map((cid, i) => {
      const c = CRITERIA.find(x => x.id === cid);
      const assess = assessments.find(a => a.caseId === selectedCase.caseId && a.criterion === cid);
      const docs = selectedCase.state.documents.filter(d => d.associations.some(a => a.criterion === cid && a.status !== "removed"));
      const citations: PetitionCitationRef[] = docs.map(d => ({
        sourceId: d.objectId || d.id,
        exhibit: d.exhibit,
        name: d.name,
        version: d.version,
        page: 1,
      }));
      return {
        id: `sec-${cid}`,
        title: `${i + 2}. Stage 1 Criterion (${cid}): ${c?.title || cid}`,
        criterion: cid,
        aiGenerated: true,
        overridden: false,
        citations,
        body: `${assess?.assessmentNotes || `${selectedCase.applicantName} satisfies ${c?.title} under 8 C.F.R. § 204.5(h)(3).`}\n\nSupported by: ${citations.map(x => `[Exhibit ${x.exhibit} · ${x.name} · v${x.version} · p.${x.page}]`).join(" ") || "Attach verified exhibits."}`,
      };
    });

    return [
      {
        id: "sec-exec",
        title: "1. Executive Summary & Legal Standard (Kazarian Step 1 & 2)",
        criterion: "INTRO",
        aiGenerated: true,
        overridden: false,
        citations: [],
        body: `Petitioner respectfully submits this Form I-140 classification as an Alien of Extraordinary Ability under INA § 203(b)(1)(A) on behalf of ${selectedCase.applicantName} in ${selectedCase.field || "their field"}. Under Kazarian v. USCIS, 596 F.3d 1115 (9th Cir. 2010), the record satisfies at least three regulatory criteria and establishes sustained acclaim under Final Merits Determination.`,
      },
      ...critSections,
      {
        id: "sec-fmd",
        title: `${critSections.length + 2}. Stage 2 Final Merits Determination (Totality of Evidence)`,
        criterion: "FMD",
        aiGenerated: true,
        overridden: false,
        citations: [],
        body: finalMerits?.totalityAssessment || `Considering the totality of the evidence, ${selectedCase.applicantName} has risen to the very top of ${selectedCase.field || "the field"} with sustained national and international acclaim.`,
      },
    ];
  }

  useEffect(() => {
    if (latestDraft) {
      setTitle(latestDraft.title);
      setApprovalStatus(latestDraft.approvalStatus);
      setSections(latestDraft.sections);
      setActiveSecId(latestDraft.sections[0]?.id || "");
      setRecommenderName(latestDraft.metadata?.recommenderName || "");
      setRecommenderTitle(latestDraft.metadata?.recommenderTitle || "");
      setTargetCriterion(latestDraft.metadata?.targetCriterion || selectedCase.state.criteria[0] || "C05");
    } else {
      const outline = buildAiOutline();
      setTitle(
        docKind === "recommendation"
          ? `Recommendation Letter — ${selectedCase.applicantName}`
          : `EB-1A Petition Brief — ${selectedCase.applicantName}`,
      );
      setApprovalStatus("draft");
      setSections(outline);
      setActiveSecId(outline[0]?.id || "");
    }
    setCiteDocId(selectedCase.state.documents[0]?.id || "");
    setCompareVersionId("");
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedCase.caseId, docKind, latestDraft?.id]);

  const activeSec = sections.find(s => s.id === activeSecId) ?? sections[0] ?? null;
  const compareDraft = caseDrafts.find(d => d.id === compareVersionId) ?? null;

  function updateSectionBody(body: string) {
    if (!activeSec) return;
    setSections(prev => prev.map(s => s.id === activeSec.id ? { ...s, body, overridden: s.aiGenerated ? true : s.overridden } : s));
  }

  function insertCitationIntoActiveSection() {
    if (!activeSec) return;
    const doc = selectedCase.state.documents.find(d => d.id === citeDocId);
    if (!doc) return;
    const ref: PetitionCitationRef = {
      sourceId: doc.objectId || doc.id,
      exhibit: doc.exhibit,
      name: doc.name,
      version: doc.version,
      page: citePage,
    };
    const token = `[Exhibit ${ref.exhibit} · ${ref.name} · v${ref.version} · p.${ref.page}]`;
    setSections(prev => prev.map(s => {
      if (s.id !== activeSec.id) return s;
      const hasDup = s.citations.some(c => c.sourceId === ref.sourceId && c.version === ref.version && c.page === ref.page);
      return {
        ...s,
        overridden: s.aiGenerated ? true : s.overridden,
        body: `${s.body}${s.body.endsWith(" ") || !s.body ? "" : " "}${token}`,
        citations: hasDup ? s.citations : [...s.citations, ref],
      };
    }));
  }

  function insertLegalCitation(cit: string) {
    if (!activeSec) return;
    setSections(prev => prev.map(s =>
      s.id === activeSec.id
        ? { ...s, overridden: s.aiGenerated ? true : s.overridden, body: `${s.body}${s.body.endsWith(" ") || !s.body ? "" : " "}(${cit})` }
        : s,
    ));
  }

  function addBlankSection() {
    const newId = `sec-${Date.now()}`;
    setSections(prev => [...prev, {
      id: newId,
      title: `${prev.length + 1}. Additional Argument Section`,
      criterion: "CUSTOM",
      body: "",
      aiGenerated: false,
      overridden: true,
      citations: [],
    }]);
    setActiveSecId(newId);
  }

  return (
    <div style={{ display: "grid", gap: 12 }}>
      {/* Word-like Top Ribbon */}
      <div className={styles.wordRibbon}>
        <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", flex: 1 }}>
          <FileText size={16} />
          <input
            className={styles.input}
            style={{ maxWidth: 320, fontWeight: 700 }}
            value={title}
            onChange={e => setTitle(e.target.value)}
            aria-label="Document title"
          />
          <select
            className={styles.select}
            style={{ width: "auto" }}
            value={approvalStatus}
            onChange={e => setApprovalStatus(e.target.value as "draft" | "under_review" | "approved")}
            aria-label="Approval status"
          >
            <option value="draft">Draft</option>
            <option value="under_review">Under Attorney Review</option>
            <option value="approved">Attorney Approved</option>
          </select>
          <span className={approvalStatus === "approved" ? styles.pillGreen : styles.pillCyan}>
            {latestDraft ? `v${latestDraft.version}` : "Unsaved v1"}
          </span>
        </div>

        <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
          <button
            type="button"
            className={styles.btnSecondary}
            onClick={() => {
              const outline = buildAiOutline();
              setSections(outline);
              setActiveSecId(outline[0]?.id || "");
            }}
          >
            <Sparkles size={13} /> Generate AI Outline
          </button>
          <button type="button" className={styles.btnSecondary} onClick={() => downloadDocx(title, sections, { recommenderName, recommenderTitle })}>
            <Download size={13} /> Export DOCX
          </button>
          <button type="button" className={styles.btnSecondary} onClick={() => printAsPdf(title, sections, { recommenderName, recommenderTitle })}>
            <Printer size={13} /> Export PDF
          </button>
          <button
            type="button"
            className={styles.btnPrimary}
            disabled={busy}
            onClick={() => void onSaveDraft({
              action: "save_petition_draft",
              caseId: selectedCase.caseId,
              docKind,
              title,
              approvalStatus,
              sections,
              metadata: docKind === "recommendation" ? { recommenderName, recommenderTitle, targetCriterion } : {},
            })}
          >
            <Save size={13} /> Save New Version
          </button>
        </div>
      </div>

      {docKind === "recommendation" && (
        <div className={styles.card}>
          <div className={styles.cardBody} style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))", gap: 10 }}>
            <div>
              <label className={styles.fieldLabel}>Recommender Full Name</label>
              <input className={styles.input} value={recommenderName} onChange={e => setRecommenderName(e.target.value)} placeholder="Dr. Elena Park" />
            </div>
            <div>
              <label className={styles.fieldLabel}>Title &amp; Institution</label>
              <input className={styles.input} value={recommenderTitle} onChange={e => setRecommenderTitle(e.target.value)} placeholder="Research Director, Northstar Institute" />
            </div>
            <div>
              <label className={styles.fieldLabel}>Primary Criterion Focus</label>
              <select className={styles.select} value={targetCriterion} onChange={e => setTargetCriterion(e.target.value)}>
                {CRITERIA.map(c => <option key={c.id} value={c.id}>{c.id} · {c.shortTitle}</option>)}
              </select>
            </div>
          </div>
        </div>
      )}

      {/* 3-Column Word-like Document Workspace */}
      <div className={styles.wordGrid}>
        {/* Left: Section Outline */}
        <aside className={styles.card}>
          <div className={styles.cardHead}>
            <h2>Document Outline</h2>
            <button type="button" className={styles.btnSecondary} onClick={addBlankSection} title="Add section">
              <Plus size={13} />
            </button>
          </div>
          <div className={styles.criteriaList}>
            {sections.map(sec => (
              <button
                key={sec.id}
                type="button"
                className={`${styles.criterionItem} ${activeSec?.id === sec.id ? styles.criterionItemActive : ""}`}
                onClick={() => setActiveSecId(sec.id)}
              >
                <div style={{ display: "flex", justifyContent: "space-between", gap: 6, alignItems: "center" }}>
                  <strong style={{ fontSize: 12.5 }}>{sec.title}</strong>
                </div>
                <div style={{ display: "flex", gap: 4, flexWrap: "wrap", marginTop: 4 }}>
                  <span className={sec.overridden ? styles.pillGreen : sec.aiGenerated ? styles.pillAmber : styles.pillCyan}>
                    {sec.overridden ? "Attorney Overridden" : sec.aiGenerated ? "AI Draft" : "Manual"}
                  </span>
                  <span className={styles.pillSlate}>{sec.citations.length} exhibits</span>
                </div>
              </button>
            ))}
          </div>
        </aside>

        {/* Center: Word-like Page Canvas */}
        <section className={styles.wordPageWrap}>
          {activeSec ? (
            <div className={styles.wordPage}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, marginBottom: 12, paddingBottom: 10, borderBottom: "1px solid var(--border)" }}>
                <input
                  className={styles.input}
                  style={{ fontSize: 16, fontWeight: 700, border: "none", paddingLeft: 0, background: "transparent" }}
                  value={activeSec.title}
                  onChange={e => setSections(prev => prev.map(s => s.id === activeSec.id ? { ...s, title: e.target.value, overridden: true } : s))}
                  aria-label="Section heading"
                />
                {activeSec.aiGenerated && !activeSec.overridden && (
                  <button
                    type="button"
                    className={styles.btnSecondary}
                    onClick={() => setSections(prev => prev.map(s => s.id === activeSec.id ? { ...s, overridden: true } : s))}
                  >
                    <ShieldCheck size={13} /> Manual Override
                  </button>
                )}
              </div>

              <textarea
                className={styles.wordTextarea}
                value={activeSec.body}
                onChange={e => updateSectionBody(e.target.value)}
                placeholder="Draft legal arguments here. Use the right panel to insert deterministic exhibit citations with version and page traceability..."
              />

              {activeSec.citations.length > 0 && (
                <div style={{ marginTop: 14, paddingTop: 12, borderTop: "1px dashed var(--border)" }}>
                  <strong style={{ fontSize: 12, display: "block", marginBottom: 6 }}>Deterministic Exhibit Traceability</strong>
                  <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                    {activeSec.citations.map((c, idx) => (
                      <button
                        key={`${c.sourceId}-${c.version}-${c.page}-${idx}`}
                        type="button"
                        className={styles.pillCyan}
                        style={{ cursor: "pointer" }}
                        onClick={() => onOpenEvidenceDoc(c.sourceId)}
                        title="Open source exhibit in Evidence Review"
                      >
                        <Link2 size={11} /> Exhibit {c.exhibit} · {c.name} · v{c.version} · p.{c.page}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          ) : (
            <p className={styles.empty}>Select or add a section to begin drafting.</p>
          )}
        </section>

        {/* Right: Deterministic Citations, Legal Authorities & Version Compare */}
        <aside className={styles.card}>
          <div className={styles.cardHead}><h2>Citations &amp; Versions</h2></div>
          <div className={styles.cardBody} style={{ display: "grid", gap: 14 }}>
            <div className={styles.intelBlock}>
              <div className={styles.intelHead}><Link2 size={13} /> Deterministic Exhibit Citation</div>
              <div style={{ display: "grid", gap: 8, marginTop: 8 }}>
                <select className={styles.select} value={citeDocId} onChange={e => setCiteDocId(e.target.value)} aria-label="Select exhibit">
                  {selectedCase.state.documents.map(d => (
                    <option key={d.id} value={d.id}>Exhibit {d.exhibit} · {d.name} (v{d.version})</option>
                  ))}
                </select>
                <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
                  <label style={{ fontSize: 12, color: "var(--muted)" }}>Page:</label>
                  <input
                    type="number"
                    min={1}
                    className={styles.input}
                    style={{ width: 80 }}
                    value={citePage}
                    onChange={e => setCitePage(Math.max(1, Number(e.target.value) || 1))}
                  />
                  <button type="button" className={styles.btnSecondary} style={{ flex: 1 }} onClick={insertCitationIntoActiveSection}>
                    Insert Citation
                  </button>
                </div>
              </div>
            </div>

            <div className={styles.intelBlock}>
              <div className={styles.intelHead}><Scale size={13} /> Quick Legal Citations</div>
              <div style={{ display: "grid", gap: 5, marginTop: 6 }}>
                {LEGAL_CITATIONS.map(cit => (
                  <button
                    key={cit}
                    type="button"
                    className={styles.btnSecondary}
                    style={{ justifyContent: "flex-start", fontSize: 11.5 }}
                    onClick={() => insertLegalCitation(cit)}
                  >
                    + {cit}
                  </button>
                ))}
              </div>
            </div>

            <div className={styles.intelBlock}>
              <div className={styles.intelHead}><GitCompare size={13} /> Version History &amp; Compare ({caseDrafts.length})</div>
              {caseDrafts.length === 0 ? (
                <p style={{ margin: "6px 0 0", fontSize: 12, color: "var(--muted)" }}>Save a version to enable history &amp; draft comparison.</p>
              ) : (
                <div style={{ display: "grid", gap: 6, marginTop: 6 }}>
                  <select className={styles.select} value={compareVersionId} onChange={e => setCompareVersionId(e.target.value)}>
                    <option value="">Compare current draft with saved version...</option>
                    {caseDrafts.map(d => (
                      <option key={d.id} value={d.id}>v{d.version} · {d.approvalStatus} · {new Date(d.createdAt * 1000).toLocaleDateString()}</option>
                    ))}
                  </select>
                  {compareDraft && activeSec && (
                    <div className={styles.compareBox}>
                      <div style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 11.5, fontWeight: 700, marginBottom: 4 }}>
                        <FileDiff size={12} /> Comparing with v{compareDraft.version}: {activeSec.title}
                      </div>
                      <p style={{ margin: 0, fontSize: 11.5, color: "var(--muted)", whiteSpace: "pre-wrap" }}>
                        {compareDraft.sections.find(s => s.id === activeSec.id)?.body || "(Section not present in selected version)"}
                      </p>
                    </div>
                  )}
                  {caseDrafts.slice(0, 4).map(d => (
                    <div key={d.id} style={{ display: "flex", justifyContent: "space-between", fontSize: 11.5, paddingTop: 4, borderTop: "1px solid var(--border)" }}>
                      <span><strong>v{d.version}</strong> · {d.approvalStatus === "approved" && <CheckCircle2 size={11} />} {d.approvalStatus}</span>
                      <span style={{ color: "var(--muted)" }}>{new Date(d.createdAt * 1000).toLocaleDateString()}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </aside>
      </div>
    </div>
  );
}
