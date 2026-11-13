"""
backend/simulator.py — Moteur de simulation discrète par événements en Python
"""

import collections
import heapq
import math


def parse_time_to_minutes(time_str: str) -> int:
    if not time_str:
        return 0
    if time_str == "24:00":
        return 1440
    parts = str(time_str).split(":")
    h = int(parts[0]) if len(parts) > 0 and parts[0].isdigit() else 0
    m = int(parts[1]) if len(parts) > 1 and parts[1].isdigit() else 0
    total = h * 60 + m
    if total == 23 * 60 + 59:
        return 1440
    return total


def add_active_minutes(t_start: int, duration: int, open_start: int, open_end: int) -> int:
    t = int(t_start)
    remaining = int(duration)

    active_length = open_end - open_start
    if active_length <= 0 or active_length >= 1440:
        return t + remaining

    while remaining > 0:
        day = t // 1440
        day_start = day * 1440
        window_start = day_start + open_start
        window_end = day_start + open_end

        if t < window_start:
            t = window_start
        elif t >= window_end:
            t = (day + 1) * 1440 + open_start
        else:
            time_available = window_end - t
            if remaining <= time_available:
                t += remaining
                remaining = 0
            else:
                remaining -= time_available
                t = (day + 1) * 1440 + open_start

    if duration == 0:
        day = t // 1440
        day_start = day * 1440
        window_start = day_start + open_start
        window_end = day_start + open_end

        if t < window_start:
            t = window_start
        elif t >= window_end:
            t = (day + 1) * 1440 + open_start

    return t


def get_active_minutes_between(t_start: int, t_end: int, open_start: int, open_end: int) -> int:
    """
    Calcule uniquement les minutes comprises dans la plage d'ouverture quotidienne
    [open_start, open_end] entre t_start et t_end.
    Les heures de fermeture (nuit, hors plage) ne sont jamais comptées.
    """
    if t_end <= t_start:
        return 0
    active_length = open_end - open_start
    if active_length <= 0 or active_length >= 1440:
        return int(t_end - t_start)

    def _active_from_zero(t: int) -> int:
        if t <= 0:
            return 0
        full_days = t // 1440
        rem = t % 1440
        partial = max(0, min(rem, open_end) - open_start)
        return full_days * active_length + partial

    return _active_from_zero(int(t_end)) - _active_from_zero(int(t_start))


