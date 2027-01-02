#!/usr/bin/env python3
"""
build_catalog_dataset.py: Zuordnungs-Datensatz (Mapping-Schicht) fuer Vector Desktop, Offline-Bau aus den oeffentlichen scunpacked-Daten.

Loest Rohwerte aus Game.log und Telemetrie auf:
  resourceGUID      -> Rohstoff/Commodity (Name, Raffinade, Abbau- und Verkaufsorte)
  itemClassGUID / itemName / ItemClass -> Item (Name, Typ, Groesse, Grad, Hersteller)
  vehicle class_name (Telemetrie)      -> Schiff/Fahrzeug (Name, Hersteller, Rolle, Groesse, Crew, Fracht)
dazu je Eintrag den Lokalisierungsschluessel (fuer die deutsche global.ini des Spiels).

Eingabe: ein Ordner mit den scunpacked-Dateien (items, ships, labels, resources/*) und MANIFEST.json, dazu die Herkunftsangabe des
Aufrufers (build_public_catalogs.py). Nur lesen. Es gibt keinen Netzzugriff und keinen Rueckgriff auf andere Ordner.
Ausgabe: catalog_<spielstand>.json im angegebenen Ausgabeordner.

Aufruf:  python build_catalog_dataset.py --scunpacked <ordner> --out <ordner> --herkunft <herkunft.json>
"""
import argparse
import datetime as dt
import hashlib
import json
import os
import pathlib
import re

DATASET_VERSION = 1
PH = "<= PLACEHOLDER =>"
GENERATOR = "08_Tools_Prototypes/data_collection/build_catalog_dataset.py"     # Formatkennung in den Ausgaben (Teil der Pruefsumme), kein Pfad


def rel(p):
    """Quellpfad fuers Manifest: relativ zum Eingangsordner (VECTOR_QUELLEN_BASIS), sonst unveraendert mit Schraegstrichen."""
    basis = os.environ.get("VECTOR_QUELLEN_BASIS")
    if basis:
        try:
            return "eingang/" + str(p.relative_to(pathlib.Path(basis))).replace("\\", "/")
        except ValueError:
            pass
    return str(p).replace("\\", "/")


def load(p):
    return json.loads(p.read_text(encoding="utf-8-sig"))


def herkunft_felder(pfad):
    """Technische Herkunft (Repository, Revision, Pruefsummen) und offene Rechte getrennt."""
    h = load(pathlib.Path(pfad))
    return {"license_note": h["rechte_hinweis"], "herkunft": h["herkunft"]}


