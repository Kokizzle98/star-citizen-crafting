#!/usr/bin/env python3
"""
build_blueprint_dataset.py: baut den Bauplan-Datensatz fuer Vector Desktop (Bauplan-Tracker), Offline-Bau aus oeffentlichen Quellen.

Quellen (nur lesen):
  * SCMDB_DATA  crafting_blueprints-<version>.json  -> Rezept (Slots, Rohstoffe/Items, Menge, Mindestqualitaet, Zeit)
  * SCMDB_DATA  merged-<version>.json               -> Quellen: Auftraege mit blueprintRewards -> blueprintPools
  * scunpacked  blueprints.json                     -> Output-Klasse, Default-Verfuegbarkeit, Belohnungs-Pools
  * scunpacked  labels.json                         -> Lokalisierungsschluessel des Produktnamens (fuer global.ini)

Es gibt keinen Netzzugriff und keinen Rueckgriff auf andere Ordner. Ausgabe: blueprints_<version>.json im angegebenen Ausgabeordner.

Aufruf:  python build_blueprint_dataset.py --scmdb <ordner data/> --scunpacked <ordner> --out <ordner> --herkunft <herkunft.json>
"""
import argparse
import collections
import datetime as dt
import hashlib
import json
import os
import pathlib

DATASET_VERSION = 1
GENERATOR = "08_Tools_Prototypes/data_collection/build_blueprint_dataset.py"     # Formatkennung in den Ausgaben (Teil der Pruefsumme), kein Pfad


def rel(p):
    """Quellpfad fuers Manifest: relativ zum Eingangsordner (VECTOR_QUELLEN_BASIS), sonst unveraendert mit Schraegstrichen."""
    basis = os.environ.get("VECTOR_QUELLEN_BASIS")
    if basis:
        try:
            return "eingang/" + str(p.relative_to(pathlib.Path(basis))).replace("\\", "/")
        except ValueError:
            pass
    return str(p).replace("\\", "/")


def herkunft_felder(pfad):
    """Technische Herkunft (Repository, Revision, Pruefsummen) und offene Rechte getrennt."""
    h = json.loads(pathlib.Path(pfad).read_text(encoding="utf-8-sig"))
    return {"license_note": h["rechte_hinweis"], "herkunft": h["herkunft"]}


