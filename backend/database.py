"""
backend/database.py — Gestion de la persistance PostgreSQL (tables frein_*)
"""

import json
import os
import sys
import threading
import time
from pathlib import Path
import pyodbc
from dotenv import load_dotenv

def get_base_dir() -> Path:
    if getattr(sys, 'frozen', False):
        return Path(sys.executable).parent
    return Path(__file__).resolve().parent.parent

BASE_DIR = get_base_dir()

# Charger .env depuis le dossier de l'exécutable ou de l'application
load_dotenv(BASE_DIR / ".env")
if getattr(sys, 'frozen', False):
    # Charger aussi le .env embarqué si présent
    bundled_env = Path(getattr(sys, '_MEIPASS', '')) / ".env"
    if bundled_env.exists():
        load_dotenv(bundled_env)

CONFIG_JSON_PATH = BASE_DIR / "config.json"
if not CONFIG_JSON_PATH.exists() and getattr(sys, 'frozen', False):
    bundled_config = Path(getattr(sys, '_MEIPASS', '')) / "config.json"
    if bundled_config.exists():
        CONFIG_JSON_PATH = bundled_config

DEFAULT_FALLBACK_CONFIG = {
    "postes": [
        {"id": "p1", "nom": "Démontage", "emplacements": 2, "capaciteTampon": None, "openStart": "00:00", "openEnd": "23:59"},
        {"id": "p2", "nom": "Contrôle / CND", "emplacements": 1, "capaciteTampon": None, "openStart": "00:00", "openEnd": "23:59"},
        {"id": "p3", "nom": "Remontage", "emplacements": 2, "capaciteTampon": None, "openStart": "00:00", "openEnd": "23:59"},
        {"id": "p4", "nom": "Peinture / Finition", "emplacements": 1, "capaciteTampon": None, "openStart": "00:00", "openEnd": "23:59"},
    ],
    "consistances": [
        {
            "id": "c1",
            "nom": "Révision Légère",
            "couleur": "#3b82f6",
            "operations": [
                {"id": "op1", "posteId": "p1", "nom": "Dépose roulement", "duree": 30, "delai": 0},
                {"id": "op2", "posteId": "p2", "nom": "Contrôle visuel", "duree": 20, "delai": 5},
                {"id": "op3", "posteId": "p3", "nom": "Repose roulement", "duree": 25, "delai": 5},
            ],
        }
    ],
}


class DatabaseUnavailable(Exception):
    """Serveur PostgreSQL injoignable après plusieurs tentatives."""


# Une seule écriture à la fois : évite les deadlocks entre deux sauvegardes qui se chevauchent
_WRITE_LOCK = threading.Lock()

CONNECT_ATTEMPTS = 3
CONNECT_RETRY_DELAY = 0.5  # secondes


def get_connection() -> pyodbc.Connection:
    """Établit une connexion PostgreSQL, avec nouvelles tentatives sur erreur transitoire."""
    last_exc = None
    for attempt in range(CONNECT_ATTEMPTS):
        try:
            return _connect_once()
        except pyodbc.Error as exc:
            last_exc = exc
            if attempt < CONNECT_ATTEMPTS - 1:
                time.sleep(CONNECT_RETRY_DELAY)
    raise DatabaseUnavailable(str(last_exc)) from last_exc


def _connect_once() -> pyodbc.Connection:
    """Établit et retourne une connexion pyodbc vers PostgreSQL."""
    # Connexion sans DSN (le DSN utilisateur n'existe que dans la session Windows qui l'a créé)
    uid = os.getenv("DB_UID")
    if uid:
        conn_str = (
            f"DRIVER={{{os.getenv('DB_DRIVER', 'PostgreSQL Unicode(x64)')}}};"
            f"SERVER={os.getenv('DB_SERVER', 'srv-dbpsql.lf-lormafer.local')};"
            f"PORT={os.getenv('DB_PORT', '5432')};"
            f"DATABASE={os.getenv('DB_DATABASE', 'lormafer')};"
            f"UID={uid};PWD={os.getenv('DB_PWD', '')};"
            f"SSLmode={os.getenv('DB_SSLMODE', 'disable')};"
        )
    else:
        conn_str = os.getenv(
            "ODBC_CONNECTION_STRING",
            "DSN=PostgreSQL35W;DATABASE=lormafer;SERVER=srv-dbpsql.lf-lormafer.local;",
        )
    return pyodbc.connect(conn_str, autocommit=False)


