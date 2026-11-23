"""
tests/test_engines.py — Tests unitaires des moteurs Python (Simulator, Optimizer, SteadyStatePlanner)
"""

from backend.simulator import (
    simulator,
    parse_time_to_minutes,
    add_active_minutes,
    get_active_opening_minutes,
    get_active_minutes_between,
    get_active_intervals_between,
    compute_daily_union_minutes,
    get_union_active_minutes,
)
from backend.optimizer import optimizer
from backend.steadystate import steady_state_planner


SAMPLE_POSTES = [
    {"id": "p1", "nom": "Démontage", "emplacements": 1, "openStart": "06:00", "openEnd": "13:15"},
    {"id": "p2", "nom": "Reprofilage", "emplacements": 2, "openStart": "06:00", "openEnd": "13:15"},
]

SAMPLE_CONSISTANCES = [
    {
        "id": "c1",
        "nom": "IS1",
        "couleur": "#3b82f6",
        "operations": [
            {"id": "op1", "posteId": "p1", "nom": "Démontage", "duree": 10, "delai": 0},
            {"id": "op2", "posteId": "p2", "nom": "Reprofilage", "duree": 30, "delai": 5},
        ],
    },
    {
        "id": "c2",
        "nom": "IS2",
        "couleur": "#f500c8",
        "operations": [
            {"id": "op3", "posteId": "p1", "nom": "Démontage long", "duree": 20, "delai": 0},
            {"id": "op4", "posteId": "p2", "nom": "Reprofilage long", "duree": 40, "delai": 5},
        ],
    },
]


def test_time_helpers():
    assert parse_time_to_minutes("06:00") == 360
    assert parse_time_to_minutes("23:59") == 1440
    # Début à 0, fenêtre 06:00 (360) - 13:15 (795), durée 15 min -> fin à 375
    assert add_active_minutes(0, 15, 360, 795) == 375

    # Test get_active_opening_minutes
    # Poste 24/7 sur 1440 min -> 1440 min d'ouverture
    assert get_active_opening_minutes(1440, "00:00", "23:59") == 1440
    # Poste 06:00-13:15 (435 min/jour) :
    # à t=360 (début d'ouverture jour 1) -> 0 min
    assert get_active_opening_minutes(360, "06:00", "13:15") == 0
    # à t=400 (40 min après ouverture) -> 40 min
    assert get_active_opening_minutes(400, "06:00", "13:15") == 40
    # à t=795 (fin d'ouverture jour 1) -> 435 min
    assert get_active_opening_minutes(795, "06:00", "13:15") == 435
    # à t=1440 (fin jour 1, poste fermé l'après-midi) -> 435 min (pas 1440 !)
    assert get_active_opening_minutes(1440, "06:00", "13:15") == 435
    # sur 5 jours complets (7200 min) -> 5 * 435 = 2175 min
    assert get_active_opening_minutes(5 * 1440, "06:00", "13:15") == 2175


def test_simulator_stats_use_opening_hours_capacity():
    """Vérifie que le taux de charge est calculé sur la plage d'ouverture et non 24H/24."""
    postes = [
        {"id": "p_remontage", "nom": "Remontage", "emplacements": 1, "openStart": "06:00", "openEnd": "13:15"},
    ]
    consistances = [
        {
            "id": "c1",
            "nom": "IS1",
            "operations": [
                {"id": "op1", "posteId": "p_remontage", "nom": "Remontage", "duree": 435, "delai": 0},
            ],
        }
    ]
    essieux = [{"id": "e1", "nom": "E1", "consistanceId": "c1"}]
    res = simulator.simulate(essieux, postes, consistances)
    # E1 commence à 360 (06:00) et termine à 795 (13:15) -> makespan = 795 min
    assert res["makespan"] == 795
    # Sur [0, 795], l'ouverture réelle est 795 - 360 = 435 min
    # Travail = 435 min -> capacité = 435 min -> taux = 100% (et non 435/795 = 55% !)
    stats_p = res["stats"]["occupationByPoste"]["p_remontage"]
    assert stats_p["dureeUsinage"] == 435
    assert stats_p["capaciteMinutes"] == 435
    assert stats_p["taux"] == 100


def test_simulator_with_preloads():
    essieux = [
        {"id": "e1", "nom": "IS1-01", "consistanceId": "c1"},
        {"id": "e2", "nom": "IS2-01", "consistanceId": "c2"},
    ]
    preloads = {"p1": {"c1": 1}}
    res = simulator.simulate(essieux, SAMPLE_POSTES, SAMPLE_CONSISTANCES, preloads)
    assert res["makespan"] > 0
    # 1 preload c1 sur p1 poursuit sur p2 (2 tâches) + 2 essieux * 2 opérations = 6 tâches
    assert len(res["tasks"]) == 6
    preload_tasks = [t for t in res["tasks"] if t.get("isPreload")]
    assert len(preload_tasks) == 2
    assert [t["posteId"] for t in preload_tasks] == ["p1", "p2"]
    assert preload_tasks[0]["essieuxId"] == preload_tasks[1]["essieuxId"]
    assert preload_tasks[1]["start"] >= preload_tasks[0]["end"] + 5  # delai=5 sur op2
    assert res["stats"]["nbEssieux"] == 3


def test_simulator_preloads_empty_essieux():
    preloads = {"p1": {"c1": 1}}
    res = simulator.simulate([], SAMPLE_POSTES, SAMPLE_CONSISTANCES, preloads)
    assert len(res["tasks"]) == 2
    assert [t["posteId"] for t in res["tasks"]] == ["p1", "p2"]
    assert res["makespan"] == 405  # 06:00 (360) + 10 + 5 + 30
    assert res["stats"]["nbEssieux"] == 1


