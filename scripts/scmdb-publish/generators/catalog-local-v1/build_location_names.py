"""Ortsnamen-Datensatz für Vector Desktop (location_names.py) aus der Lokalisierung (labels.json des ScDataDumper-Exports).

Nimmt nur Schlüssel, die im Game.log als Ortskennung vorkommen können (Raststationen RR_…, Gateways …_JPStation,
Planeten/Monde, Außenposten, Siedlungen, Stationen im Keeger-Gürtel …). Ergebnis: englische Namen als Rückfall,
wenn die global.ini des Spiels nicht lesbar ist. Die App bevorzugt zur Laufzeit die global.ini der Spielsprache.

Aufruf:  python build_location_names.py <labels.json> <ziel.json> <build>
"""
import json
import re
import sys

KEEP = re.compile(r"^(RR_|Stanton|Pyro|Nyx|Outpost_|GrimHEX|TheCollectorAsteroid|PrisonMine|Delamar_|AsteroidClusterBase)", re.I)
DROP = re.compile(r"(_desc|_description|_entrance_desc|_subtitle|_ShortDesc|_long|_tooltip)$", re.I)


def main(src, dst, build, herkunft=None):
    labels = json.load(open(src, encoding="utf-8"))
    if isinstance(labels, dict) and "labels" in labels and isinstance(labels["labels"], dict):
        labels = labels["labels"]
    out = {}
    for k, v in labels.items():
        k0 = k.split(",", 1)[0]
        if not KEEP.match(k0) or DROP.search(k0) or not isinstance(v, str):
            continue
        v = v.replace(" ", " ").strip()
        if not v or len(v) > 60 or "\n" in v or "~" in v or "%" in v:
            continue
        out[k0] = v
    extra = {}
    quelle = "ScDataDumper labels.json (english)"
    if herkunft:       # öffentlicher Bau: tatsächliche Herkunft und offene Rechte getrennt
        h = json.load(open(herkunft, encoding="utf-8-sig"))
        quelle = h["herkunft"]["locations_quelle"]
        extra = {"herkunft": h["herkunft"], "rechte_hinweis": h["rechte_hinweis"]}
    json.dump({"source": quelle, "build": build, "count": len(out), **extra,
               "names": dict(sorted(out.items(), key=lambda kv: kv[0].lower()))},
              open(dst, "w", encoding="utf-8"), ensure_ascii=False, separators=(",", ":"))
    print(f"{len(out)} Namen -> {dst}")


if __name__ == "__main__":
    main(*sys.argv[1:5])
