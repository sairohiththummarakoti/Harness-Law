"""Parallel PDF conversion: Docling page ranges on several worker invocations at once, Textract alongside.

  plan()  groups the pages Docling reads into at most FANOUT_MAX_PARTS parts of about FANOUT_PAGES pages
          (a part can hold several page ranges, e.g. the text pages between scanned ones) plus the list of
          pages for Textract
  run()   converts the first part in this Lambda and sends the other parts to copies of the worker
          (synchronous Lambda invokes, all at the same time); Textract runs at the same time too.
          A range whose remote copy fails, or is still running FANOUT_HEDGE_S seconds after this Lambda
          finished its own work (e.g. a cold container), is converted here instead, so a slow copy never
          makes the upload slower than converting everything in one Lambda.
          The parts are joined in page order (DoclingDocument.concatenate keeps page numbers).
"""
from concurrent.futures import ThreadPoolExecutor, wait

import settings


def split(first, last, size):
    size = max(1, size)
    return [(a, min(a + size - 1, last)) for a in range(first, last + 1, size)]


def group(runs, size, max_parts):
    """Groups of page ranges, each about `size` pages, at most `max_parts` groups, page order kept.
    runs: [(first, last), ...] consecutive pages to convert (e.g. the text pages between scanned ones)."""
    total = sum(b - a + 1 for a, b in runs)
    if total == 0:
        return []
    n_groups = max(1, min(max_parts, -(-total // max(1, size))))
    per_group = -(-total // n_groups)
    groups, current, filled = [], [], 0
    for a, b in runs:
        while a <= b:
            take = min(b - a + 1, per_group - filled)
            current.append((a, a + take - 1))
            filled += take
            a += take
            if filled == per_group:
                groups.append(current)
                current, filled = [], 0
    if current:
        groups.append(current)
    return groups


def plan(n_pages, pdf_type, scanned_pages, textract=True, size=None, max_parts=None):
    """{"groups": [{"ocr": bool, "ranges": [(first, last), ...]}, ...], "textract_pages": [...]}.
    Each group is converted by one Lambda (this one for the first group, copies for the others)."""
    import textract_pages

    max_parts = max_parts or settings.FANOUT_MAX_PARTS
    if pdf_type == "scanned" and settings.SCANNED_ROUTE == "textract":
        return {"groups": [], "textract_pages": list(range(1, n_pages + 1))}
    ocr = pdf_type != "native" and not (pdf_type == "hybrid" and textract)
    size = size or (settings.FANOUT_PAGES_OCR if ocr else settings.FANOUT_PAGES)
    if pdf_type == "hybrid" and textract:
        runs = [(a, b) for kind, a, b in textract_pages.runs(n_pages, scanned_pages) if kind == "text"]
        return {"groups": [{"ocr": False, "ranges": g} for g in group(runs, size, max_parts)],
                "textract_pages": list(scanned_pages)}
    return {"groups": [{"ocr": ocr, "ranges": g} for g in group([(1, n_pages)], size, max_parts)],
            "textract_pages": []}


def _label(g):
    return ",".join(f"{a}-{b}" if a != b else f"{a}" for a, b in g["ranges"])


def run(the_plan, convert_local, convert_remote, read_textract, timer, fanout=True, hedge_s=None):
    """Returns ({first_page: DoclingDocument}, stats). The callables:
      convert_local(ranges, ocr)  -> {first_page: DoclingDocument}            (in this Lambda)
      convert_remote(ranges, ocr) -> ({first_page: DoclingDocument}, facts)    (in a copy of the worker)
      read_textract(pages)        -> [DoclingDocument, one per page]          (raises on failure)
    """
    hedge_s = settings.FANOUT_HEDGE_S if hedge_s is None else hedge_s
    groups = the_plan["groups"]
    local_groups = groups[:1] if fanout and len(groups) > 1 else groups
    remote_groups = groups[1:] if fanout and len(groups) > 1 else []
    parts, stats = {}, {"remote_ok": 0, "remote_hedged": 0, "remote_failed": 0, "textract_failed": False}

    pool = ThreadPoolExecutor(max_workers=len(remote_groups) + 1)
    textract_future = None
    if the_plan["textract_pages"]:
        def textract_job():
            with timer.step("textract", pages=len(the_plan["textract_pages"]), dpi=settings.TEXTRACT_DPI) as rec:
                try:
                    return read_textract(the_plan["textract_pages"])
                except Exception as e:                  # access, throttling, unsupported page...
                    rec["error"] = str(e)[:300]
                    return None
        textract_future = pool.submit(textract_job)

    def remote_job(g):
        with timer.step("docling_part", pages=_label(g), ocr=g["ocr"], where="lambda") as rec:
            docs, facts = convert_remote(g["ranges"], g["ocr"])
            rec.update(facts)
            return docs

    remote = {pool.submit(remote_job, g): g for g in remote_groups}

    with timer.step("docling_convert", ocr=any(g["ocr"] for g in groups), parts=len(groups),
                    parallel=len(remote_groups) + 1) as total:
        for g in local_groups:
            with timer.step("docling_part", pages=_label(g), ocr=g["ocr"], where="here"):
                parts.update(convert_local(g["ranges"], g["ocr"]))
        done, pending = wait(remote, timeout=hedge_s) if remote else (set(), set())
        for future in list(done) + list(pending):
            g = remote[future]
            if future in done and future.exception() is None:
                parts.update(future.result())
                stats["remote_ok"] += 1
                continue
            stats["remote_hedged" if future in pending else "remote_failed"] += 1
            with timer.step("docling_part", pages=_label(g), ocr=g["ocr"], where="here",
                            reason="slow copy" if future in pending else f"copy failed: {future.exception()}"[:200]):
                parts.update(convert_local(g["ranges"], g["ocr"]))
        total["pages"] = sum(b - a + 1 for g in groups for a, b in g["ranges"])

    if textract_future is not None:
        scanned_docs = textract_future.result()
        if scanned_docs is None:                          # Textract failed: OCR those pages with Docling
            stats["textract_failed"] = True
            import textract_pages
            runs = [(a, b) for kind, a, b in textract_pages.runs(max(the_plan["textract_pages"]),
                                                                 the_plan["textract_pages"]) if kind == "scanned"]
            with timer.step("docling_part", pages=",".join(f"{a}-{b}" for a, b in runs), ocr=True, where="here",
                            reason="textract failed"):
                parts.update(convert_local(runs, True))
        else:
            for d in scanned_docs:
                parts[min(d.pages)] = d
    pool.shutdown(wait=False, cancel_futures=True)
    return parts, stats


def join(parts):
    from docling_core.types.doc import DoclingDocument

    ordered = [parts[k] for k in sorted(parts)]
    return ordered[0] if len(ordered) == 1 else DoclingDocument.concatenate(ordered)