def test_simulator_preloads_downstream_blocking_and_priority():
    postes = [
        {"id": "p1", "nom": "P1", "emplacements": 1, "capaciteTampon": 0, "openStart": "00:00", "openEnd": "23:59"},
        {"id": "p2", "nom": "P2", "emplacements": 1, "capaciteTampon": 0, "openStart": "00:00", "openEnd": "23:59"},
        {"id": "p3", "nom": "P3", "emplacements": 1, "capaciteTampon": 0, "openStart": "00:00", "openEnd": "23:59"},
    ]
    consistances = [
        {
            "id": "c1",
            "nom": "C1",
            "operations": [
                {"id": "o1", "posteId": "p1", "nom": "O1", "duree": 10, "delai": 0},
                {"id": "o2", "posteId": "p2", "nom": "O2", "duree": 30, "delai": 0},
                {"id": "o3", "posteId": "p3", "nom": "O3", "duree": 20, "delai": 0},
            ],
        }
    ]
    # 1 preload déjà en p2, 1 preload en p1, 1 essieu normal en p1
    preloads = {"p2": {"c1": 1}, "p1": {"c1": 1}}
    essieux = [{"id": "e1", "nom": "E1", "consistanceId": "c1"}]
    res = simulator.simulate(essieux, postes, consistances, preloads)

    p2_pre_tasks = [t for t in res["tasks"] if t["essieuxId"].startswith("preload_p2_")]
    p1_pre_tasks = [t for t in res["tasks"] if t["essieuxId"].startswith("preload_p1_")]
    e1_tasks = [t for t in res["tasks"] if t["essieuxId"] == "e1"]

    assert [t["posteId"] for t in p2_pre_tasks] == ["p2", "p3"]
    assert p2_pre_tasks[0]["start"] == 0 and p2_pre_tasks[0]["end"] == 30
    assert p2_pre_tasks[1]["start"] == 30 and p2_pre_tasks[1]["end"] == 50

    # Le preload sur p1 termine p1 à 10, bloqué jusqu'à libération de p2 à 30 (blocage=20)
    assert p1_pre_tasks[0]["end"] == 10
    assert p1_pre_tasks[0]["departure"] == 30
    assert p1_pre_tasks[0]["blocage"] == 20
    assert p1_pre_tasks[1]["start"] == 30 and p1_pre_tasks[1]["end"] == 60
    assert p1_pre_tasks[2]["start"] == 60 and p1_pre_tasks[2]["end"] == 80

    # E1 entre sur p1 à 30 après déblocage du preload de p1
    assert e1_tasks[0]["start"] == 30 and e1_tasks[0]["end"] == 40
    assert e1_tasks[0]["blocage"] == 20
    assert res["stats"]["nbEssieux"] == 3
    assert res["stats"]["totalBlocage"] == 40
    assert res["stats"]["avgBlocage"] == round(40 / 3)


def test_simulator_multiple_preloads_finite_and_zero_buffer():
    postes_zero = [
        {"id": "p1", "nom": "P1", "emplacements": 1, "capaciteTampon": 0, "openStart": "00:00", "openEnd": "23:59"},
        {"id": "p2", "nom": "P2", "emplacements": 1, "capaciteTampon": 0, "openStart": "00:00", "openEnd": "23:59"},
    ]
    postes_buf = [
        {"id": "p1", "nom": "P1", "emplacements": 1, "capaciteTampon": 2, "openStart": "00:00", "openEnd": "23:59"},
        {"id": "p2", "nom": "P2", "emplacements": 1, "capaciteTampon": 2, "openStart": "00:00", "openEnd": "23:59"},
    ]
    consistances = [
        {
            "id": "c1",
            "nom": "C1",
            "operations": [
                {"id": "o1", "posteId": "p1", "nom": "O1", "duree": 10, "delai": 0},
                {"id": "o2", "posteId": "p2", "nom": "O2", "duree": 15, "delai": 0},
            ],
        }
    ]
    preloads = {"p1": {"c1": 3}}
    res_zero = simulator.simulate([], postes_zero, consistances, preloads)
    assert len(res_zero["tasks"]) == 6
    p1_zero = sorted([t for t in res_zero["tasks"] if t["posteId"] == "p1"], key=lambda t: t["start"])
    assert [t["attenteTampon"] for t in p1_zero] == [0, 0, 0]

    res_buf = simulator.simulate([], postes_buf, consistances, preloads)
    p1_buf = sorted([t for t in res_buf["tasks"] if t["posteId"] == "p1"], key=lambda t: t["start"])
    assert [t["attenteTampon"] for t in p1_buf] == [0, 10, 20]
    assert res_buf["stats"]["avgWait"] > 0


def test_simulator_preloads_night_closing_hours():
    postes = [
        {"id": "p1", "nom": "Démontage", "emplacements": 1, "capaciteTampon": 0, "openStart": "06:00", "openEnd": "21:15"},
        {"id": "p2", "nom": "Remontage", "emplacements": 1, "capaciteTampon": 0, "openStart": "06:00", "openEnd": "13:00"},
    ]
    consistances = [
        {
            "id": "c_long",
            "nom": "Long",
            "operations": [
                {"id": "o1", "posteId": "p1", "nom": "O1", "duree": 15, "delai": 0},
                {"id": "o2", "posteId": "p2", "nom": "O2", "duree": 480, "delai": 0},
            ],
        },
        {
            "id": "c_short",
            "nom": "Short",
            "operations": [
                {"id": "o3", "posteId": "p1", "nom": "O1", "duree": 60, "delai": 0},
                {"id": "o4", "posteId": "p2", "nom": "O2", "duree": 30, "delai": 0},
            ],
        },
    ]
    # Preload long déjà en p2 à 06:00 (prend 420 min J1 + 60 min J2 -> fin 1860)
    # Essieu normal arrive sur p1 à 840 (14:00), finit à 900, bloqué sur p1 jusqu'à 1860 -> 435 min actifs
    res = simulator.simulate(
        [{"id": "e1", "nom": "E1", "consistanceId": "c_short", "arrivalTime": 840}],
        postes,
        consistances,
        {"p2": {"c_long": 1}},
    )
    e1_p1 = next(t for t in res["tasks"] if t["essieuxId"] == "e1" and t["posteId"] == "p1")
    assert e1_p1["departure"] == 1860
    assert e1_p1["blocage"] == 435
    assert e1_p1["blocageSegments"] == [[900, 1275], [1800, 1860]]