def sha(p):
    return hashlib.sha256(p.read_bytes()).hexdigest()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--scmdb", required=True, help="SCMDB-Ordner data/")
    ap.add_argument("--scunpacked", required=True, help="scunpacked-Ordner")
    ap.add_argument("--channel", default="live")
    ap.add_argument("--herkunft", required=True, help="JSON mit technischer Herkunft (von build_public_catalogs.py)")
    ap.add_argument("--out", required=True)
    a = ap.parse_args()

    scm = pathlib.Path(a.scmdb)
    scu = pathlib.Path(a.scunpacked)
    lt = json.loads((scm / "latest.json").read_text(encoding="utf-8"))["channels"][a.channel]
    version = lt["version"]
    f_bp = scm / lt["files"]["crafting_blueprints"]
    f_mg = scm / lt["files"]["merged"]
    f_ubp, f_lab = scu / "blueprints.json", scu / "labels.json"
    bp = json.loads(f_bp.read_text(encoding="utf-8"))
    mg = json.loads(f_mg.read_text(encoding="utf-8"))
    ubp = {x["UUID"]: x for x in json.loads(f_ubp.read_text(encoding="utf-8"))}
    lab = json.loads(f_lab.read_text(encoding="utf-8"))

    # ---- Lokalisierung: englischer Text -> Schluessel (nur Itemnamen), Klassenname -> Schluessel
    rev = collections.defaultdict(list)
    low = {}
    for k, v in lab.items():
        k = k.split(",", 1)[0]            # labels.json: "item_Name...,P" -> Schluessel ohne Zusatz
        kl = k.lower()
        low[kl] = k
        if kl.startswith(("item_name", "vehicle_name")) and not kl.endswith("_short"):
            rev[v.strip()].append(k)

    # ---- Quellen: Auftraege -> Pools -> Bauplaene
    pools = mg["blueprintPools"]
    contracts, cidx = [], {}
    bp_src = collections.defaultdict(dict)        # bp-guid -> {contract-index: chance}
    used_pools = set()
    for c in mg["contracts"]:
        for r in c.get("blueprintRewards") or []:
            p = pools.get(r.get("blueprintPool"))
            if not p:
                continue
            used_pools.add(r["blueprintPool"])
            loc = []
            for kind in ("location", "locality"):
                for e in ((c.get("prerequisites") or {}).get(kind) or []):
                    if e.get("name"):
                        loc.append(e["name"])
            ms = c.get("minStanding") or {}
            key = (c.get("title"), c.get("contractorName"), c.get("missionType"), tuple(c.get("systems") or []),
                   tuple(loc), ms.get("name"), r.get("poolName"))
            if key not in cidx:
                cidx[key] = len(contracts)
                contracts.append({"title": c.get("title"), "contractor": c.get("contractorName"),
                                  "type": c.get("missionType"), "category": c.get("category"),
                                  "systems": c.get("systems") or [], "where": loc, "illegal": bool(c.get("illegal")),
                                  "min_standing": ms.get("name"), "reward_uec": c.get("rewardUEC"),
                                  "pool": r.get("poolName"), "trigger": r.get("trigger"), "chance": r.get("chance"),
                                  "variants": 0})
            ci = cidx[key]
            contracts[ci]["variants"] += 1
            for e in p["blueprints"]:
                bp_src[e["blueprintRecord"]][ci] = r.get("chance")
    pool_only = collections.defaultdict(list)     # Pools ohne bekannten Auftrag (Events o. ae.)
    for g, p in pools.items():
        if g not in used_pools:
            for e in p["blueprints"]:
                pool_only[e["blueprintRecord"]].append(p.get("name"))

    # ---- Bauplaene
    out, stats = [], collections.Counter()
    for b in bp["blueprints"]:
        g = b["guid"]
        u = ubp.get(g, {})
        o = u.get("Output", {})
        names = {n for n in (b.get("productName"), o.get("Name")) if n and "PLACEHOLDER" not in n}
        keys = set()
        cls = o.get("Class")
        if cls and ("item_name" + cls.lower()) in low:
            keys.add(low["item_name" + cls.lower()])
        for n in names:
            keys.update(rev.get(n.strip(), []))
        t = b["tiers"][0] if b.get("tiers") else {}
        slots = []
        for s in t.get("slots") or []:
            opts = [{"kind": x.get("type"), "name": x.get("resourceName") or x.get("itemName"),
                     "qty": x.get("quantity"), "min_q": x.get("minQuality")} for x in s.get("options") or []]
            mods = [{"name": m.get("propertyName"), "q": [m.get("startQuality"), m.get("endQuality")],
                     "mod": [m.get("modifierAtStart"), m.get("modifierAtEnd")]} for m in s.get("modifiers") or []]
            slots.append({"name": s.get("name"), "options": opts, "modifiers": mods})
        av = u.get("Availability", {})
        rec = {"id": g, "tag": b.get("tag"), "name": b.get("productName") or o.get("Name"),
               "class": cls, "gear": b.get("gear"), "type": b.get("type") or o.get("Type"),
               "subtype": b.get("subtype") or o.get("Subtype"), "item_type": o.get("Type"), "grade": o.get("Grade"),
               "manufacturer": b.get("manufacturer"), "loc_keys": sorted(keys),
               "default": bool(av.get("Default")), "craft_s": t.get("craftTimeSeconds"), "slots": slots,
               "sources": [[ci, ch] for ci, ch in sorted(bp_src.get(g, {}).items())],
               "pools_without_contract": sorted(set(pool_only.get(g, [])))}
        stats["blueprints"] += 1
        stats["with_loc_key"] += bool(keys)
        stats["with_contract"] += bool(rec["sources"])
        stats["pool_only"] += bool(not rec["sources"] and rec["pools_without_contract"])
        stats["default"] += rec["default"]
        stats["no_source"] += bool(not rec["sources"] and not rec["pools_without_contract"] and not rec["default"])
        out.append(rec)

    ds = {"dataset": "vector_desktop_blueprints", "dataset_version": DATASET_VERSION, "game_version": version,
          "generated_at": dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds"),
          "generator": GENERATOR,
          **herkunft_felder(a.herkunft),
          "sources": {rel(p): sha(p) for p in (f_bp, f_mg, f_ubp, f_lab)},
          "stats": dict(stats), "contracts": contracts, "blueprints": out}
    od = pathlib.Path(a.out)
    od.mkdir(parents=True, exist_ok=True)
    f = od / f"blueprints_{version}.json"
    f.write_text(json.dumps(ds, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(f"{f.name}  ({f.stat().st_size/1e6:.1f} MB)")
    print(json.dumps(dict(stats), ensure_ascii=False), "- Auftraege (zusammengefasst):", len(contracts))


if __name__ == "__main__":
    main()
