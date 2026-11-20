"""
app.py — Serveur Web Python & API REST pour le Simulateur Révision Pièces Frein (PostgreSQL frein_*)
Conforme au standard LORMAFER (SPEC_TECHNIQUE_ET_CHARTE_GRAPHIQUE.md)
"""

import os
import sys
import time
import socket
import threading
import webbrowser
from pathlib import Path
from threading import Timer
from flask import Flask, jsonify, request, send_from_directory
from dotenv import load_dotenv

from backend import database
from backend.simulator import simulator
from backend.optimizer import optimizer
from backend.steadystate import steady_state_planner
from backend.idealmix import ideal_mix_planner

if getattr(sys, 'frozen', False):
    BASE_DIR = Path(getattr(sys, '_MEIPASS', os.path.dirname(os.path.abspath(__file__))))
    EXE_DIR = Path(sys.executable).parent
else:
    BASE_DIR = Path(__file__).resolve().parent
    EXE_DIR = BASE_DIR

# Charger .env (priorité au dossier externe puis au bundle)
load_dotenv(EXE_DIR / ".env")
load_dotenv(BASE_DIR / ".env")

app = Flask(__name__, static_folder=None)

# ── GESTION DYNAMIQUE DES PORTS (MULTI-UTILISATEURS TSE/CITRIX) ───────────────

def find_free_port(start_port: int = 8000, max_port: int = 8250) -> int:
    """Recherche le premier port local disponible à partir de start_port.

    Permet à plusieurs opérateurs sur le même serveur Windows (RDS / Citrix / TSE)
    de lancer leur propre instance sans aucun conflit de port.
    """
    for port in range(start_port, max_port):
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
            try:
                s.bind(('127.0.0.1', port))
                return port
            except OSError:
                continue
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(('127.0.0.1', 0))
        return s.getsockname()[1]


# ── CYCLE DE VIE : HEARTBEAT & FERMETURE PROPRE (AUCUN TIMEOUT D'INACTIVITÉ) ──

_LAST_HEARTBEAT = time.time()
_HEARTBEAT_STARTED = False
_GRACE_PERIOD_SECONDS = 15.0  # Délai initial pour laisser le navigateur ouvrir la page
_PENDING_SHUTDOWN_TIMER = None


def _do_exit():
    """Effectue la terminaison du processus."""
    if os.getenv("PYTEST_CURRENT_TEST"):
        return
    print("[Serveur] Arrêt propre du serveur exécuté.")
    os._exit(0)


def _shutdown_server(delay: float = 0.3):
    """Programme l'arrêt propre du processus avec un délai configurable."""
    global _PENDING_SHUTDOWN_TIMER
    if os.getenv("PYTEST_CURRENT_TEST"):
        return
    if _PENDING_SHUTDOWN_TIMER is not None:
        try:
            _PENDING_SHUTDOWN_TIMER.cancel()
        except Exception:
            pass
    _PENDING_SHUTDOWN_TIMER = Timer(delay, _do_exit)
    _PENDING_SHUTDOWN_TIMER.daemon = True
    _PENDING_SHUTDOWN_TIMER.start()


_HEARTBEAT_TIMEOUT = 35.0  # Délai de tolérance (laisse le temps aux modales confirm/alert et throttling d'onglets)


def _heartbeat_monitor():
    """Surveille le heartbeat de l'onglet actif.
    
    - Tant que l'onglet reste ouvert, il envoie un ping régulier (/api/heartbeat).
    - Aucun délai d'inactivité tant que l'onglet demeure ouvert.
    - Si le navigateur est fermé sans signal depuis > 35s, le serveur s'arrête.
    """
    global _LAST_HEARTBEAT, _HEARTBEAT_STARTED
    if os.getenv("PYTEST_CURRENT_TEST"):
        return
    time.sleep(_GRACE_PERIOD_SECONDS)
    while True:
        time.sleep(2.0)
        if _HEARTBEAT_STARTED and (time.time() - _LAST_HEARTBEAT > _HEARTBEAT_TIMEOUT):
            if os.getenv("PYTEST_CURRENT_TEST"):
                break
            print(f"[Serveur] Navigateur ou onglet fermé (aucun heartbeat depuis > {_HEARTBEAT_TIMEOUT}s). Arrêt automatique.")
            _do_exit()


# Démarrer le moniteur de heartbeat en arrière-plan
threading.Thread(target=_heartbeat_monitor, daemon=True).start()

# Initialiser les tables PostgreSQL (frein_*) au chargement
try:
    database.init_db()
except Exception as exc:
    print(f"[AVERTISSEMENT] Initialisation PostgreSQL échouée : {exc}")