def get_active_intervals_between(t_start: int, t_end: int, open_start: int, open_end: int) -> list[list[int]]:
    """
    Découpe l'intervalle [t_start, t_end] en segments actifs compris dans les plages
    d'ouverture quotidiennes [day * 1440 + open_start, day * 1440 + open_end].
    """
    if t_end <= t_start:
        return []
    active_length = open_end - open_start
    if active_length <= 0 or active_length >= 1440:
        return [[int(t_start), int(t_end)]]

    intervals = []
    start_day = max(0, int(t_start) // 1440)
    end_day = max(0, int(t_end) // 1440)
    for day in range(start_day, end_day + 1):
        w_start = day * 1440 + open_start
        w_end = day * 1440 + open_end
        seg_start = max(int(t_start), w_start)
        seg_end = min(int(t_end), w_end)
        if seg_end > seg_start:
            intervals.append([seg_start, seg_end])
    return intervals


def get_active_opening_minutes(makespan: int, open_start_str: str | None = None, open_end_str: str | None = None) -> int:
    """
    Calcule les minutes réelles de disponibilité/ouverture d'un poste comprises dans la période [0, makespan].
    Exclut les heures de fermeture et les nuits (hors plage d'ouverture).
    """
    if makespan <= 0:
        return 0
    open_start = parse_time_to_minutes(open_start_str or "00:00")
    open_end = parse_time_to_minutes(open_end_str or "23:59")
    if open_end <= open_start:
        open_start = 0
        open_end = 1440
    return get_active_minutes_between(0, makespan, open_start, open_end)


class Simulator:
    """Moteur de simulation d'atelier d'essieux."""

    def simulate(self, essieux: list, postes: list, consistances: list, preloads: dict | None = None) -> dict:
        preloads = preloads or {}
        cons_by_id = {c["id"]: c for c in consistances}

        # 1. Initialiser l'état des postes
        poste_state = {}
        for p in postes:
            emplacements = max(1, int(p.get("emplacements", 1) or 1))
            open_start = parse_time_to_minutes(p.get("openStart") or "00:00")
            open_end = parse_time_to_minutes(p.get("openEnd") or "23:59")
            if open_end <= open_start:
                open_start = 0
                open_end = 1440

            cap_tampon = p.get("capaciteTampon")
            if cap_tampon is not None:
                try:
                    cap_tampon = int(cap_tampon)
                    if cap_tampon < 0:
                        cap_tampon = None
                except (ValueError, TypeError):
                    cap_tampon = None
            else:
                cap_tampon = None

            slots = [{"state": "IDLE", "task": None, "axle": None, "op_idx": None} for _ in range(emplacements)]

            poste_state[p["id"]] = {
                "id": p["id"],
                "nom": p["nom"],
                "emplacements": emplacements,
                "capaciteTampon": cap_tampon,
                "openStart": open_start,
                "openEnd": open_end,
                "slots": slots,
                "buffer": collections.deque(),
                "waiting_outside": collections.deque(),
            }

        # 2. Construire les essieux préchargés (parcours aval)
        preloaded_axles = []
        for p in reversed(postes):
            p_id = p["id"]
            poste_preloads = preloads.get(p_id, {}) or {}
            for cons_id, nb in poste_preloads.items():
                nb_int = int(nb or 0)
                if nb_int <= 0:
                    continue
                cons = cons_by_id.get(cons_id)
                if not cons:
                    continue
                ops_all = cons.get("operations", [])
                k = None
                for i, op in enumerate(ops_all):
                    if op.get("posteId") == p_id and int(op.get("duree", 0) or 0) > 0:
                        k = i
                        break
                if k is None:
                    continue

                valid_ops = [
                    dict(op) for op in ops_all[k:]
                    if op.get("posteId") in poste_state
                ]
                if not valid_ops:
                    continue
                # 1ère op a delai = 0
                valid_ops[0]["delai"] = 0

                for idx in range(nb_int):
                    preloaded_axles.append({
                        "id": f"preload_{p_id}_{cons_id}_{idx}",
                        "nom": f"[Attente] {cons.get('nom', cons_id)}",
                        "consistanceId": cons_id,
                        "arrivalTime": 0,
                        "isPreload": True,
                        "operations": valid_ops,
                    })

        # 3. Construire les essieux normaux
        regular_axles = []
        for e in essieux:
            cons = cons_by_id.get(e.get("consistanceId"))
            if not cons:
                continue
            valid_ops = [
                dict(op) for op in cons.get("operations", [])
                if op.get("posteId") in poste_state
            ]
            if not valid_ops:
                continue
            regular_axles.append({
                "id": e["id"],
                "nom": e.get("nom", e["id"]),
                "consistanceId": e.get("consistanceId"),
                "arrivalTime": int(e.get("arrivalTime", 0) or 0),
                "isPreload": False,
                "operations": valid_ops,
            })

        total_axles = len(regular_axles) + len(preloaded_axles)
        if total_axles == 0:
            return {"tasks": [], "makespan": 0, "stats": {}}

        # 4. File de priorité événementielle
        # Tuple: (t, event_prio, tier, seq, event_type, payload)
        # event_prio: 0 = FINISH_WORK, 1 = ARRIVE_AT_POSTE
        # tier: 0 = preload, 1 = regular
        heap = []
        seq_counter = 0

        # Planifier les arrivées initiales
        for axle in preloaded_axles:
            seq_counter += 1
            heapq.heappush(heap, (0, 1, 0, seq_counter, "ARRIVE_AT_POSTE", (axle, 0)))

        for axle in regular_axles:
            seq_counter += 1
            first_op_delai = int(axle["operations"][0].get("delai", 0) or 0)
            t_arr = axle["arrivalTime"] + first_op_delai
            heapq.heappush(heap, (t_arr, 1, 1, seq_counter, "ARRIVE_AT_POSTE", (axle, 0)))

        tasks = []

        def can_admit_outside(p_st) -> bool:
            if any(s["state"] == "IDLE" for s in p_st["slots"]):
                return True
            if p_st["capaciteTampon"] is None:
                return True
            return len(p_st["buffer"]) < p_st["capaciteTampon"]

        def start_work_on_slot(p_st, slot_idx, axle, op_idx, t, t_arr_buffer=None):
            nonlocal seq_counter
            ops = axle["operations"]
            op = ops[op_idx]
            duree = int(op.get("duree", 0) or 0)
            delai = int(op.get("delai", 0) or 0)
            start_time = add_active_minutes(t, 0, p_st["openStart"], p_st["openEnd"])
            end_time = add_active_minutes(start_time, duree, p_st["openStart"], p_st["openEnd"])

            if t_arr_buffer is not None:
                attente_tampon = get_active_minutes_between(
                    t_arr_buffer, start_time, p_st["openStart"], p_st["openEnd"]
                )
            else:
                attente_tampon = 0

            cons = cons_by_id.get(axle["consistanceId"]) or {}
            is_preload = axle.get("isPreload", False)

            if is_preload and op_idx == 0:
                op_nom = f"En cours ({op.get('nom', p_st['nom'])})"
            else:
                op_nom = op.get("nom", p_st["nom"])

            task = {
                "essieuxId": axle["id"],
                "essieuxNom": axle["nom"],
                "consistanceId": axle["consistanceId"],
                "consistanceNom": cons.get("nom", axle["consistanceId"]),
                "consistanceCouleur": cons.get("couleur", "#888"),
                "posteId": p_st["id"],
                "posteNom": p_st["nom"],
                "operationNom": op_nom,
                "slotIdx": slot_idx,
                "start": start_time,
                "end": end_time,
                "departure": end_time,
                "duree": duree,
                "delai": delai,
                "attente": attente_tampon,
                "blocage": 0,
                "blocageSegments": [],
                "attenteTampon": attente_tampon,
                "openStart": p_st["openStart"],
                "openEnd": p_st["openEnd"],
            }
            if is_preload:
                task["isPreload"] = True

            tasks.append(task)
            p_st["slots"][slot_idx] = {
                "state": "WORKING",
                "task": task,
                "axle": axle,
                "op_idx": op_idx,
            }
            seq_counter += 1
            heapq.heappush(heap, (end_time, 0, 0, seq_counter, "FINISH_WORK", (p_st["id"], slot_idx)))

        def admit_axle_directly(p_st, axle, op_idx, t):
            idle_slot_idx = None
            for idx, s in enumerate(p_st["slots"]):
                if s["state"] == "IDLE":
                    idle_slot_idx = idx
                    break
            if idle_slot_idx is not None:
                start_work_on_slot(p_st, idle_slot_idx, axle, op_idx, t)
            else:
                p_st["buffer"].append({
                    "axle": axle,
                    "op_idx": op_idx,
                    "t_arr": t,
                })

        def on_slot_freed(p_st, freed_slot_idx, t):
            nonlocal seq_counter
            # 1. Si buffer non vide, lancer le 1er du buffer sur le slot libre
            if p_st["buffer"]:
                buf_item = p_st["buffer"].popleft()
                start_work_on_slot(
                    p_st,
                    freed_slot_idx,
                    buf_item["axle"],
                    buf_item["op_idx"],
                    t,
                    t_arr_buffer=buf_item["t_arr"],
                )

            # 2. Tant que waiting_outside non vide et que le poste a de la capacité
            while p_st["waiting_outside"] and can_admit_outside(p_st):
                w_item = p_st["waiting_outside"].popleft()
                w_axle = w_item["axle"]
                w_op_idx = w_item["op_idx"]
                prev_p_id = w_item["prev_poste_id"]
                prev_s_idx = w_item["prev_slot_idx"]

                if prev_p_id is not None:
                    # Débloquer le slot amont
                    prev_p_st = poste_state[prev_p_id]
                    prev_s = prev_p_st["slots"][prev_s_idx]
                    prev_task = prev_s["task"]
                    prev_task["departure"] = t
                    prev_task["blocage"] = get_active_minutes_between(
                        prev_task["end"], t, prev_p_st["openStart"], prev_p_st["openEnd"]
                    )
                    prev_task["blocageSegments"] = get_active_intervals_between(
                        prev_task["end"], t, prev_p_st["openStart"], prev_p_st["openEnd"]
                    )
                    prev_s["state"] = "IDLE"
                    prev_s["task"] = None
                    prev_s["axle"] = None
                    prev_s["op_idx"] = None
                    on_slot_freed(prev_p_st, prev_s_idx, t)

                w_delai = int(w_axle["operations"][w_op_idx].get("delai", 0) or 0)
                if w_delai > 0:
                    seq_counter += 1
                    tier = 0 if w_axle.get("isPreload") else 1
                    heapq.heappush(heap, (t + w_delai, 1, tier, seq_counter, "ARRIVE_AT_POSTE", (w_axle, w_op_idx)))
                else:
                    admit_axle_directly(p_st, w_axle, w_op_idx, t)

        # 5. Boucle principale événementielle
        while heap:
            t, event_prio, tier, seq, event_type, payload = heapq.heappop(heap)

            if event_type == "FINISH_WORK":
                p_id, s_idx = payload
                p_st = poste_state[p_id]
                slot = p_st["slots"][s_idx]
                if slot["state"] != "WORKING":
                    continue

                task = slot["task"]
                axle = slot["axle"]
                op_idx = slot["op_idx"]
                ops = axle["operations"]

                if op_idx == len(ops) - 1:
                    # Dernière opération
                    task["departure"] = t
                    task["blocage"] = 0
                    task["blocageSegments"] = []
                    slot["state"] = "IDLE"
                    slot["task"] = None
                    slot["axle"] = None
                    slot["op_idx"] = None
                    on_slot_freed(p_st, s_idx, t)
                else:
                    next_op = ops[op_idx + 1]
                    next_p_st = poste_state[next_op["posteId"]]
                    delai = int(next_op.get("delai", 0) or 0)

                    # Peut-il être admis sur next_p_st immédiatement ?
                    if not next_p_st["waiting_outside"] and can_admit_outside(next_p_st):
                        task["departure"] = t
                        task["blocage"] = 0
                        task["blocageSegments"] = []
                        slot["state"] = "IDLE"
                        slot["task"] = None
                        slot["axle"] = None
                        slot["op_idx"] = None
                        on_slot_freed(p_st, s_idx, t)

                        if delai > 0:
                            seq_counter += 1
                            tier_axle = 0 if axle.get("isPreload") else 1
                            heapq.heappush(heap, (t + delai, 1, tier_axle, seq_counter, "ARRIVE_AT_POSTE", (axle, op_idx + 1)))
                        else:
                            admit_axle_directly(next_p_st, axle, op_idx + 1, t)
                    else:
                        # Bloqué sur le slot courant
                        slot["state"] = "BLOCKED"
                        next_p_st["waiting_outside"].append({
                            "axle": axle,
                            "op_idx": op_idx + 1,
                            "prev_poste_id": p_st["id"],
                            "prev_slot_idx": s_idx,
                        })

            elif event_type == "ARRIVE_AT_POSTE":
                axle, op_idx = payload
                p_id = axle["operations"][op_idx]["posteId"]
                p_st = poste_state[p_id]

                if not p_st["waiting_outside"] and can_admit_outside(p_st):
                    admit_axle_directly(p_st, axle, op_idx, t)
                else:
                    p_st["waiting_outside"].append({
                        "axle": axle,
                        "op_idx": op_idx,
                        "prev_poste_id": None,
                        "prev_slot_idx": None,
                    })

        makespan = max((t["departure"] for t in tasks), default=0)
        stats = self._compute_stats(tasks, postes, makespan, total_axles)

        return {
            "tasks": tasks,
            "makespan": makespan,
            "stats": stats,
        }

    def _compute_stats(self, tasks: list, postes: list, makespan: int, nb_essieux: int) -> dict:
        if makespan == 0:
            return {}

        occupation_by_poste = {}
        for p in postes:
            poste_tasks = [t for t in tasks if t["posteId"] == p["id"]]
            total_work = sum(t["duree"] for t in poste_tasks)
            total_blocage = sum(t.get("blocage", 0) for t in poste_tasks)
            emplacements = max(1, int(p.get("emplacements", 1) or 1))
            active_mins = get_active_opening_minutes(makespan, p.get("openStart"), p.get("openEnd"))
            capacity = emplacements * active_mins
            taux = int(round((total_work / capacity) * 100)) if capacity > 0 else 0
            taux_blocage = int(round((total_blocage / capacity) * 100)) if capacity > 0 else 0
            occupation_by_poste[p["id"]] = {
                "nom": p["nom"],
                "taux": taux,
                "dureeUsinage": total_work,
                "dureeBlocage": total_blocage,
                "tauxBlocage": taux_blocage,
                "capaciteMinutes": capacity,
            }

        wait_by_essieu = {}
        for t in tasks:
            eid = t["essieuxId"]
            wait_by_essieu[eid] = wait_by_essieu.get(eid, 0) + t.get("attenteTampon", 0)

        if wait_by_essieu:
            avg_wait = int(round(sum(wait_by_essieu.values()) / len(wait_by_essieu)))
        else:
            avg_wait = 0

        total_blocage = sum(t.get("blocage", 0) for t in tasks)
        avg_blocage = int(round(total_blocage / max(1, nb_essieux)))

        if occupation_by_poste:
            total_occ = int(
                round(
                    sum(p["taux"] for p in occupation_by_poste.values())
                    / max(1, len(occupation_by_poste))
                )
            )
        else:
            total_occ = 0

        return {
            "makespan": makespan,
            "nbEssieux": nb_essieux,
            "avgWait": avg_wait,
            "totalBlocage": total_blocage,
            "avgBlocage": avg_blocage,
            "occupationByPoste": occupation_by_poste,
            "totalOccupation": total_occ,
        }


simulator = Simulator()