def test_optimizer_methods():
    essieux = [
        {"id": "e1", "nom": "IS1-01", "consistanceId": "c1"},
        {"id": "e2", "nom": "IS2-01", "consistanceId": "c2"},
        {"id": "e3", "nom": "IS1-02", "consistanceId": "c1"},
    ]
    res_neh = optimizer.optimize("neh", essieux, SAMPLE_POSTES, SAMPLE_CONSISTANCES)
    res_exh = optimizer.optimize("exhaustive", essieux, SAMPLE_POSTES, SAMPLE_CONSISTANCES)
    res_gen = optimizer.optimize("genetic", essieux, SAMPLE_POSTES, SAMPLE_CONSISTANCES, {"popSize": 10, "generations": 20})

    assert len(res_neh["sequence"]) == 3
    assert res_exh["makespan"] <= res_neh["makespan"]
    assert res_gen["makespan"] > 0


def test_steady_state_planner():
    targets = {"c1": 2, "c2": 1}
    daily_mix = steady_state_planner.generate_daily_mix(targets, SAMPLE_CONSISTANCES)
    assert len(daily_mix) == 3

    opt_res = steady_state_planner.optimize_daily_sequence(daily_mix, SAMPLE_POSTES, SAMPLE_CONSISTANCES)
    assert len(opt_res["sequence"]) == 3

    hours_res = steady_state_planner.calculate_ideal_hours(
        opt_res["sequence"], SAMPLE_POSTES, SAMPLE_CONSISTANCES, "07:00", True, True, targets
    )
    assert "p1" in hours_res["postesHours"]
    assert hours_res["postesHours"]["p1"]["active"] is True

    multi_res = steady_state_planner.simulate_multi_day(targets, 8, SAMPLE_POSTES, SAMPLE_CONSISTANCES, 5, False)
    assert multi_res["totalAxlesSimulated"] == 15
    assert "p1" in multi_res["saturationByPoste"]


def test_simulator_blocking_with_zero_buffer():
    # 2 postes : p1 (durée 10), p2 (durée 50). p2 a capaciteTampon = 0.
    postes = [
        {"id": "p1", "nom": "Poste 1", "emplacements": 1, "capaciteTampon": 0, "openStart": "00:00", "openEnd": "23:59"},
        {"id": "p2", "nom": "Poste 2", "emplacements": 1, "capaciteTampon": 0, "openStart": "00:00", "openEnd": "23:59"},
    ]
    consistances = [
        {
            "id": "c1",
            "nom": "C1",
            "operations": [
                {"id": "o1", "posteId": "p1", "nom": "Op1", "duree": 10, "delai": 0},
                {"id": "o2", "posteId": "p2", "nom": "Op2", "duree": 50, "delai": 0},
            ],
        }
    ]
    essieux = [
        {"id": "e1", "nom": "E1", "consistanceId": "c1"},
        {"id": "e2", "nom": "E2", "consistanceId": "c1"},
    ]
    res = simulator.simulate(essieux, postes, consistances)
    # E1 fait p1 de 0 à 10, puis p2 de 10 à 60.
    # E2 arrive sur p1 et s'usine de 10 à 20.
    # A t=20, E2 a fini p1 mais p2 est occupé jusqu'à t=60 et p2 n'a AUCUN tampon (capaciteTampon = 0).
    # Donc E2 reste bloqué sur p1 de t=20 à t=60 (blocage = 40 min) !
    task_e2_p1 = next(t for t in res["tasks"] if t["essieuxId"] == "e2" and t["posteId"] == "p1")
    assert task_e2_p1["end"] == 20
    assert task_e2_p1["departure"] == 60
    assert task_e2_p1["blocage"] == 40
    assert res["makespan"] == 110  # E2 fait p2 de 60 à 110
    assert res["stats"]["totalBlocage"] == 40
    assert res["stats"]["avgBlocage"] == 20
    assert "dureeBlocage" in res["stats"]["occupationByPoste"]["p1"]
    assert res["stats"]["occupationByPoste"]["p1"]["dureeBlocage"] == 40


