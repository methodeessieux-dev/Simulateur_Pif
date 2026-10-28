"""
tests/test_database.py — Tests d'intégration PostgreSQL pour les tables essieux_*
"""

from backend import database


def test_db_status():
    status = database.check_db_status()
    assert status["connected"] is True
    assert status["database"] == "lormafer"


def test_init_and_seed_tables():
    database.init_db()
    state = database.get_full_state()

    assert "config" in state
    assert len(state["config"]["postes"]) >= 1
    assert len(state["config"]["consistances"]) >= 1

    # Vérifier que les 5 tables existent bien dans PostgreSQL avec le préfixe essieux_
    conn = database.get_connection()
    try:
        cur = conn.cursor()
        cur.execute("""
            SELECT table_name
            FROM information_schema.tables
            WHERE table_schema = 'public'
              AND table_name IN (
                'essieux_postes',
                'essieux_consistances',
                'essieux_operations',
                'essieux_echantillon',
                'essieux_preloads'
              )
            ORDER BY table_name;
        """)
        tables = [r[0] for r in cur.fetchall()]
        assert tables == [
            "essieux_consistances",
            "essieux_echantillon",
            "essieux_operations",
            "essieux_postes",
            "essieux_preloads",
        ]
    finally:
        conn.close()


def test_save_and_restore_sample():
    database.init_db()
    state = database.get_full_state()
    first_cons_id = state["config"]["consistances"][0]["id"]
    first_poste_id = state["config"]["postes"][0]["id"]

    sample_essieux = [
        {"id": "test_ess_1", "nom": "AXL-TEST-01", "consistanceId": first_cons_id},
        {"id": "test_ess_2", "nom": "AXL-TEST-02", "consistanceId": first_cons_id},
    ]
    sample_preloads = {first_poste_id: {first_cons_id: 2}}

    updated = database.save_sample(sample_essieux, sample_preloads)
    assert len(updated["essieux"]) == 2
    assert updated["essieux"][0]["nom"] == "AXL-TEST-01"
    assert updated["preloads"][first_poste_id][first_cons_id] == 2

    # Nettoyage après test
    database.save_sample([], {})
    cleaned = database.get_full_state()
    assert cleaned["essieux"] == []
    assert cleaned["preloads"] == {}


def test_poste_capacite_tampon():
    database.init_db()
    state = database.get_full_state()
    postes = state["config"]["postes"]
    assert len(postes) > 0
    original_capacite = postes[0].get("capaciteTampon")
    try:
        # Modifier le premier poste avec une capacité tampon finie
        postes[0]["capaciteTampon"] = 3
        database.save_config({"postes": postes, "consistances": state["config"]["consistances"]})

        reloaded = database.get_full_state()
        p0 = next(p for p in reloaded["config"]["postes"] if p["id"] == postes[0]["id"])
        assert p0.get("capaciteTampon") == 3
    finally:
        postes[0]["capaciteTampon"] = original_capacite
        database.save_config({"postes": postes, "consistances": state["config"]["consistances"]})

