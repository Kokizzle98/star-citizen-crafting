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
import stat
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


# ---------------------------------------------------------------------------------------------------------- Eingangsgrenze

SHA_RE = re.compile(r"^[0-9a-f]{64}$")
GIT40 = re.compile(r"^[0-9a-f]{40}$")
REL_RE = re.compile(r"^[A-Za-z0-9_][A-Za-z0-9_.\-]*(/[A-Za-z0-9_][A-Za-z0-9_.\-]*)*$")
ZEIT_RE = re.compile(r"^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}[:][0-9]{2}[:][0-9]{2}([.][0-9]+)?(Z|[+-][0-9]{2}[:][0-9]{2})$")
MAX_TEXT = 4000
REPOS = {"scunpacked": WIKI_REPO, "scmdb": SCMDB_REPO}
REPARSE = 0x400          # FILE_ATTRIBUTE_REPARSE_POINT (Windows: Verknuepfungen, Junctions, Cloud-Platzhalter)


def erwartete_pfade(ziel_build):
    """Genau die elf vereinbarten relativen Eingaben (Vertrag CATALOG_REFERENCE_V3 §3), die Pfade der SCMDB-Dateien tragen den Zielbuild."""
    return [f"scunpacked/{n}.json" for n in WIKI_DATEIEN] + ["scmdb/data/latest.json", f"scmdb/data/crafting_blueprints-{ziel_build}.json",
                                                              f"scmdb/data/merged-{ziel_build}.json"]


def sicherer_pfad(eingang, rel):
    """Vor dem Lesen: relativer Pfad in der festen Schreibweise, jede Stufe ein echtes Verzeichnis beziehungsweise die Datei selbst ein normale
    Datei, keine Verknuepfung und kein Reparse Point (Windows), aufgeloestes Ziel innerhalb des Eingangsordners. Liefert den Pfad."""
    if not isinstance(rel, str) or len(rel) > 200 or not REL_RE.match(rel) or any(x in (".", "..") for x in rel.split("/")):
        raise Stopp("Eingabepfad nicht zulässig")
    cur = eingang
    teile = rel.split("/")
    for i, teil in enumerate(teile):
        cur = cur / teil
        try:
            st = os.lstat(cur)
        except OSError:
            raise Stopp(f"Quelldatei fehlt: {rel}") from None
        if stat.S_ISLNK(st.st_mode) or getattr(st, "st_file_attributes", 0) & REPARSE:
            raise Stopp(f"Verknüpfung im Eingang nicht zulässig: {rel}")
        if (i < len(teile) - 1 and not stat.S_ISDIR(st.st_mode)) or (i == len(teile) - 1 and not stat.S_ISREG(st.st_mode)):
            raise Stopp(f"Eingabe ist keine normale Datei: {rel}")
    real = pathlib.Path(os.path.realpath(cur))
    try:
        innen = os.path.commonpath([str(real), str(eingang)]) == str(eingang) and real != eingang
    except ValueError:
        innen = False
    if not innen:
        raise Stopp(f"Ziel liegt außerhalb des Eingangs: {rel}")
    return cur


def _text(v, was, kurz=MAX_TEXT):
    if not isinstance(v, str) or len(v) > kurz or any(ord(c) < 32 and c not in "\n\r\t" for c in v):
        raise Stopp(f"Herkunft ungültig: {was}")
    return v


def _genau_felder(d, felder, was):
    if not isinstance(d, dict) or set(d) != set(felder):
        raise Stopp(f"Eingangsangabe ungültig: {was}")