def test_simulator_with_finite_buffer():
    # 2 postes : p1 (durée 10), p2 (durée 50). p2 a capaciteTampon = 1.
    postes = [
        {"id": "p1", "nom": "Poste 1", "emplacements": 1, "capaciteTampon": 0, "openStart": "00:00", "openEnd": "23:59"},
        {"id": "p2", "nom": "Poste 2", "emplacements": 1, "capaciteTampon": 1, "openStart": "00:00", "openEnd": "23:59"},
    ]
    consistances = [
        {
            "id": "c1",
            "nom": "C1",
            "operations": [
                {"id": "o1", "posteId": "p1", "nom": "Op1", "duree": 10, "delai": 0},
                {"id": "o2", "posteId": "p2", "nom": "Op2", "duree": 50, "delai": 0},
            ],
        }
    ]
    essieux = [
        {"id": "e1", "nom": "E1", "consistanceId": "c1"},
        {"id": "e2", "nom": "E2", "consistanceId": "c1"},
        {"id": "e3", "nom": "E3", "consistanceId": "c1"},
    ]
    res = simulator.simulate(essieux, postes, consistances)
    # E1: p1 [0, 10], p2 [10, 60] (departure 10, blocage 0)
    # E2: p1 [10, 20]. A t=20, p2 est occupé par E1 jusqu'à 60, mais tampon p2 (capacité 1) est libre !
    #     Donc E2 part de p1 à 20 (departure 20, blocage 0).
    #     E2 attend dans le tampon de p2 de 20 à 60 (attenteTampon = 40).
    #     E2 s'usine sur p2 de 60 à 110.
    # E3: p1 [20, 30]. A t=30, p2 est occupé par E1, et le tampon de p2 est occupé par E2 (qui n'en sort qu'à 60).
    #     Le tampon de p2 est donc saturé de 20 à 60 !
    #     E3 reste bloqué sur p1 de 30 à 60 (blocage = 30 min).
    #     A t=60, E2 commence sur p2 et libère le tampon. E3 quitte p1 à 60 (departure 60).
    #     E3 attend dans le tampon de p2 de 60 à 110 (attenteTampon = 50).
    #     E3 s'usine sur p2 de 110 à 160.
    task_e2_p1 = next(t for t in res["tasks"] if t["essieuxId"] == "e2" and t["posteId"] == "p1")
    assert task_e2_p1["departure"] == 20
    assert task_e2_p1["blocage"] == 0

    task_e2_p2 = next(t for t in res["tasks"] if t["essieuxId"] == "e2" and t["posteId"] == "p2")
    assert task_e2_p2["attenteTampon"] == 40
    assert task_e2_p2["start"] == 60

    task_e3_p1 = next(t for t in res["tasks"] if t["essieuxId"] == "e3" and t["posteId"] == "p1")
    assert task_e3_p1["end"] == 30
    assert task_e3_p1["departure"] == 60
    assert task_e3_p1["blocage"] == 30

    task_e3_p2 = next(t for t in res["tasks"] if t["essieuxId"] == "e3" and t["posteId"] == "p2")
    assert task_e3_p2["attenteTampon"] == 50
    assert task_e3_p2["start"] == 110

    assert res["makespan"] == 160
    assert res["stats"]["totalBlocage"] == 30


def test_retrocompatibilite_tampon_none():
    # Si capaciteTampon est None ou non défini, tampon infini -> aucun blocage sur machine amont
    postes = [
        {"id": "p1", "nom": "Poste 1", "emplacements": 1, "openStart": "00:00", "openEnd": "23:59"},
        {"id": "p2", "nom": "Poste 2", "emplacements": 1, "openStart": "00:00", "openEnd": "23:59"},
    ]
    consistances = [
        {
            "id": "c1",
            "nom": "C1",
            "operations": [
                {"id": "o1", "posteId": "p1", "nom": "Op1", "duree": 10, "delai": 0},
                {"id": "o2", "posteId": "p2", "nom": "Op2", "duree": 50, "delai": 0},
            ],
        }
    ]
    essieux = [
        {"id": "e1", "nom": "E1", "consistanceId": "c1"},
        {"id": "e2", "nom": "E2", "consistanceId": "c1"},
    ]
    res = simulator.simulate(essieux, postes, consistances)
    task_e2_p1 = next(t for t in res["tasks"] if t["essieuxId"] == "e2" and t["posteId"] == "p1")
    assert task_e2_p1["end"] == 20
    assert task_e2_p1["departure"] == 20
    assert task_e2_p1["blocage"] == 0
    assert res["stats"]["totalBlocage"] == 0


