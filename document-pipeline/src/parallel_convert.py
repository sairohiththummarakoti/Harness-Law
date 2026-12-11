"""Parallel PDF conversion: Docling page ranges on several worker invocations at once, Textract alongside.

  plan()  splits the PDF into Docling page ranges (about FANOUT_PAGES pages each, never across scanned pages
          that go to Textract) plus the list of pages for Textract
  run()   converts the first range in this Lambda and sends the other ranges to copies of the worker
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


def plan(n_pages, pdf_type, scanned_pages, textract=True, size=None):
    """{"ranges": [(first, last, ocr), ...], "textract_pages": [...]} in page order."""
    import textract_pages

    size = size or settings.FANOUT_PAGES
    if pdf_type == "hybrid" and textract:
        ranges = []
        for kind, first, last in textract_pages.runs(n_pages, scanned_pages):
            if kind == "text":
                ranges += [(a, b, False) for a, b in split(first, last, size)]
        return {"ranges": ranges, "textract_pages": list(scanned_pages)}
    ocr = pdf_type != "native"
    return {"ranges": [(a, b, ocr) for a, b in split(1, n_pages, size)], "textract_pages": []}


def run(the_plan, convert_local, convert_remote, read_textract, timer, fanout=True, hedge_s=None):
    """Returns ({first_page: DoclingDocument}, stats). The callables:
      convert_local(first, last, ocr)  -> DoclingDocument                 (in this Lambda)
      convert_remote(first, last, ocr) -> (DoclingDocument, facts dict)    (in a copy of the worker)
      read_textract(pages)             -> [DoclingDocument, one per page] (raises on failure)
    """
    hedge_s = settings.FANOUT_HEDGE_S if hedge_s is None else hedge_s
    ranges = the_plan["ranges"]
    local_ranges = ranges[:1] if fanout and len(ranges) > 1 else ranges
    remote_ranges = ranges[1:] if fanout and len(ranges) > 1 else []
    parts, stats = {}, {"remote_ok": 0, "remote_hedged": 0, "remote_failed": 0, "textract_failed": False}

    pool = ThreadPoolExecutor(max_workers=len(remote_ranges) + 1)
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

    def remote_job(first, last, ocr):
        with timer.step("docling_part", pages=f"{first}-{last}", ocr=ocr, where="lambda") as rec:
            doc, facts = convert_remote(first, last, ocr)
            rec.update(facts)
            return doc

    remote = {pool.submit(remote_job, a, b, o): (a, b, o) for a, b, o in remote_ranges}

    with timer.step("docling_convert", ocr=any(o for _, _, o in ranges), parts=len(ranges),
                    parallel=len(remote_ranges) + 1) as total:
        for a, b, o in local_ranges:
            with timer.step("docling_part", pages=f"{a}-{b}", ocr=o, where="here"):
                parts[a] = convert_local(a, b, o)
        done, pending = wait(remote, timeout=hedge_s) if remote else (set(), set())
        for future in list(done) + list(pending):
            a, b, o = remote[future]
            if future in done and future.exception() is None:
                parts[a] = future.result()
                stats["remote_ok"] += 1
                continue
            stats["remote_hedged" if future in pending else "remote_failed"] += 1
            with timer.step("docling_part", pages=f"{a}-{b}", ocr=o, where="here",
                            reason="slow copy" if future in pending else f"copy failed: {future.exception()}"[:200]):
                parts[a] = convert_local(a, b, o)
        total["pages"] = sum(b - a + 1 for a, b, _ in ranges)

    if textract_future is not None:
        scanned_docs = textract_future.result()
        if scanned_docs is None:                          # Textract failed: OCR those pages with Docling
            stats["textract_failed"] = True
            import textract_pages
            for kind, a, b in textract_pages.runs(max(the_plan["textract_pages"]), the_plan["textract_pages"]):
                if kind == "scanned":
                    with timer.step("docling_part", pages=f"{a}-{b}", ocr=True, where="here", reason="textract failed"):
                        parts[a] = convert_local(a, b, True)
        else:
            for d in scanned_docs:
                parts[min(d.pages)] = d
    pool.shutdown(wait=False, cancel_futures=True)
    return parts, stats


def join(parts):
    from docling_core.types.doc import DoclingDocument

    ordered = [parts[k] for k in sorted(parts)]
    return ordered[0] if len(ordered) == 1 else DoclingDocument.concatenate(ordered)

