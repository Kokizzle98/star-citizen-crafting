#!/usr/bin/env python3
"""
build_public_catalogs.py: reproduzierbarer Offline-Bau der drei Desktop-Kataloge (blueprints, catalog, location_names) aus oeffentlichen
Quellen (Generatorversion catalog-local-v1).

Eingabe ist ein Eingangsordner mit den elf Quelldateien und einer EINGANG.json (Herkunft: Repository, Revision, Commit-Text und
-Zeit, Groesse und SHA-256 je Datei). Der Bau hat keinen Netzzugriff (im Prozess gesperrt), liest nur den Eingangsordner und schreibt
in einen neuen, leeren Zielordner. Er arbeitet in einer eigenen, eindeutig benannten Zwischenablage und uebernimmt erst, wenn alle
Pruefungen bestehen (kein gemischter Stand). Fremde Ordner werden nie geloescht oder veraendert.

Aufruf:  python -I -B build_public_catalogs.py build --eingang <befuellt> --ziel <leer oder nicht vorhanden>
"""
import argparse
import contextlib
import datetime as dt
import hashlib
import json
import os
import pathlib
import re
import shutil
import socket
import subprocess
import sys
import tempfile

HERE = pathlib.Path(__file__).resolve().parent
WIKI_REPO, SCMDB_REPO = "StarCitizenWiki/scunpacked-data", "KrovaxCode/SCMDB_DATA"
WIKI_DATEIEN = ["ships", "items", "blueprints", "labels", "resources/commodities", "resources/resources",
                "resources/locations", "resources/commodity_trade_locations"]
BUILD_RE = re.compile(r"^(\d+\.\d+\.\d+)-(live|ptu|eptu|hotfix)\.(\d+)$", re.I)
COMMIT_RE = re.compile(r"(\d+\.\d+\.\d+)-(LIVE|PTU|EPTU|HOTFIX)\.(\d+)", re.I)
MIN_ANZAHL = {"ships": 50, "items": 1000, "commodities": 20, "blueprints": 100}   # Untergrenzen gegen leere/abgeschnittene Quellen
LABELS_MIN = 1000
RECHTE = ("Technische Herkunft: öffentliche GitHub-Repositories (siehe herkunft). Weitergaberechte für Katalogdaten, Texte und "
          "Übersetzungen sind NICHT geklärt (keine ausdrückliche Lizenz der Herausgeber gefunden). Nur lokal / Tester; nicht "
          "öffentlich ausliefern, bis die Projektleitung die Rechte geklärt hat.")


class Stopp(Exception):
    """Bau gestoppt; es wird nichts uebernommen."""


def sha256(b):
    return hashlib.sha256(b).hexdigest()


def jetzt():
    return dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")


def leerer_ordner(p, was):
    p = pathlib.Path(p)
    if p.exists() and (not p.is_dir() or any(p.iterdir())):
        raise Stopp(f"{was} ist nicht leer: {p}")
    return p


# ---------------------------------------------------------------------------------------------------------- Pruefung

def _lesen(p):
    try:
        return json.loads(pathlib.Path(p).read_text(encoding="utf-8-sig"))
    except (OSError, ValueError) as e:
        raise Stopp(f"Quelle fehlt oder ist kein JSON: {p} ({type(e).__name__})")


def _eindeutig(liste, schluessel, was):
    if not isinstance(liste, list) or not liste:
        raise Stopp(f"{was}: keine Liste oder leer")
    seen, dup = set(), []
    for e in liste:
        k = e.get(schluessel) if isinstance(e, dict) else None
        if not k:
            raise Stopp(f"{was}: Eintrag ohne {schluessel}")
        if k in seen:
            dup.append(k)
        seen.add(k)
    if dup:
        raise Stopp(f"{was}: doppelte IDs ({len(dup)}), z. B. {dup[:3]}")
    return len(seen)