def test_optimizer_avoids_blocking():
    # --- Cas 1 : 2 essieux (spécification du plan d'implémentation) ---
    postes_2 = [
        {"id": "p1", "nom": "P1", "emplacements": 1, "capaciteTampon": 0, "openStart": "00:00", "openEnd": "23:59"},
        {"id": "p2", "nom": "P2", "emplacements": 1, "capaciteTampon": 0, "openStart": "00:00", "openEnd": "23:59"},
    ]
    consistances_2 = [
        {
            "id": "c_slow_fast",
            "nom": "SlowFast",
            "operations": [
                {"id": "o1", "posteId": "p1", "nom": "O1", "duree": 50, "delai": 0},
                {"id": "o2", "posteId": "p2", "nom": "O2", "duree": 10, "delai": 0},
            ],
        },
        {
            "id": "c_fast_slow",
            "nom": "FastSlow",
            "operations": [
                {"id": "o3", "posteId": "p1", "nom": "O3", "duree": 10, "delai": 0},
                {"id": "o4", "posteId": "p2", "nom": "O4", "duree": 50, "delai": 0},
            ],
        },
    ]
    essieux_2 = [
        {"id": "e1", "nom": "FastSlow", "consistanceId": "c_fast_slow"},
        {"id": "e2", "nom": "SlowFast", "consistanceId": "c_slow_fast"},
    ]
    res_opt_2 = optimizer.optimize("exhaustive", essieux_2, postes_2, consistances_2)
    assert res_opt_2["makespan"] <= 110
    assert res_opt_2["makespan"] == 70

    # --- Cas 2 : 3 essieux avec blocage effectif et test des 3 moteurs (Exhaustive, NEH, Genetic) ---
    # 3 essieux sur 2 postes à capacité tampon nulle (capaciteTampon = 0)
    postes = [
        {"id": "p1", "nom": "P1", "emplacements": 1, "capaciteTampon": 0, "openStart": "00:00", "openEnd": "23:59"},
        {"id": "p2", "nom": "P2", "emplacements": 1, "capaciteTampon": 0, "openStart": "00:00", "openEnd": "23:59"},
    ]
    consistances = [
        {
            "id": "c_fast_slow",
            "nom": "FastSlow",
            "operations": [
                {"id": "o1", "posteId": "p1", "nom": "O1", "duree": 10, "delai": 0},
                {"id": "o2", "posteId": "p2", "nom": "O2", "duree": 60, "delai": 0},
            ],
        },
        {
            "id": "c_fast_fast",
            "nom": "FastFast",
            "operations": [
                {"id": "o3", "posteId": "p1", "nom": "O3", "duree": 10, "delai": 0},
                {"id": "o4", "posteId": "p2", "nom": "O4", "duree": 10, "delai": 0},
            ],
        },
        {
            "id": "c_slow_fast",
            "nom": "SlowFast",
            "operations": [
                {"id": "o5", "posteId": "p1", "nom": "O5", "duree": 60, "delai": 0},
                {"id": "o6", "posteId": "p2", "nom": "O6", "duree": 10, "delai": 0},
            ],
        },
    ]
    e_fs = {"id": "e_fs", "nom": "FastSlow", "consistanceId": "c_fast_slow"}
    e_ff = {"id": "e_ff", "nom": "FastFast", "consistanceId": "c_fast_fast"}
    e_sf = {"id": "e_sf", "nom": "SlowFast", "consistanceId": "c_slow_fast"}
    essieux = [e_fs, e_ff, e_sf]

    # Séquence sous-optimale [FastSlow, FastFast, SlowFast] :
    # e_fs : p1 [0, 10], p2 [10, 70]
    # e_ff : p1 [10, 20]. A t=20, p2 est occupé par e_fs jusqu'à 70 et tampon = 0 -> e_ff bloqué sur p1 de 20 à 70 !
    # e_sf : ne peut commencer p1 qu'à 70 -> makespan = 140, blocage = 50 min.
    sim_bad = simulator.simulate([e_fs, e_ff, e_sf], postes, consistances)
    assert sim_bad["makespan"] == 140
    assert sim_bad["stats"]["totalBlocage"] == 50

    # Séquence optimale [FastFast, FastSlow, SlowFast] :
    # e_ff : p1 [0, 10], p2 [10, 20]
    # e_fs : p1 [10, 20], p2 [20, 80]
    # e_sf : p1 [20, 80], p2 [80, 90]
    # Aucun blocage, makespan = 90 (gain de 50 min par rapport à la mauvaise séquence !)
    sim_good = simulator.simulate([e_ff, e_fs, e_sf], postes, consistances)
    assert sim_good["makespan"] == 90
    assert sim_good["stats"]["totalBlocage"] == 0

    # 1. Optimiseur Exhaustif : doit trouver une séquence optimale à makespan 90 sans blocage
    res_exh = optimizer.optimize("exhaustive", essieux, postes, consistances)
    assert res_exh["makespan"] == 90
    sim_opt_exh = simulator.simulate(res_exh["sequence"], postes, consistances)
    assert sim_opt_exh["makespan"] == 90
    assert sim_opt_exh["stats"]["totalBlocage"] == 0

    # 2. Optimiseur NEH : insère les essieux en évaluant l'impact des blocages et trouve le makespan optimal
    res_neh = optimizer.optimize("neh", essieux, postes, consistances)
    assert res_neh["makespan"] == 90
    sim_opt_neh = simulator.simulate(res_neh["sequence"], postes, consistances)
    assert sim_opt_neh["stats"]["totalBlocage"] == 0

    # 3. Optimiseur Génétique : doit également converger vers le makespan optimal (90)
    res_gen = optimizer.optimize("genetic", essieux, postes, consistances, {"popSize": 20, "generations": 50})
    assert res_gen["makespan"] == 90


def test_blocking_excludes_closed_night_hours():
    """
    Vérifie qu'un blocage s'étendant de J1 15:00 (900) à J2 07:00 (1860) sur un poste
    ouvert de 06:00 (360) à 21:15 (1275) ne compte que :
    (21:15 - 15:00) + (07:00 - 06:00) = 375 + 60 = 435 min de blocage actif
    (et non 960 min incluant la nuit !).
    """
    # 1. Test direct des fonctions utilitaires
    t_j1_15h00 = 15 * 60           # 900
    t_j2_07h00 = 1440 + 7 * 60     # 1860
    open_06h00 = 6 * 60            # 360
    close_21h15 = 21 * 60 + 15     # 1275

    active_block = get_active_minutes_between(t_j1_15h00, t_j2_07h00, open_06h00, close_21h15)
    assert active_block == 435  # 375 + 60 = 435 min (et non 960)

    segments = get_active_intervals_between(t_j1_15h00, t_j2_07h00, open_06h00, close_21h15)
    assert segments == [[900, 1275], [1800, 1860]]

    # 2. Test en simulation complète
    postes = [
        {"id": "p1", "nom": "Démontage", "emplacements": 1, "capaciteTampon": 0, "openStart": "06:00", "openEnd": "21:15"},
        {"id": "p2", "nom": "Remontage", "emplacements": 1, "capaciteTampon": 0, "openStart": "06:00", "openEnd": "13:15"},
    ]
    consistances = [
        {
            "id": "c_long_p2",
            "nom": "LongP2",
            "operations": [
                {"id": "o1", "posteId": "p1", "nom": "Op1", "duree": 15, "delai": 0},
                {"id": "o2", "posteId": "p2", "nom": "Op2", "duree": 480, "delai": 0},
            ],
        },
        {
            "id": "c_blocked",
            "nom": "BlockedAxle",
            "operations": [
                {"id": "o3", "posteId": "p1", "nom": "Op1", "duree": 60, "delai": 0},
                {"id": "o4", "posteId": "p2", "nom": "Op2", "duree": 30, "delai": 0},
            ],
        },
    ]
    # e1 commence à 06:00 (360), finit p1 à 06:15 (375), puis occupe p2 de 06:15 à 13:15 (420 min)
    # et le lendemain J2 de 06:00 à 07:00 (60 min) -> libère p2 à J2 07:00 (1860).
    # e2 arrive à J1 14:00 (840), finit p1 à J1 15:00 (900), et est bloqué par p2 jusqu'à J2 07:00 (1860).
    essieux = [
        {"id": "e1", "nom": "E1", "consistanceId": "c_long_p2", "arrivalTime": 360},
        {"id": "e2", "nom": "E2", "consistanceId": "c_blocked", "arrivalTime": 840},
    ]
    res = simulator.simulate(essieux, postes, consistances)
    task_e2_p1 = next(t for t in res["tasks"] if t["essieuxId"] == "e2" and t["posteId"] == "p1")
    assert task_e2_p1["start"] == 840
    assert task_e2_p1["end"] == 900
    assert task_e2_p1["departure"] == 1860
    assert task_e2_p1["blocage"] == 435
    assert task_e2_p1["blocageSegments"] == [[900, 1275], [1800, 1860]]
    assert res["stats"]["totalBlocage"] == 435
    assert res["stats"]["occupationByPoste"]["p1"]["dureeBlocage"] == 435


