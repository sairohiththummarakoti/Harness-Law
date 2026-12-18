"""Pure-Python helpers used by bakeoff.ipynb (formatting, scoring). Kept in one file so they can be tested."""
import json
import re

FIELDS_EXACT = ["publication_type", "beneficiary_position", "corresponding_author", "issue_year", "retracted"]
FIELDS_LOOSE = ["title", "venue", "volume", "issue", "article_number_or_pages", "doi"]
ROLE_WORDS = {"conceptualization": "conceptuali", "methodology": "methodolog", "software": "software",
              "validation": "validation", "formal analysis": "formal", "investigation": "investigation",
              "resources": "resources", "data curation": "curation", "original draft": "original draft",
              "review and editing": "review", "visualization": "visuali", "supervision": "supervision",
              "project administration": "administration", "funding acquisition": "funding"}


def loose(s):
    return re.sub(r"[^a-z0-9]", "", str(s if s is not None else "").lower())


def load_jsonl(path):
    with open(path, encoding="utf-8") as f:
        return [json.loads(line)["messages"] for line in f if line.strip()]


def prompt_text(tok, messages):
    """Exactly what the model sees at runtime: system + user, generation prompt, thinking off (Qwen3)."""
    return tok.apply_chat_template(messages[:-1], tokenize=False, add_generation_prompt=True,
                                   enable_thinking=False)


def build_example(tok, messages, max_len):
    """input_ids + labels: loss only on the answer (Ergo's JSON) and the end-of-turn token."""
    p = tok(prompt_text(tok, messages), add_special_tokens=False)["input_ids"]
    c = tok(messages[-1]["content"] + tok.eos_token, add_special_tokens=False)["input_ids"]
    if len(p) + len(c) > max_len:
        return None                                    # too long: skipped and counted, never cut mid-paper
    return {"input_ids": p + c, "attention_mask": [1] * (len(p) + len(c)), "labels": [-100] * len(p) + c}


def parse_json(text):
    text = re.sub(r"^```(?:json)?\s*|\s*```$", "", (text or "").strip(), flags=re.M)
    start = text.find("{")
    if start < 0:
        return None
    try:
        obj, _ = json.JSONDecoder().raw_decode(text[start:])
        return obj if isinstance(obj, dict) else None
    except ValueError:
        return None


def roles(rec):
    text = " ".join(map(str, rec.get("contribution_roles") or [])).lower()
    return {r for r, w in ROLE_WORDS.items() if w in text}


def score(pred, ref, source_text):
    """Field-by-field agreement of the student's record with Ergo's checked record (the reference)."""
    out = {"json_valid": pred is not None}
    if pred is None:
        for f in FIELDS_EXACT + FIELDS_LOOSE + ["n_authors", "roles"]:
            out[f] = False
        out["quotes_grounded"] = None
        return out
    for f in FIELDS_EXACT:
        out[f] = pred.get(f) == ref.get(f)
    for f in FIELDS_LOOSE:
        out[f] = loose(pred.get(f)) == loose(ref.get(f))
    out["n_authors"] = len(pred.get("authors") or []) == len(ref.get("authors") or [])
    out["roles"] = roles(pred) == roles(ref)
    src = loose(source_text)
    qs = [q.get("quote") for q in pred.get("quotes") or [] if isinstance(q, dict) and q.get("quote")]
    out["quotes_grounded"] = (sum(loose(q) in src for q in qs) / len(qs)) if qs else None
    return out


def summarize(rows):
    fields = [k for k in rows[0] if k != "quotes_grounded"]
    acc = {f: sum(bool(r[f]) for r in rows) / len(rows) for f in fields}
    field_cols = [f for f in fields if f != "json_valid"]
    g = [r["quotes_grounded"] for r in rows if r["quotes_grounded"] is not None]
    return {"field_accuracy": round(100 * sum(acc[f] for f in field_cols) / len(field_cols), 1),
            "json_valid": round(100 * acc["json_valid"], 1),
            "quotes_grounded": round(100 * sum(g) / len(g), 1) if g else None,
            "per_field": {f: round(100 * v, 1) for f, v in acc.items()}}