def pruefen(eingang):
    """Prueft Herkunft, Pruefsummen, Build und IDs. Liefert (EINGANG-Dict, Kennzahlen) oder wirft Stopp."""
    eingang = pathlib.Path(eingang)
    meta = _lesen(eingang / "EINGANG.json")
    ziel_build = meta.get("ziel_build", "")
    m = BUILD_RE.match(ziel_build)
    if not m:
        raise Stopp("EINGANG.json ohne gültigen Zielbuild")
    bekannt = set()
    for d in meta.get("dateien", []):
        p = eingang / d["pfad"]
        if not p.is_file():
            raise Stopp(f"Quelldatei fehlt: {d['pfad']}")
        b = p.read_bytes()
        if len(b) != d["size"] or sha256(b) != d["sha256"]:
            raise Stopp(f"Prüfsumme weicht ab: {d['pfad']} (Datei wurde nach dem Abruf verändert oder ist unvollständig)")
        bekannt.add(d["pfad"])
    erwartet = {f"scunpacked/{n}.json" for n in WIKI_DATEIEN} | {"scmdb/data/latest.json"}
    if not erwartet <= bekannt:
        raise Stopp(f"Quellen unvollständig: {sorted(erwartet - bekannt)}")
    # Herkunft: Commit-Nachricht des Wiki-Repos nennt den Spielstand (GitHub-API-Beleg); SCMDB-Kanal LIVE nennt ihn selbst
    wiki = meta["repos"]["scunpacked"]
    cm = COMMIT_RE.search(wiki.get("commit_message", ""))
    if not cm:
        raise Stopp("scunpacked-Commit nennt keinen Spielstand; Übernahme gesperrt")
    wiki_build = f"{cm.group(1)}-{cm.group(2).lower()}.{cm.group(3)}"
    if wiki_build != ziel_build.lower():
        raise Stopp(f"Falscher Build: scunpacked-Revision meldet {wiki_build}, Ziel ist {ziel_build}")
    man = _lesen(eingang / "scunpacked" / "MANIFEST.json")
    if man.get("commit") != wiki["sha"] or man.get("commit_message") != wiki["commit_message"]:
        raise Stopp("scunpacked/MANIFEST.json passt nicht zum Herkunftsnachweis")
    latest = _lesen(eingang / "scmdb" / "data" / "latest.json")
    live = (latest.get("channels") or {}).get("live") or {}
    if live.get("version", "").lower() != ziel_build.lower():
        raise Stopp(f"Falscher Build: SCMDB LIVE meldet {live.get('version')}, Ziel ist {ziel_build}")
    for k in ("crafting_blueprints", "merged"):
        n = (live.get("files") or {}).get(k, "")
        if ziel_build.lower() not in n.lower() or f"scmdb/data/{n}" not in bekannt:
            raise Stopp(f"SCMDB-Datei {k} fehlt oder gehört nicht zu {ziel_build}")
    # IDs und Mindestumfang
    kz = {}
    ships = _lesen(eingang / "scunpacked" / "ships.json")
    kz["ships"] = _eindeutig(ships, "ClassName", "Schiffe")
    kz["items"] = _eindeutig(_lesen(eingang / "scunpacked" / "items.json"), "reference", "Items")
    kz["commodities"] = _eindeutig(_lesen(eingang / "scunpacked" / "resources" / "commodities.json"), "UUID", "Rohstoffe")
    kz["deposits"] = _eindeutig(_lesen(eingang / "scunpacked" / "resources" / "resources.json"), "UUID", "Vorkommen")
    kz["blueprints_wiki"] = _eindeutig(_lesen(eingang / "scunpacked" / "blueprints.json"), "UUID", "Blueprints (scunpacked)")
    bp = _lesen(eingang / "scmdb" / "data" / live["files"]["crafting_blueprints"])
    kz["blueprints"] = _eindeutig((bp or {}).get("blueprints"), "guid", "Blueprints (SCMDB)")
    mg = _lesen(eingang / "scmdb" / "data" / live["files"]["merged"])
    if not isinstance(mg.get("blueprintPools"), dict) or not isinstance(mg.get("contracts"), list):
        raise Stopp("SCMDB merged ohne blueprintPools/contracts")
    for k, n in MIN_ANZAHL.items():
        if kz[k] < n:
            raise Stopp(f"Quelle unvollständig: {k} = {kz[k]} (< {n})")
    lab = _lesen(eingang / "scunpacked" / "labels.json")
    if not isinstance(lab, dict) or len(lab) < LABELS_MIN:
        raise Stopp("labels.json unvollständig")
    return meta, kz