def load_reference_config() -> dict:
    """Charge la configuration de référence depuis config.json (ou fallback)."""
    if CONFIG_JSON_PATH.exists():
        try:
            with open(CONFIG_JSON_PATH, "r", encoding="utf-8") as f:
                data = json.load(f)
                if "postes" in data and "consistances" in data:
                    return data
        except Exception:
            pass
    return DEFAULT_FALLBACK_CONFIG


def init_db() -> None:
    """
    Crée toutes les tables nécessaires (préfixées par frein_) si elles n'existent pas,
    et peuple la configuration initiale à partir de config.json si frein_postes est vide.
    """
    conn = get_connection()
    try:
        cur = conn.cursor()

        # 1. Table frein_postes
        cur.execute("""
            CREATE TABLE IF NOT EXISTS frein_postes (
                id VARCHAR(64) PRIMARY KEY,
                nom VARCHAR(255) NOT NULL,
                emplacements INTEGER NOT NULL DEFAULT 1,
                capacite_tampon INTEGER DEFAULT NULL,
                open_start VARCHAR(10) NOT NULL DEFAULT '00:00',
                open_end VARCHAR(10) NOT NULL DEFAULT '23:59',
                ordre INTEGER NOT NULL DEFAULT 0,
                ressource_partagee VARCHAR(100) DEFAULT NULL
            );
        """)
        try:
            cur.execute("ALTER TABLE frein_postes ADD COLUMN IF NOT EXISTS capacite_tampon INTEGER DEFAULT NULL;")
            cur.execute("ALTER TABLE frein_postes ADD COLUMN IF NOT EXISTS ressource_partagee VARCHAR(100) DEFAULT NULL;")
        except Exception:
            pass

        # 2. Table frein_consistances
        cur.execute("""
            CREATE TABLE IF NOT EXISTS frein_consistances (
                id VARCHAR(64) PRIMARY KEY,
                nom VARCHAR(255) NOT NULL,
                couleur VARCHAR(32) NOT NULL DEFAULT '#3b82f6',
                ordre INTEGER NOT NULL DEFAULT 0
            );
        """)

        # 3. Table frein_operations
        cur.execute("""
            CREATE TABLE IF NOT EXISTS frein_operations (
                id VARCHAR(64) PRIMARY KEY,
                consistance_id VARCHAR(64) NOT NULL REFERENCES frein_consistances(id) ON DELETE CASCADE,
                poste_id VARCHAR(64) NOT NULL REFERENCES frein_postes(id) ON DELETE RESTRICT,
                nom VARCHAR(255) NOT NULL,
                duree INTEGER NOT NULL,
                delai INTEGER NOT NULL DEFAULT 0,
                ordre INTEGER NOT NULL DEFAULT 0
            );
        """)

        # 4. Table frein_echantillon
        cur.execute("""
            CREATE TABLE IF NOT EXISTS frein_echantillon (
                id VARCHAR(64) PRIMARY KEY,
                nom VARCHAR(255) NOT NULL,
                consistance_id VARCHAR(64) NOT NULL REFERENCES frein_consistances(id) ON DELETE CASCADE,
                ordre INTEGER NOT NULL DEFAULT 0
            );
        """)

        # 5. Table frein_preloads
        cur.execute("""
            CREATE TABLE IF NOT EXISTS frein_preloads (
                poste_id VARCHAR(64) NOT NULL REFERENCES frein_postes(id) ON DELETE CASCADE,
                consistance_id VARCHAR(64) NOT NULL REFERENCES frein_consistances(id) ON DELETE CASCADE,
                quantite INTEGER NOT NULL DEFAULT 0,
                PRIMARY KEY (poste_id, consistance_id)
            );
        """)

        conn.commit()

        # Vérifier si la base est vide pour faire le seed initial
        cur.execute("SELECT COUNT(*) FROM frein_postes;")
        count_postes = cur.fetchone()[0]
        if count_postes == 0:
            seed_data = load_reference_config()
            _write_config_to_cursor(cur, seed_data)
            conn.commit()

    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


