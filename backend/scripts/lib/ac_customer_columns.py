# -*- coding: utf-8 -*-
"""Customer details never go into the tracked AutoCount cuts under scripts/data/.

`without_customers(obj)` empties the columns named in ac-customer-columns.json,
empties a note cell that writes a place or a contact (ac-note-places.json),
and masks a Malaysian mobile number written inside any other text, keeping every
row, key and position. The exporters call it for the tracked folder; a cut that
needs the real customer goes to another folder with OUT_DIR.

  python backend/scripts/lib/ac_customer_columns.py <file.json.gz> ...
"""
import gzip
import json
import os
import re
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
TRACKED = os.path.realpath(os.path.join(HERE, "..", "data"))
with open(os.path.join(HERE, "ac-customer-columns.json"), encoding="utf-8") as f:
    COLUMNS = frozenset(json.load(f))
with open(os.path.join(HERE, "ac-note-places.json"), encoding="utf-8") as f:
    _NOTES = json.load(f)
NOTE_COLUMNS = frozenset(_NOTES["columns"])
PLACE = re.compile(_NOTES["pattern"], re.I)
MOBILE = re.compile(r"(?<![\w.-])(?:\+?6?0)1\d[\s-]?\d{3,4}[\s-]?\d{3,4}(?![\w.])")


def _cell(name, x):
    if name in COLUMNS or (name in NOTE_COLUMNS and isinstance(x, str) and PLACE.search(x)):
        return None
    return without_customers(x)


def without_customers(v):
    if isinstance(v, str):
        return MOBILE.sub("(phone removed)", v)
    if isinstance(v, list):
        return [without_customers(x) for x in v]
    if not isinstance(v, dict):
        return v
    out = {k: _cell(k, x) for k, x in v.items()}
    for k, fields in v.items():
        rows = v.get(k[:-7]) if k.endswith("_fields") else None
        if isinstance(fields, list) and isinstance(rows, list):
            out[k] = fields
            out[k[:-7]] = [[_cell(fields[i], x) for i, x in enumerate(r)] for r in rows]
    return out


def for_folder(folder, obj):
    return without_customers(obj) if os.path.realpath(folder) == TRACKED else obj


if __name__ == "__main__":
    for path in sys.argv[1:]:
        with gzip.open(path, "rt", encoding="utf-8-sig") as f:
            before = json.load(f)
        after = without_customers(before)
        if after == before:
            print("already clean  %s" % os.path.basename(path))
            continue
        with open(path, "wb") as raw, gzip.GzipFile(filename="", mode="wb", fileobj=raw, mtime=0) as f:
            f.write(json.dumps(after, ensure_ascii=False).encode("utf-8"))
        print("emptied        %s" % os.path.basename(path))