def test_external_arrival_waiting_outside_no_double_delai():
    """
    Vérifie qu'un essieu en arrivée externe (prev_poste_id is None) bloqué dehors
    (waiting_outside) ne subit PAS une 2e fois son delai d'arrivée lors de son admission.
    Poste p1 : emplacements=1, capaciteTampon=0.
    2 essieux avec op_0 : duree=10, delai=5.
    e1 arrive à t=5, démarre à 5, finit à 15.
    e2 arrive à t=5, attend dehors jusqu'à 15, et doit démarrer DIRECTEMENT à 15 (et non 20 !).
    """
    postes = [
        {"id": "p1", "nom": "Poste 1", "emplacements": 1, "capaciteTampon": 0, "openStart": "00:00", "openEnd": "23:59"}
    ]
    consistances = [
        {
            "id": "c1",
            "nom": "C1",
            "operations": [
                {"id": "o1", "posteId": "p1", "nom": "Op1", "duree": 10, "delai": 5}
            ]
        }
    ]
    essieux = [
        {"id": "e1", "nom": "E1", "consistanceId": "c1", "arrivalTime": 0},
        {"id": "e2", "nom": "E2", "consistanceId": "c1", "arrivalTime": 0},
    ]

    res = simulator.simulate(essieux, postes, consistances)
    task_e1 = next(t for t in res["tasks"] if t["essieuxId"] == "e1" and t["posteId"] == "p1")
    task_e2 = next(t for t in res["tasks"] if t["essieuxId"] == "e2" and t["posteId"] == "p1")

    assert task_e1["start"] == 5
    assert task_e1["end"] == 15
    assert task_e2["start"] == 15
    assert task_e2["end"] == 25
    assert res["makespan"] == 25


def test_shared_resource_two_postes_no_overlap():
    postes = [
        {"id": "p1", "nom": "P1", "emplacements": 1, "openStart": "00:00", "openEnd": "23:59", "ressourcePartagee": "Op1"},
        {"id": "p2", "nom": "P2", "emplacements": 1, "openStart": "00:00", "openEnd": "23:59", "ressourcePartagee": "Op1"},
    ]
    consistances = [
        {
            "id": "c1",
            "nom": "C1",
            "operations": [
                {"id": "o1", "posteId": "p1", "nom": "O1", "duree": 10, "delai": 0},
                {"id": "o2", "posteId": "p2", "nom": "O2", "duree": 15, "delai": 0},
            ],
        }
    ]
    essieux = [
        {"id": "e1", "nom": "E1", "consistanceId": "c1", "arrivalTime": 0},
        {"id": "e2", "nom": "E2", "consistanceId": "c1", "arrivalTime": 0},
    ]

    res = simulator.simulate(essieux, postes, consistances)
    assert res["makespan"] == 50

    sorted_tasks = sorted(res["tasks"], key=lambda t: (t["start"], t["end"]))
    for i in range(len(sorted_tasks) - 1):
        assert sorted_tasks[i]["end"] <= sorted_tasks[i + 1]["start"]

    assert res["stats"]["occupationByPoste"]["p1"]["ressourcePartagee"] == "Op1"
    assert "occupationByRessource" in res["stats"]
    op1_stats = res["stats"]["occupationByRessource"]["Op1"]
    assert op1_stats["nom"] == "Op1"
    assert op1_stats["postes"] == ["P1", "P2"]
    assert op1_stats["dureeUsinage"] == 50
    assert op1_stats["capaciteMinutes"] == 50
    assert op1_stats["taux"] == 100


def test_shared_resource_single_poste_multi_slots():
    postes = [
        {"id": "p1", "nom": "P1", "emplacements": 2, "openStart": "00:00", "openEnd": "23:59", "ressourcePartagee": "Op1"},
    ]
    consistances = [
        {
            "id": "c1",
            "nom": "C1",
            "operations": [
                {"id": "o1", "posteId": "p1", "nom": "O1", "duree": 20, "delai": 0},
            ],
        }
    ]
    essieux = [
        {"id": "e1", "nom": "E1", "consistanceId": "c1", "arrivalTime": 0},
        {"id": "e2", "nom": "E2", "consistanceId": "c1", "arrivalTime": 0},
    ]

    res = simulator.simulate(essieux, postes, consistances)
    assert res["makespan"] == 40

    tasks_sorted = sorted(res["tasks"], key=lambda t: t["start"])
    assert len(tasks_sorted) == 2
    assert tasks_sorted[0]["slotIdx"] == 0
    assert tasks_sorted[0]["start"] == 0
    assert tasks_sorted[0]["end"] == 20
    assert tasks_sorted[1]["slotIdx"] == 1
    assert tasks_sorted[1]["start"] == 20
    assert tasks_sorted[1]["end"] == 40
    assert tasks_sorted[1]["workSegments"] == [[20, 40]]
    assert res["stats"]["occupationByPoste"]["p1"]["taux"] == 50
    assert res["stats"]["occupationByRessource"]["Op1"]["taux"] == 100