def _write_config_to_cursor(cur: pyodbc.Cursor, config_data: dict) -> None:
    """
    Synchronise frein_postes, frein_consistances et frein_operations
    dans la transaction courante.
    Nettoie également les entrées orphelines dans frein_echantillon et frein_preloads.
    """
    postes = config_data.get("postes", [])
    consistances = config_data.get("consistances", [])

    # Supprimer d'abord les opérations (dépendances FK)
    cur.execute("DELETE FROM frein_operations;")

    # Gérer les postes supprimés
    poste_ids = [p["id"] for p in postes]
    if poste_ids:
        placeholders = ",".join(["?"] * len(poste_ids))
        cur.execute(f"DELETE FROM frein_preloads WHERE poste_id NOT IN ({placeholders});", poste_ids)
        cur.execute(f"DELETE FROM frein_postes WHERE id NOT IN ({placeholders});", poste_ids)
    else:
        cur.execute("DELETE FROM frein_preloads;")
        cur.execute("DELETE FROM frein_postes;")

    # Upsert des postes avec leur ordre
    for idx, p in enumerate(postes):
        raw_tampon = p.get("capaciteTampon") if "capaciteTampon" in p else p.get("capacite_tampon")
        cap_tampon = None
        if raw_tampon is not None and str(raw_tampon).strip() != "":
            try:
                val = int(raw_tampon)
                if val >= 0:
                    cap_tampon = val
            except (ValueError, TypeError):
                cap_tampon = None

        raw_res = p.get("ressourcePartagee") if "ressourcePartagee" in p else p.get("ressource_partagee")
        ressource_partagee = (str(raw_res).strip() or None) if raw_res is not None else None

        cur.execute(
            """
            INSERT INTO frein_postes (id, nom, emplacements, capacite_tampon, open_start, open_end, ordre, ressource_partagee)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT (id) DO UPDATE SET
                nom = EXCLUDED.nom,
                emplacements = EXCLUDED.emplacements,
                capacite_tampon = EXCLUDED.capacite_tampon,
                open_start = EXCLUDED.open_start,
                open_end = EXCLUDED.open_end,
                ordre = EXCLUDED.ordre,
                ressource_partagee = EXCLUDED.ressource_partagee;
            """,
            (
                str(p["id"]),
                str(p["nom"]).strip(),
                int(p.get("emplacements", 1)),
                cap_tampon,
                str(p.get("openStart", "00:00")),
                str(p.get("openEnd", "23:59")),
                idx,
                ressource_partagee,
            ),
        )

    # Gérer les consistances supprimées
    cons_ids = [c["id"] for c in consistances]
    if cons_ids:
        placeholders = ",".join(["?"] * len(cons_ids))
        cur.execute(f"DELETE FROM frein_echantillon WHERE consistance_id NOT IN ({placeholders});", cons_ids)
        cur.execute(f"DELETE FROM frein_preloads WHERE consistance_id NOT IN ({placeholders});", cons_ids)
        cur.execute(f"DELETE FROM frein_consistances WHERE id NOT IN ({placeholders});", cons_ids)
    else:
        cur.execute("DELETE FROM frein_echantillon;")
        cur.execute("DELETE FROM frein_preloads;")
        cur.execute("DELETE FROM frein_consistances;")

    # Upsert des consistances et insertion de leurs opérations
    for c_idx, c in enumerate(consistances):
        cur.execute(
            """
            INSERT INTO frein_consistances (id, nom, couleur, ordre)
            VALUES (?, ?, ?, ?)
            ON CONFLICT (id) DO UPDATE SET
                nom = EXCLUDED.nom,
                couleur = EXCLUDED.couleur,
                ordre = EXCLUDED.ordre;
            """,
            (
                str(c["id"]),
                str(c["nom"]).strip(),
                str(c.get("couleur", "#3b82f6")),
                c_idx,
            ),
        )

        for op_idx, op in enumerate(c.get("operations", [])):
            cur.execute(
                """
                INSERT INTO frein_operations (id, consistance_id, poste_id, nom, duree, delai, ordre)
                VALUES (?, ?, ?, ?, ?, ?, ?);
                """,
                (
                    str(op["id"]),
                    str(c["id"]),
                    str(op["posteId"]),
                    str(op["nom"]).strip(),
                    int(op.get("duree", 1)),
                    int(op.get("delai", 0) or 0),
                    op_idx,
                ),
            )


