"use client";

import { useRef, useState } from "react";
import { PencilLine } from "lucide-react";

/** Already-collected details stay readable until the applicant chooses to edit. */
export function SavedProfileField({ label, value, onChange, type = "text" }: {
  label: string; value: string; onChange: (value: string) => void; type?: string;
}) {
  const [editing, setEditing] = useState(() => !value.trim());
  const editButton = useRef<HTMLButtonElement>(null);
  return editing || !value.trim() ? <div className="profile-detail-field">
    <label className="field"><span className="field-label">{label}</span><input className="input" type={type} value={value} onChange={event => onChange(event.target.value)} autoFocus={editing && !!value} /></label>
    {value.trim() && <button className="link-button" type="button" onClick={() => { setEditing(false); requestAnimationFrame(() => editButton.current?.focus()); }}>Done editing {label.toLowerCase()}</button>}
  </div> : <div className="profile-detail-field saved-profile-field">
    <div><span className="field-label">{label}</span><p>{value}</p></div>
    <button ref={editButton} className="link-button" type="button" aria-label={`Edit ${label.toLowerCase()}`} onClick={() => setEditing(true)}><PencilLine size={14} aria-hidden="true" />Edit</button>
  </div>;
}