def eingang_pruefen(eingang):
    """EINGANG.json streng pruefen, bevor eine Quelldatei gelesen wird: nur die elf erwarteten Eingaben (vollstaendig, eindeutig), echte Ziele
    innerhalb des Eingangs, nur erlaubte Herkunftsfelder mit geprueftem Format. Liefert die geprueften Angaben (nur diese gelangen in Ausgaben)."""
    eingang = pathlib.Path(eingang).resolve()
    meta = _lesen(sicherer_pfad(eingang, "EINGANG.json"))
    _genau_felder(meta, ("schema", "ziel_build", "abgerufen_utc", "repos", "dateien"), "Felder")
    if meta["schema"] != 1 or type(meta["schema"]) is not int:
        raise Stopp("EINGANG.json: Schema")
    if not isinstance(meta["ziel_build"], str) or not BUILD_RE.match(meta["ziel_build"]):
        raise Stopp("EINGANG.json ohne gültigen Zielbuild")
    if not isinstance(meta["abgerufen_utc"], str) or not ZEIT_RE.match(meta["abgerufen_utc"]):
        raise Stopp("Herkunft ungültig: abgerufen_utc")
    soll = erwartete_pfade(meta["ziel_build"])
    liste = meta["dateien"]
    if not isinstance(liste, list) or len(liste) != len(soll):
        raise Stopp("Eingabeliste nicht vollständig: erwartet genau die elf vereinbarten Dateien")
    pfade = []
    for d in liste:
        _genau_felder(d, ("pfad", "url", "sha256", "size"), "Eingabeeintrag")
        if not isinstance(d["url"], str) or len(d["url"]) > 400:
            raise Stopp("Eingabeeintrag: Adresse")
        if not isinstance(d["sha256"], str) or not SHA_RE.match(d["sha256"]) or type(d["size"]) is not int or d["size"] < 1:
            raise Stopp("Eingabeeintrag: Prüfsumme oder Größe")
        pfade.append(d["pfad"])
    if len(set(pfade)) != len(pfade) or sorted(p for p in pfade if isinstance(p, str)) != sorted(soll):
        raise Stopp("Eingabeliste weicht von den elf vereinbarten Dateien ab (unbekannte, doppelte oder fehlende Pfade)")
    for rel in pfade:
        sicherer_pfad(eingang, rel)
    sicherer_pfad(eingang, "scunpacked/MANIFEST.json")
    repos = meta["repos"]
    _genau_felder(repos, REPOS, "repos")
    w, s = repos["scunpacked"], repos["scmdb"]
    _genau_felder(w, ("repo", "sha", "commit_message", "commit_datum", "beleg"), "repos.scunpacked")
    _genau_felder(s, ("repo", "sha", "commit_message", "commit_datum", "beleg", "latest_live_version", "latest_generated_at"), "repos.scmdb")
    for k, r in (("scunpacked", w), ("scmdb", s)):
        if r["repo"] != REPOS[k] or not isinstance(r["sha"], str) or not GIT40.match(r["sha"]):
            raise Stopp(f"Herkunft ungültig: {k} Repository oder Revision")
        if not isinstance(r["beleg"], str) or not re.fullmatch(r"https[:]/{2}api[.]github[.]com/repos/" + re.escape(REPOS[k]) + "/commits/" + r["sha"], r["beleg"]):
            raise Stopp(f"Herkunft ungültig: {k} Beleg")
        _text(r["commit_message"], f"{k} Commit-Text")
        if not isinstance(r["commit_datum"], str) or not ZEIT_RE.match(r["commit_datum"]):
            raise Stopp(f"Herkunft ungültig: {k} Commit-Zeit")
    if not (s["latest_live_version"] is None or (isinstance(s["latest_live_version"], str) and BUILD_RE.match(s["latest_live_version"]))):
        raise Stopp("Herkunft ungültig: latest_live_version")
    if not (s["latest_generated_at"] is None or (isinstance(s["latest_generated_at"], str) and ZEIT_RE.match(s["latest_generated_at"]))):
        raise Stopp("Herkunft ungültig: latest_generated_at")
    return meta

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
    eingang = eingang.resolve()
    meta = eingang_pruefen(eingang)                    # vor dem ersten Lesen einer Quelldatei: Liste, Pfade, Ziele, Herkunftsfelder
    ziel_build = meta["ziel_build"]
    bekannt = set()
    for d in meta["dateien"]:
        p = sicherer_pfad(eingang, d["pfad"])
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
    man = _lesen(sicherer_pfad(eingang, "scunpacked/MANIFEST.json"))
    if man.get("commit") != wiki["sha"] or man.get("commit_message") != wiki["commit_message"]:
        raise Stopp("scunpacked/MANIFEST.json passt nicht zum Herkunftsnachweis")
    latest = _lesen(eingang / "scmdb" / "data" / "latest.json")
    live = (latest.get("channels") or {}).get("live") or {}
    if live.get("version", "").lower() != ziel_build.lower():
        raise Stopp(f"Falscher Build: SCMDB LIVE meldet {live.get('version')}, Ziel ist {ziel_build}")
    for k in ("crafting_blueprints", "merged"):
        n = (live.get("files") or {}).get(k, "")
        if n != f"{k}-{ziel_build}.json" or f"scmdb/data/{n}" not in bekannt:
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