# ── FICHIERS STATIQUES FRONTEND ───────────────────────────────────────────────

@app.route("/")
def serve_index():
    return send_from_directory(BASE_DIR, "index.html")


@app.route("/css/<path:filename>")
def serve_css(filename: str):
    return send_from_directory(BASE_DIR / "css", filename)


@app.route("/js/<path:filename>")
def serve_js(filename: str):
    return send_from_directory(BASE_DIR / "js", filename)


@app.route("/config.json")
def serve_config_json():
    if (EXE_DIR / "config.json").exists():
        return send_from_directory(EXE_DIR, "config.json")
    return send_from_directory(BASE_DIR, "config.json")


# ── ROUTES API REST (POSTGRESQL & MOTEURS PYTHON) ─────────────────────────────

@app.route("/api/status", methods=["GET"])
def api_status():
    status = database.check_db_status()
    return jsonify(status), (200 if status.get("connected") else 503)


@app.route("/api/state", methods=["GET"])
def api_get_state():
    try:
        state = database.get_full_state()
        return jsonify(state), 200
    except Exception as e:
        return jsonify({"error": str(e)}), 500


@app.route("/api/config", methods=["PUT", "POST"])
def api_save_config():
    try:
        payload = request.get_json(force=True) or {}
        config_data = payload.get("config", payload)
        state = database.save_config(config_data)
        return jsonify(state), 200
    except database.DatabaseUnavailable as e:
        return jsonify({"error": str(e), "unavailable": True}), 503
    except Exception as e:
        return jsonify({"error": str(e)}), 400


@app.route("/api/config/reset", methods=["POST"])
def api_reset_config():
    try:
        state = database.reset_config()
        return jsonify(state), 200
    except Exception as e:
        return jsonify({"error": str(e)}), 500


@app.route("/api/sample", methods=["PUT", "POST"])
def api_save_sample():
    try:
        payload = request.get_json(force=True) or {}
        essieux = payload.get("essieux", [])
        preloads = payload.get("preloads", {})
        state = database.save_sample(essieux, preloads)
        return jsonify(state), 200
    except database.DatabaseUnavailable as e:
        return jsonify({"error": str(e), "unavailable": True}), 503
    except Exception as e:
        return jsonify({"error": str(e)}), 400


@app.route("/api/simulate", methods=["POST"])
def api_simulate():
    try:
        payload = request.get_json(force=True) or {}
        essieux = payload.get("essieux", [])
        postes = payload.get("postes", [])
        consistances = payload.get("consistances", [])
        preloads = payload.get("preloads", {})
        result = simulator.simulate(essieux, postes, consistances, preloads)
        return jsonify(result), 200
    except Exception as e:
        return jsonify({"error": str(e)}), 400


@app.route("/api/optimize", methods=["POST"])
def api_optimize():
    try:
        payload = request.get_json(force=True) or {}
        method = payload.get("method", "neh")
        essieux = payload.get("essieux", [])
        postes = payload.get("postes", [])
        consistances = payload.get("consistances", [])
        options = payload.get("options", {})
        preloads = options.get("preloads") or payload.get("preloads") or {}
        options["preloads"] = preloads

        # Sauvegarder aussi l'échantillon et les preloads en base PostgreSQL lors du lancement d'une optimisation
        try:
            database.save_sample(essieux, preloads)
        except Exception:
            pass

        opt_res = optimizer.optimize(method, essieux, postes, consistances, options)
        sim_res = simulator.simulate(opt_res["sequence"], postes, consistances, preloads)
        sim_res["sequence"] = opt_res["sequence"]
        sim_res["iterations"] = opt_res.get("iterations", 0)

        return jsonify({
            "sequence": opt_res["sequence"],
            "makespan": opt_res["makespan"],
            "iterations": opt_res.get("iterations", 0),
            "simResult": sim_res,
        }), 200
    except Exception as e:
        return jsonify({"error": str(e)}), 400


@app.route("/api/steadystate", methods=["POST"])
def api_steadystate():
    try:
        payload = request.get_json(force=True) or {}
        targets = payload.get("targets", {})
        frequency_hours = int(payload.get("frequencyHours", 8) or 8)
        start_hour_str = str(payload.get("startHourStr", "07:00") or "07:00")
        freeze_start_hour = bool(payload.get("freezeStartHour", True))
        auto_preload = bool(payload.get("autoPreload", False))
        sim_days = int(payload.get("simDays", 5) or 5)
        postes = payload.get("postes", [])
        consistances = payload.get("consistances", [])

        daily_mix = steady_state_planner.generate_daily_mix(targets, consistances)
        opt_result = steady_state_planner.optimize_daily_sequence(daily_mix, postes, consistances)
        hours_result = steady_state_planner.calculate_ideal_hours(
            opt_result["sequence"],
            postes,
            consistances,
            start_hour_str,
            freeze_start_hour,
            auto_preload,
            targets,
        )
        multi_day_result = steady_state_planner.simulate_multi_day(
            targets,
            frequency_hours,
            postes,
            consistances,
            sim_days,
            auto_preload,
        )

        return jsonify({
            "dailyMix": daily_mix,
            "optResult": opt_result,
            "hoursResult": hours_result,
            "multiDayResult": multi_day_result,
        }), 200
    except Exception as e:
        return jsonify({"error": str(e)}), 400