def herkunft_json(meta):
    w, s = meta["repos"]["scunpacked"], meta["repos"]["scmdb"]
    return {"rechte_hinweis": RECHTE,
            "herkunft": {"ziel_build": meta["ziel_build"], "eigener_p4k_export": False, "abgerufen_utc": meta["abgerufen_utc"],
                         "locations_quelle": f"{WIKI_REPO} labels.json (english), Revision {w['sha'][:7]}",
                         "scunpacked": {k: w[k] for k in ("repo", "sha", "commit_message", "commit_datum", "beleg")},
                         "scmdb": {k: s.get(k) for k in ("repo", "sha", "commit_message", "commit_datum", "beleg",
                                                           "latest_live_version", "latest_generated_at")},
                         "dateien": {d["pfad"]: {"sha256": d["sha256"], "size": d["size"]} for d in meta["dateien"]}}}


# ---------------------------------------------------------------------------------------------------------- Bau

def nutzdaten_hash(p):
    """SHA-256 der Nutzdaten: Datensatz ohne Zeitmetadaten (generated_at), kanonisch serialisiert."""
    d = json.loads(pathlib.Path(p).read_text(encoding="utf-8"))
    if isinstance(d, dict):
        d.pop("generated_at", None)                                   # Zeitmetadaten: Erzeugungszeit und Abrufzeit
        if isinstance(d.get("herkunft"), dict):
            d["herkunft"].pop("abgerufen_utc", None)
    return sha256(json.dumps(d, sort_keys=True, ensure_ascii=False, separators=(",", ":")).encode("utf-8"))


def python_exe():
    """Der Python-Interpreter dieses Prozesses, fuer Unterprozesse ohne Fenster (installiert: das gebuendelte runtime\\python.exe, nie ein
    globales Python). pythonw.exe hat keine Standardkanaele: dann das danebenliegende python.exe."""
    exe = pathlib.Path(sys.executable)
    if exe.name.lower() == "pythonw.exe" and exe.with_name("python.exe").is_file():
        exe = exe.with_name("python.exe")
    return str(exe)


NIEDRIG = (0x08000000 | 0x00004000) if os.name == "nt" else 0       # CREATE_NO_WINDOW | BELOW_NORMAL_PRIORITY_CLASS: der Bau stoert das Spiel nicht


def _lauf(skript, args, basis):
    env = dict(os.environ, VECTOR_QUELLEN_BASIS=str(basis))
    r = subprocess.run([python_exe(), "-I", "-B", str(HERE / skript), *map(str, args)], capture_output=True, text=True,
                       encoding="utf-8", errors="replace", env=env, creationflags=NIEDRIG)
    if r.returncode:
        raise Stopp(f"{skript} fehlgeschlagen: {(r.stderr or r.stdout)[-400:]}")
    return r.stdout


def build(eingang, ziel, offline=True):
    eingang = pathlib.Path(eingang).resolve()
    ziel = pathlib.Path(ziel).resolve()
    if ziel == eingang or eingang in ziel.parents or ziel in eingang.parents:
        raise Stopp("Zielordner darf nicht der Eingang sein und ihn nicht enthalten oder in ihm liegen")
    leerer_ordner(ziel, "Zielordner")
    with (_ohne_netz() if offline else contextlib.nullcontext()):        # Bau nur aus dem Eingang: kein Netz
        return _bauen(eingang, ziel)


@contextlib.contextmanager
def _ohne_netz():
    def _nein(*a, **k):
        raise OSError("Netzzugriff im Katalogbau gesperrt")
    alt = socket.socket.connect, socket.create_connection
    socket.socket.connect = _nein
    socket.create_connection = _nein
    try:
        yield
    finally:
        socket.socket.connect, socket.create_connection = alt