def test_shared_resource_different_hours_switch_and_resume():
    postes = [
        {"id": "p1", "nom": "P1", "emplacements": 1, "openStart": "06:00", "openEnd": "06:20", "ressourcePartagee": "Op1"},
        {"id": "p2", "nom": "P2", "emplacements": 1, "openStart": "06:20", "openEnd": "07:00", "ressourcePartagee": "Op1"},
    ]
    consistances = [
        {
            "id": "c1",
            "nom": "C1",
            "operations": [{"id": "o1", "posteId": "p1", "nom": "O1", "duree": 30, "delai": 0}],
        },
        {
            "id": "c2",
            "nom": "C2",
            "operations": [{"id": "o2", "posteId": "p2", "nom": "O2", "duree": 20, "delai": 0}],
        },
    ]
    essieux = [
        {"id": "e1", "nom": "E1", "consistanceId": "c1", "arrivalTime": 360},
        {"id": "e2", "nom": "E2", "consistanceId": "c2", "arrivalTime": 380},
    ]

    res = simulator.simulate(essieux, postes, consistances)
    t_e1 = next(t for t in res["tasks"] if t["essieuxId"] == "e1")
    t_e2 = next(t for t in res["tasks"] if t["essieuxId"] == "e2")

    assert t_e1["start"] == 360
    assert t_e1["end"] == 1810
    assert t_e1["departure"] == 1810
    assert t_e1["duree"] == 30
    assert t_e1["workSegments"] == [[360, 380], [1800, 1810]]
    assert t_e1["ressourcePartagee"] == "Op1"

    assert t_e2["start"] == 380
    assert t_e2["end"] == 400
    assert t_e2["workSegments"] == [[380, 400]]
    assert res["makespan"] == 1810

    assert compute_daily_union_minutes(postes) == 60
    assert get_union_active_minutes(1810, postes) == 70
    assert res["stats"]["occupationByRessource"]["Op1"]["capaciteMinutes"] == 70


def test_shared_resource_closed_poste_does_not_block_open_poste():
    postes = [
        {"id": "p1", "nom": "P1", "emplacements": 1, "openStart": "08:00", "openEnd": "12:00", "ressourcePartagee": "Op1"},
        {"id": "p2", "nom": "P2", "emplacements": 1, "openStart": "06:00", "openEnd": "12:00", "ressourcePartagee": "Op1"},
    ]
    consistances = [
        {
            "id": "c1",
            "nom": "C1",
            "operations": [{"id": "o1", "posteId": "p1", "nom": "O1", "duree": 20, "delai": 0}],
        },
        {
            "id": "c2",
            "nom": "C2",
            "operations": [{"id": "o2", "posteId": "p2", "nom": "O2", "duree": 140, "delai": 0}],
        },
    ]
    essieux = [
        {"id": "e1", "nom": "E1", "consistanceId": "c1", "arrivalTime": 360},
        {"id": "e2", "nom": "E2", "consistanceId": "c2", "arrivalTime": 360},
    ]

    res = simulator.simulate(essieux, postes, consistances)
    t_e1 = next(t for t in res["tasks"] if t["essieuxId"] == "e1")
    t_e2 = next(t for t in res["tasks"] if t["essieuxId"] == "e2")

    assert t_e2["start"] == 360
    assert t_e2["end"] == 500
    assert t_e2["workSegments"] == [[360, 500]]
    assert t_e1["start"] == 500
    assert t_e1["end"] == 520
    assert t_e1["workSegments"] == [[500, 520]]
    assert res["makespan"] == 520
    assert "Op1" in res["stats"]["occupationByRessource"]