def clean(s):
    return None if (s is None or s == PH or s == "") else s


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--scunpacked", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--herkunft", required=True, help="JSON mit technischer Herkunft (von build_public_catalogs.py)")
    a = ap.parse_args()
    scu = pathlib.Path(a.scunpacked)
    man = load(scu / "MANIFEST.json")
    m = re.search(r"(\d+\.\d+\.\d+)-(LIVE|PTU)\.(\d+)", man.get("commit_message", ""), re.I)
    version = f"{m.group(1)}-{m.group(2).lower()}.{m.group(3)}" if m else "unknown"
    files = {n: scu / n for n in ("items.json", "ships.json", "labels.json", "resources/commodities.json",
                                  "resources/resources.json", "resources/locations.json",
                                  "resources/commodity_trade_locations.json")}
    lab = load(files["labels.json"])
    lowkey = {}
    for k in lab:
        lowkey.setdefault(k.split(",", 1)[0].lower(), k.split(",", 1)[0])

    def key_for(prefix, cls):
        if not cls:
            return None
        return lowkey.get((prefix + cls).lower()) or lowkey.get((prefix + "_" + cls).lower())

    # ---- Commodities (Rohstoffe, Erze, Waren)
    com = {}
    for c in load(files["resources/commodities.json"]):
        com[c["UUID"]] = {"key": c.get("Key"), "name": clean(c.get("Name")), "refined": c.get("RefinedVersionName"),
                          "refined_id": c.get("RefinedVersionUUID"), "tier": c.get("Tier"),
                          "groups": [g.get("Name") for g in c.get("CommodityGroups") or [] if isinstance(g, dict)] or None,
                          "density": c.get("DensityGPerCc"), "mined_at": [], "sold_at": []}
    # ---- Vorkommen (Deposits) und Orte
    deposits = {}
    for r in load(files["resources/resources.json"]):
        parts = [{"id": p.get("ResourceTypeUUID"), "name": p.get("Name"), "pct": [p.get("MinPercentage"), p.get("MaxPercentage")],
                  "q": [(p.get("QualityRange") or {}).get("EffectiveMin"), (p.get("QualityRange") or {}).get("EffectiveMax")]}
                 for p in ((r.get("Composition") or {}).get("Parts") or [])]
        deposits[r["UUID"]] = {"key": r.get("Key"), "name": clean(r.get("Name")) or (r.get("Composition") or {}).get("DepositName"),
                               "kind": r.get("Kind"), "signature": r.get("Signature"), "parts": parts}
    places = []
    for l in load(files["resources/locations.json"]):
        locs = [{"name": x.get("Name"), "system": x.get("System"), "type": x.get("Type")} for x in l.get("Locations") or []]
        pi = len(places)
        places.append({"provider": (l.get("Provider") or {}).get("Name"), "locations": locs})
        for g in l.get("Groups") or []:
            for d in g.get("Deposits") or []:
                dep = deposits.get(d.get("ResourceUUID"))
                if not dep:
                    continue
                for p in dep["parts"]:
                    c = com.get(p["id"])
                    if c is not None:
                        c["mined_at"].append([pi, g.get("GroupName"), dep["name"], p["q"]])
    for t in load(files["resources/commodity_trade_locations.json"]):
        c = com.get(t.get("CommodityUUID"))
        if c is not None:
            c["sold_at"] = sorted({s.get("TradeLocationDisplayName") or s.get("TradeLocationClassName") for s in t.get("SoldAt") or []} - {None})
    for c in com.values():   # gleiche Ort/Gruppe/Vorkommen nur einmal
        seen, out = set(), []
        for e in c["mined_at"]:
            k = (e[0], e[1], e[2])
            if k not in seen:
                seen.add(k)
                out.append(e)
        c["mined_at"] = out

    # ---- Items
    items = {}
    for it in load(files["items.json"]):
        si = it.get("stdItem") or {}
        cls = it.get("className")
        rec = {"class": cls, "name": clean(it.get("name")), "type": it.get("type"), "subtype": it.get("subType"),
               "size": it.get("size"), "grade": it.get("grade"),
               "manufacturer": clean((si.get("Manufacturer") or {}).get("Name")),
               "scu": ((si.get("InventoryOccupancy") or {}).get("Volume") or {}).get("SCU"),
               "loc_key": key_for("item_Name", cls)}
        items[it.get("reference")] = rec

    # ---- Schiffe / Fahrzeuge
    ships = {}
    for s in load(files["ships.json"]):
        cls = s.get("ClassName")
        ifcs = ((s.get("FlightCharacteristics") or {}).get("IFCS") or {})
        spd = {k: ifcs.get(src) for k, src in (("scm", "ScmSpeed"), ("boost_fwd", "BoostSpeedForward"),
                                                ("boost_back", "BoostSpeedBackward"), ("nav", "MaxSpeed"))
               if isinstance(ifcs.get(src), (int, float)) and ifcs.get(src) > 0}   # m/s, fuer die Tempo-Skala der App
        ships[cls] = {"speed": spd or None,"id": s.get("UUID"), "name": clean(s.get("Name")), "manufacturer": (s.get("Manufacturer") or {}).get("Name"),
                      "career": s.get("Career"), "role": s.get("Role"), "size": s.get("Size"), "crew": s.get("Crew"),
                      "cargo_scu": s.get("Cargo"), "length": s.get("Length"), "spaceship": s.get("IsSpaceship"),
                      "loc_key": key_for("vehicle_Name", cls)}

    stats = {"commodities": len(com), "commodities_named": sum(1 for c in com.values() if c["name"]),
             "commodities_with_mining_place": sum(1 for c in com.values() if c["mined_at"]),
             "commodities_with_trade_place": sum(1 for c in com.values() if c["sold_at"]),
             "deposits": len(deposits), "places": len(places), "items": len(items),
             "items_named": sum(1 for i in items.values() if i["name"]),
             "items_with_loc_key": sum(1 for i in items.values() if i["loc_key"]),
             "ships": len(ships), "ships_with_loc_key": sum(1 for s in ships.values() if s["loc_key"])}
    ds = {"dataset": "vector_desktop_catalog", "dataset_version": DATASET_VERSION, "game_version": version,
          "generated_at": dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds"),
          "generator": GENERATOR,
          **herkunft_felder(a.herkunft),
          "sources": {rel(p): hashlib.sha256(p.read_bytes()).hexdigest() for p in files.values()},
          "stats": stats, "commodities": com, "deposits": deposits, "places": places, "items": items, "ships": ships}
    od = pathlib.Path(a.out)
    od.mkdir(parents=True, exist_ok=True)
    f = od / f"catalog_{version}.json"
    f.write_text(json.dumps(ds, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(f"{f.name}  ({f.stat().st_size/1e6:.1f} MB)")
    print(json.dumps(stats, ensure_ascii=False))


if __name__ == "__main__":
    main()
