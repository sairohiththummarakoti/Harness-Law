"""Compare teacher records with the answer key from Keshav Kaushik's authorship section.

    python distill/compare_key.py distill/out/article-qwen distill/out/article-ergo

The key is taken from the petition section (pages 8, 11, 14, 15: A04, A07, A10, A11).
Roles follow each paper's own contribution statement (A07 also credits K.K. with validation,
which the petition page leaves out).
"""
import json
import re
import sys
from pathlib import Path

KEY = {
    "Bhardwaj_BTH": {"label": "A04", "venue": "Electronics", "volume": "11", "issue": "19",
            "article_number_or_pages": "2992", "doi": "10.3390/electronics11192992",
            "beneficiary_position": 2, "n_authors": 6, "corresponding_author": False,
            # from the paper's own statement (the petition page lists only five of these)
            "roles": {"conceptualization", "methodology", "software", "validation", "investigation",
                      "original draft", "review and editing"},
            "absent": {"issue"}},   # MDPI prints "Electronics 2022, 11, 2992": no issue number
    "Comparison-of-IoT": {"label": "A07", "venue": "Processes", "volume": "10", "issue": "10",
            "article_number_or_pages": "1952", "doi": "10.3390/pr10101952",
            "beneficiary_position": 2, "n_authors": 6, "corresponding_author": False,
            "roles": {"conceptualization", "methodology", "software", "validation", "investigation",
                      "original draft", "review and editing"},
            "absent": {"issue"}},
    "Demystifying-quantum": {"label": "A10", "venue": "Security and Privacy", "volume": "6", "issue": "3",
            "article_number_or_pages": "e284", "doi": "10.1002/spy2.284",
            "beneficiary_position": 1, "n_authors": 2, "corresponding_author": True, "roles": None,
            # the downloaded PDF is the authors' manuscript: no journal header, volume or DOI in it
            "absent": {"venue", "volume", "issue", "article_number_or_pages", "doi"}},
    "Dwivedi_Blockchain": {"label": "A11", "venue": "Transactions on Emerging Telecommunications Technologies",
            "volume": "35", "issue": "4", "article_number_or_pages": "e4329", "doi": "10.1002/ett.4329",
            "beneficiary_position": 3, "n_authors": 5, "corresponding_author": False, "roles": None},
}
FIELDS = ["venue", "volume", "issue", "article_number_or_pages", "doi", "beneficiary_position",
          "n_authors", "corresponding_author", "roles"]
ROLE_WORDS = {"conceptualization": "conceptuali", "methodology": "methodolog", "software": "software",
              "validation": "validation", "investigation": "investigation", "original draft": "original draft",
              "review and editing": "review"}


def loose(s):
    return re.sub(r"[^a-z0-9]", "", str(s).lower())


def roles_of(rec):
    text = " ".join(rec.get("contribution_roles") or []).lower()
    return {r for r, w in ROLE_WORDS.items() if w in text}


def score(rec, key):
    out = {}
    for f in FIELDS:
        want = key[f]
        if f == "roles":
            if want is None:
                out[f] = "-"
                continue
            got = roles_of(rec)
            out[f] = "ok" if got == want else f"missing {sorted(want - got)} extra {sorted(got - want)}"
            continue
        got = len(rec.get("authors") or []) if f == "n_authors" else rec.get(f)
        if f in key.get("absent", ()):
            out[f] = "ok" if got in (None, "", []) else f"got {got!r} (not in this PDF)"
            continue
        if f == "article_number_or_pages":
            got = re.sub(r"^(article|art\.?|no\.?)\s*", "", str(got or ""), flags=re.I)
        if f == "venue":
            ok = loose(want) in loose(got or "") or loose(got or "") in loose(want) and got
        else:
            ok = loose(got) == loose(want)
        out[f] = "ok" if ok else f"got {got!r}"
    return out


def records(folder):
    recs = {}
    for line in open(Path(folder) / "pairs.jsonl", encoding="utf-8"):
        row = json.loads(line)
        recs[row["meta"]["file_name"]] = json.loads(row["messages"][-1]["content"])
    return recs


def main(folders):
    total = {}
    for match, key in KEY.items():
        print(f"\n=== {key['label']}  ({match})")
        for folder in folders:
            name = Path(folder).name
            recs = records(folder)
            rec = next((r for fn, r in recs.items() if loose(match) in loose(fn)), None)   # by file name
            if rec is None:
                print(f"  {name:16s} no record (rejected or missing)")
                total.setdefault(name, [0, 0])[1] += len(FIELDS) - (key["roles"] is None)
                continue
            res = score(rec, key)
            for f, v in res.items():
                if v == "-":
                    continue
                t = total.setdefault(name, [0, 0])
                t[0] += v == "ok"
                t[1] += 1
            bad = {f: v for f, v in res.items() if v not in ("ok", "-")}
            print(f"  {name:16s} {sum(v == 'ok' for v in res.values())}/{sum(v != '-' for v in res.values())} correct"
                  + ("" if not bad else "  " + "; ".join(f"{f}: {v}" for f, v in bad.items())))
    print("\nTotal fields correct:")
    for name, (ok, n) in total.items():
        print(f"  {name:16s} {ok}/{n}")


if __name__ == "__main__":
    main(sys.argv[1:])