def test_shared_resource_arbitration_unblocks_downstream():
    # Cas A (unblocks_upstream): p1 et p3 partagent Op1, p2 (dédié, tampon 0) est BLOCKED
    # en attente d'entrer sur p3. À t=20, p1 (qui alimente p4 IDLE) et p3 (sans aval IDLE)
    # sont prêts en WAITING_OPERATOR -> unblocks_upstream doit choisir p3.
    postes_a = [
        {"id": "p1", "nom": "P1", "emplacements": 2, "capaciteTampon": 0, "openStart": "00:00", "openEnd": "23:59", "ressourcePartagee": "Op1"},
        {"id": "p2", "nom": "P2", "emplacements": 1, "capaciteTampon": 0, "openStart": "00:00", "openEnd": "23:59"},
        {"id": "p3", "nom": "P3", "emplacements": 1, "capaciteTampon": 0, "openStart": "00:00", "openEnd": "23:59", "ressourcePartagee": "Op1"},
        {"id": "p4", "nom": "P4", "emplacements": 1, "capaciteTampon": 0, "openStart": "00:00", "openEnd": "23:59"},
    ]
    cons_a = [
        {"id": "c_busy", "nom": "Busy", "operations": [{"id": "o1", "posteId": "p1", "nom": "O1", "duree": 20, "delai": 0}]},
        {"id": "c_p1_p4", "nom": "P1P4", "operations": [
            {"id": "o2", "posteId": "p1", "nom": "O2", "duree": 10, "delai": 0},
            {"id": "o3", "posteId": "p4", "nom": "O3", "duree": 10, "delai": 0},
        ]},
        {"id": "c_p3", "nom": "P3Only", "operations": [{"id": "o4", "posteId": "p3", "nom": "O4", "duree": 10, "delai": 0}]},
        {"id": "c_p2_p3", "nom": "P2P3", "operations": [
            {"id": "o5", "posteId": "p2", "nom": "O5", "duree": 5, "delai": 0},
            {"id": "o6", "posteId": "p3", "nom": "O6", "duree": 10, "delai": 0},
        ]},
    ]
    essieux_a = [
        {"id": "e_busy", "nom": "EB", "consistanceId": "c_busy", "arrivalTime": 0},
        {"id": "e_p1", "nom": "EP1", "consistanceId": "c_p1_p4", "arrivalTime": 2},
        {"id": "e_p3", "nom": "EP3", "consistanceId": "c_p3", "arrivalTime": 5},
        {"id": "e_p2", "nom": "EP2", "consistanceId": "c_p2_p3", "arrivalTime": 5},
    ]
    res_a = simulator.simulate(essieux_a, postes_a, cons_a)
    t_ep3 = next(t for t in res_a["tasks"] if t["essieuxId"] == "e_p3" and t["posteId"] == "p3")
    t_ep1 = next(t for t in res_a["tasks"] if t["essieuxId"] == "e_p1" and t["posteId"] == "p1")
    t_ep2 = next(t for t in res_a["tasks"] if t["essieuxId"] == "e_p2" and t["posteId"] == "p2")
    assert t_ep3["start"] == 20
    assert t_ep2["departure"] == 30
    assert t_ep1["start"] == 30

    # Cas B1 (feeds_idle_downstream): p3 alimente p4 IDLE et gagne devant p1 même si p1 est plus loin dans postes et prêt avant
    postes_b1 = [
        {"id": "p3", "nom": "P3", "emplacements": 1, "capaciteTampon": 0, "openStart": "00:00", "openEnd": "23:59", "ressourcePartagee": "Op1"},
        {"id": "p4", "nom": "P4", "emplacements": 1, "capaciteTampon": 0, "openStart": "00:00", "openEnd": "23:59"},
        {"id": "p1", "nom": "P1", "emplacements": 2, "capaciteTampon": 0, "openStart": "00:00", "openEnd": "23:59", "ressourcePartagee": "Op1"},
    ]
    cons_b1 = [
        {"id": "c_busy", "nom": "Busy", "operations": [{"id": "o1", "posteId": "p1", "nom": "O1", "duree": 20, "delai": 0}]},
        {"id": "c_p1", "nom": "P1", "operations": [{"id": "o2", "posteId": "p1", "nom": "O2", "duree": 10, "delai": 0}]},
        {"id": "c_p3_p4", "nom": "P3P4", "operations": [
            {"id": "o3", "posteId": "p3", "nom": "O3", "duree": 10, "delai": 0},
            {"id": "o4", "posteId": "p4", "nom": "O4", "duree": 10, "delai": 0},
        ]},
    ]
    essieux_b1 = [
        {"id": "e_busy", "nom": "EB", "consistanceId": "c_busy", "arrivalTime": 0},
        {"id": "e_p1", "nom": "EP1", "consistanceId": "c_p1", "arrivalTime": 2},
        {"id": "e_p3", "nom": "EP3", "consistanceId": "c_p3_p4", "arrivalTime": 5},
    ]
    res_b1 = simulator.simulate(essieux_b1, postes_b1, cons_b1)
    t_b1_p3 = next(t for t in res_b1["tasks"] if t["essieuxId"] == "e_p3" and t["posteId"] == "p3")
    t_b1_p1 = next(t for t in res_b1["tasks"] if t["essieuxId"] == "e_p1" and t["posteId"] == "p1")
    assert t_b1_p3["start"] == 20
    assert t_b1_p1["start"] == 30

    # Cas B2 (poste_order_desc): sans amont bloqué ni aval IDLE, le poste le plus en aval dans postes (p3) gagne devant p1
    postes_b2 = [
        {"id": "p1", "nom": "P1", "emplacements": 2, "capaciteTampon": 0, "openStart": "00:00", "openEnd": "23:59", "ressourcePartagee": "Op1"},
        {"id": "p3", "nom": "P3", "emplacements": 1, "capaciteTampon": 0, "openStart": "00:00", "openEnd": "23:59", "ressourcePartagee": "Op1"},
    ]
    cons_b2 = [
        {"id": "c_busy", "nom": "Busy", "operations": [{"id": "o1", "posteId": "p1", "nom": "O1", "duree": 20, "delai": 0}]},
        {"id": "c_p1", "nom": "P1", "operations": [{"id": "o2", "posteId": "p1", "nom": "O2", "duree": 10, "delai": 0}]},
        {"id": "c_p3", "nom": "P3", "operations": [{"id": "o3", "posteId": "p3", "nom": "O3", "duree": 10, "delai": 0}]},
    ]
    essieux_b2 = [
        {"id": "e_busy", "nom": "EB", "consistanceId": "c_busy", "arrivalTime": 0},
        {"id": "e_p1", "nom": "EP1", "consistanceId": "c_p1", "arrivalTime": 2},
        {"id": "e_p3", "nom": "EP3", "consistanceId": "c_p3", "arrivalTime": 5},
    ]
    res_b2 = simulator.simulate(essieux_b2, postes_b2, cons_b2)
    t_b2_p3 = next(t for t in res_b2["tasks"] if t["essieuxId"] == "e_p3" and t["posteId"] == "p3")
    t_b2_p1 = next(t for t in res_b2["tasks"] if t["essieuxId"] == "e_p1" and t["posteId"] == "p1")
    assert t_b2_p3["start"] == 20
    assert t_b2_p1["start"] == 30