def get_full_state() -> dict:
    """
    Récupère l'intégralité des données depuis PostgreSQL :
    - config : { postes: [...], consistances: [...] }
    - essieux : [...]
    - preloads : { posteId: { consistanceId: quantite } }
    """
    conn = get_connection()
    try:
        cur = conn.cursor()

        # 1. Postes
        cur.execute("""
            SELECT id, nom, emplacements, open_start, open_end, capacite_tampon, ressource_partagee
            FROM frein_postes
            ORDER BY ordre ASC, id ASC;
        """)
        postes = [
            {
                "id": row[0],
                "nom": row[1],
                "emplacements": int(row[2]),
                "openStart": row[3],
                "openEnd": row[4],
                "capaciteTampon": int(row[5]) if row[5] is not None else None,
                "ressourcePartagee": row[6],
            }
            for row in cur.fetchall()
        ]

        # 2. Consistances
        cur.execute("""
            SELECT id, nom, couleur
            FROM frein_consistances
            ORDER BY ordre ASC, id ASC;
        """)
        cons_rows = cur.fetchall()

        # 3. Opérations
        cur.execute("""
            SELECT id, consistance_id, poste_id, nom, duree, delai
            FROM frein_operations
            ORDER BY consistance_id ASC, ordre ASC;
        """)
        ops_by_cons = {}
        for row in cur.fetchall():
            op_obj = {
                "id": row[0],
                "posteId": row[2],
                "nom": row[3],
                "duree": int(row[4]),
                "delai": int(row[5] or 0),
            }
            ops_by_cons.setdefault(row[1], []).append(op_obj)

        consistances = [
            {
                "id": r[0],
                "nom": r[1],
                "couleur": r[2],
                "operations": ops_by_cons.get(r[0], []),
            }
            for r in cons_rows
        ]

        # 4. Échantillon d'essieux
        cur.execute("""
            SELECT id, nom, consistance_id
            FROM frein_echantillon
            ORDER BY ordre ASC;
        """)
        essieux = [
            {
                "id": row[0],
                "nom": row[1],
                "consistanceId": row[2],
            }
            for row in cur.fetchall()
        ]

        # 5. Preloads (files d'attente devant les postes)
        cur.execute("""
            SELECT poste_id, consistance_id, quantite
            FROM frein_preloads
            WHERE quantite > 0;
        """)
        preloads = {}
        for row in cur.fetchall():
            poste_id, cons_id, qty = row[0], row[1], int(row[2])
            preloads.setdefault(poste_id, {})[cons_id] = qty

        return {
            "config": {
                "postes": postes,
                "consistances": consistances,
            },
            "essieux": essieux,
            "preloads": preloads,
        }
    finally:
        conn.close()


def save_config(config_data: dict) -> dict:
    """Sauvegarde la configuration (postes, consistances, opérations) dans PostgreSQL et met à jour config.json."""
    with _WRITE_LOCK:
        conn = get_connection()
        try:
            cur = conn.cursor()
            _write_config_to_cursor(cur, config_data)
            conn.commit()
        except Exception:
            conn.rollback()
            raise
        finally:
            conn.close()

    # Sauvegarde miroir dans config.json pour garder le fichier synchronisé
    try:
        with open(CONFIG_JSON_PATH, "w", encoding="utf-8") as f:
            json.dump(config_data, f, ensure_ascii=False, indent=2)
    except Exception:
        pass

    return get_full_state()


def reset_config() -> dict:
    """Réinitialise la configuration dans PostgreSQL à partir des valeurs de référence."""
    ref_config = load_reference_config()
    return save_config(ref_config)


def save_sample(essieux: list, preloads: dict) -> dict:
    """Sauvegarde l'échantillon d'essieux et les essieux en attente (preloads) dans PostgreSQL."""
    with _WRITE_LOCK:
        _write_sample(essieux, preloads)
    return get_full_state()


def _write_sample(essieux: list, preloads: dict) -> None:
    conn = get_connection()
    try:
        cur = conn.cursor()

        # Remplacer l'échantillon
        cur.execute("DELETE FROM frein_echantillon;")
        for idx, e in enumerate(essieux or []):
            cur.execute(
                """
                INSERT INTO frein_echantillon (id, nom, consistance_id, ordre)
                VALUES (?, ?, ?, ?);
                """,
                (str(e["id"]), str(e["nom"]).strip(), str(e["consistanceId"]), idx),
            )

        # Remplacer les preloads
        cur.execute("DELETE FROM frein_preloads;")
        for poste_id, cons_map in (preloads or {}).items():
            if not isinstance(cons_map, dict):
                continue
            for cons_id, qty in cons_map.items():
                qty_int = int(qty or 0)
                if qty_int > 0:
                    cur.execute(
                        """
                        INSERT INTO frein_preloads (poste_id, consistance_id, quantite)
                        VALUES (?, ?, ?);
                        """,
                        (str(poste_id), str(cons_id), qty_int),
                    )

        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


def check_db_status() -> dict:
    """Vérifie la connexion PostgreSQL et retourne les informations du serveur."""
    try:
        conn = get_connection()
        try:
            cur = conn.cursor()
            cur.execute("SELECT current_database(), current_user;")
            row = cur.fetchone()
            return {
                "connected": True,
                "database": row[0] if row else "lormafer",
                "user": row[1] if row else "userdbaccess",
                "server": os.getenv("DB_SERVER", "srv-dbpsql.lf-lormafer.local"),
            }
        finally:
            conn.close()
    except Exception as e:
        return {
            "connected": False,
            "error": str(e),
        }