def _bauen(eingang, ziel):
    meta, kz = pruefen(eingang)
    version = meta["ziel_build"].lower()
    ziel.parent.mkdir(parents=True, exist_ok=True)
    staging = pathlib.Path(tempfile.mkdtemp(prefix=".katbau_", dir=ziel.parent))      # eigene, eindeutige Ablage auf demselben Laufwerk
    try:
        with tempfile.TemporaryDirectory(prefix="katbau_") as t:
            work = pathlib.Path(t)
            h = work / "herkunft.json"
            h.write_text(json.dumps(herkunft_json(meta), ensure_ascii=False), encoding="utf-8")
            scu, scm = eingang / "scunpacked", eingang / "scmdb" / "data"
            _lauf("build_catalog_dataset.py", ["--scunpacked", scu, "--out", staging, "--herkunft", h], eingang)
            _lauf("build_blueprint_dataset.py", ["--scmdb", scm, "--scunpacked", scu, "--channel", "live", "--out", staging,
                                                 "--herkunft", h], eingang)
            _lauf("build_location_names.py", [scu / "labels.json", staging / f"location_names_{version}.json", version, h], eingang)
        erwartet = {f"catalog_{version}.json", f"blueprints_{version}.json", f"location_names_{version}.json"}
        vorhanden = {p.name for p in staging.iterdir()}
        if vorhanden != erwartet:
            raise Stopp(f"Bau lieferte {sorted(vorhanden)}, erwartet {sorted(erwartet)}")
        cat = json.loads((staging / f"catalog_{version}.json").read_text(encoding="utf-8"))
        bpd = json.loads((staging / f"blueprints_{version}.json").read_text(encoding="utf-8"))
        loc = json.loads((staging / f"location_names_{version}.json").read_text(encoding="utf-8"))
        if cat["game_version"].lower() != version or bpd["game_version"].lower() != version or loc["build"].lower() != version:
            raise Stopp("Gemischter Stand: die drei Dateien tragen unterschiedliche Buildangaben")
        if (len(cat["ships"]), len(cat["items"]), len(cat["commodities"]), len(cat["deposits"])) != (
                kz["ships"], kz["items"], kz["commodities"], kz["deposits"]):
            raise Stopp("Katalog hat nicht alle Quelleinträge übernommen")
        if len(bpd["blueprints"]) != kz["blueprints"] or not loc["count"] or loc["count"] != len(loc["names"]):
            raise Stopp("Bauplan- oder Ortsnamen-Datensatz unvollständig")
        nachweis = {"schema": 1, "gebaut_utc": jetzt(), "ziel_build": meta["ziel_build"], "python": sys.version.split()[0],
                    "eingang_sha256": sha256((eingang / "EINGANG.json").read_bytes()),
                    "generatoren": {n: sha256((HERE / n).read_bytes()) for n in
                                    ("build_public_catalogs.py", "build_catalog_dataset.py", "build_blueprint_dataset.py", "build_location_names.py")},
                    "quellen_kennzahlen": kz,
                    "dateien": {n: {"sha256": sha256((staging / n).read_bytes()), "nutzdaten_sha256": nutzdaten_hash(staging / n),
                                    "size": (staging / n).stat().st_size} for n in sorted(erwartet)}}
        (staging / "BUILD_NACHWEIS.json").write_text(json.dumps(nachweis, ensure_ascii=False, indent=1), encoding="utf-8")
    except BaseException:
        shutil.rmtree(staging, ignore_errors=True)         # nur die eigene Zwischenablage
        raise
    if ziel.exists():
        ziel.rmdir()
    os.replace(staging, ziel)
    return ziel, nachweis


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("befehl", choices=("build",))
    ap.add_argument("--eingang", required=True)
    ap.add_argument("--ziel", required=True)
    a = ap.parse_args(argv)
    try:
        z, n = build(a.eingang, a.ziel)
        print("Ziel:", z)
        for k, v in n["dateien"].items():
            print(f"  {k}  {v['size']} Byte  Nutzdaten {v['nutzdaten_sha256'][:16]}…")
    except Stopp as e:
        print(f"STOPP: {e}", file=sys.stderr)
        return 2
    return 0


if __name__ == "__main__":
    sys.exit(main())