@app.route("/api/idealmix", methods=["POST"])
def api_idealmix():
    try:
        payload = request.get_json(force=True) or {}
        consistances = payload.get("consistances", [])
        postes = payload.get("postes", [])
        constraints = payload.get("constraints", {})
        horizon_days = payload.get("horizonDays", "auto")
        result = ideal_mix_planner.compute_ideal_mix(consistances, postes, constraints, horizon_days=horizon_days)
        return jsonify(result), (200 if result.get("success") else 400)
    except Exception as e:
        return jsonify({"success": False, "error": str(e)}), 400


@app.route("/api/idealmix/steadystate", methods=["POST"])
def api_idealmix_steadystate():
    try:
        payload = request.get_json(force=True) or {}
        consistances = payload.get("consistances", [])
        postes = payload.get("postes", [])
        constraints = payload.get("constraints", {})
        target_ratios = payload.get("targetRatios") or payload.get("target_ratios") or None
        batch_arrival_time = payload.get("batchArrivalTime") or payload.get("batch_arrival_time") or "06:00"
        result = ideal_mix_planner.compute_steady_state_mix(
            consistances,
            postes,
            constraints=constraints,
            target_ratios=target_ratios,
            batch_arrival_time=batch_arrival_time,
        )
        return jsonify(result), (200 if result.get("success") else 400)
    except Exception as e:
        return jsonify({"success": False, "error": str(e)}), 400




# ── ROUTES CYCLE DE VIE & STATS LORMAFER ──────────────────────────────────────

@app.route("/api/heartbeat", methods=["POST", "GET"])
def api_heartbeat():
    """Reçoit le ping régulier de la page web ouverte (aucun timeout d'inactivité)."""
    global _LAST_HEARTBEAT, _HEARTBEAT_STARTED, _PENDING_SHUTDOWN_TIMER
    _LAST_HEARTBEAT = time.time()
    _HEARTBEAT_STARTED = True

    # Si un arrêt différé avait été programmé (ex: déchargement de page lors d'un F5), on l'annule !
    if _PENDING_SHUTDOWN_TIMER is not None:
        try:
            _PENDING_SHUTDOWN_TIMER.cancel()
            _PENDING_SHUTDOWN_TIMER = None
            print("[Serveur] Rechargement de page détecté : arrêt annulé, session maintenue.")
        except Exception:
            pass

    return jsonify({"status": "ok", "app": "Simulateur Révision Pièces Frein"}), 200


@app.route("/api/shutdown", methods=["POST", "GET"])
def api_shutdown():
    """Arrêt du serveur local (immédiat si force=1, ou avec délai court si sendBeacon de fermeture)."""
    force = request.args.get("force") == "1" or request.args.get("immediate") == "1"
    delay = 0.3 if force else 2.5
    _shutdown_server(delay=delay)
    return jsonify({"status": "ok", "message": "Fermeture du serveur en cours...", "delay": delay}), 200


@app.route("/api/stats", methods=["GET"])
def api_stats():
    """Retourne l'état du serveur et de la base pour compatibilité inter-modules."""
    status = database.check_db_status()
    return jsonify({
        "status": "ok",
        "app": "Simulateur Révision Pièces Frein",
        "database": status.get("database", "lormafer"),
        "connected": bool(status.get("connected")),
    }), 200


if __name__ == "__main__":
    start_port = int(os.getenv("PORT", 8000))
    port = find_free_port(start_port)
    url = f"http://127.0.0.1:{port}"
    print("=" * 68)
    print(" LORMAFER - Simulateur Révision Pièces Frein")
    print("=" * 68)
    print(f"Serveur local démarré sur le port {port} (http://127.0.0.1:{port})")
    print("Ouverture automatique du navigateur par défaut...")
    print("Fermez simplement la fenêtre de console ou le navigateur pour quitter.")
    print("=" * 68)
    if os.getenv("NO_BROWSER") != "1":
        Timer(1.0, lambda: webbrowser.open(url)).start()
    app.run(host="127.0.0.1", port=port, debug=False)
