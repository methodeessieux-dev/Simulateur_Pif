"""
backend/simulator.py — Moteur de simulation discrète par événements en Python
"""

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

    def _find_earliest_acceptance_time(self, poste: dict, earliest_arr: int) -> int:
        """
        Détermine l'heure au plus tôt (>= earliest_arr) à laquelle le poste peut accueillir
        un essieu (soit directement sur un slot libre, soit dans son stock tampon amont).
        """
        capacite_tampon = poste.get("capaciteTampon")
        # Tampon illimité (None ou < 0) : accueil immédiat dès earliest_arr
        if capacite_tampon is None or capacite_tampon < 0:
            return earliest_arr

        slots = poste["slots"]
        buffer_intervals = poste["buffer_intervals"]

        def is_accepted_at(t: int) -> bool:
            # 1. Un slot est libre à l'instant t
            if min(slots) <= t:
                return True
            # 2. Le tampon amont a de la place à l'instant t
            if capacite_tampon > 0:
                count_in_buffer = sum(1 for arr, start in buffer_intervals if arr <= t < start)
                if count_in_buffer < capacite_tampon:
                    return True
            return False

        if is_accepted_at(earliest_arr):
            return earliest_arr

        # Le poste est saturé à earliest_arr. On recherche le premier instant t > earliest_arr
        # où un slot se libère ou un essieu du tampon commence son usinage (ce qui libère une place).
        candidates = set()
        candidates.update(s for s in slots if s > earliest_arr)
        candidates.update(start for arr, start in buffer_intervals if start > earliest_arr)

        sorted_candidates = sorted(candidates)
        for t_cand in sorted_candidates:
            if is_accepted_at(t_cand):
                return t_cand

        return max(earliest_arr, min(slots))

    def simulate(self, essieux: list, postes: list, consistances: list, preloads: dict | None = None) -> dict:
        if not essieux:
            return {"tasks": [], "makespan": 0, "stats": {}}

        preloads = preloads or {}
        tasks = []
        poste_map = {}

        cons_by_id = {c["id"]: c for c in consistances}

        # Initialiser les postes et planifier les essieux préchargés (en attente)
        for p in postes:
            emplacements = max(1, int(p.get("emplacements", 1)))
            slots = [0] * emplacements
            open_start = parse_time_to_minutes(p.get("openStart") or "00:00")
            open_end = parse_time_to_minutes(p.get("openEnd") or "23:59")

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

            poste_preloads = preloads.get(p["id"], {}) or {}
            preload_list = []
            for cons_id, nb in poste_preloads.items():
                nb_int = int(nb or 0)
                if nb_int <= 0:
                    continue
                cons = cons_by_id.get(cons_id)
                if not cons:
                    continue
                op = next((o for o in cons.get("operations", []) if o["posteId"] == p["id"]), None)
                duree = int(op["duree"]) if op else 0
                if duree <= 0:
                    continue
                for _ in range(nb_int):
                    preload_list.append({"consId": cons_id, "cons": cons, "op": op, "duree": duree})

            for idx, preload_item in enumerate(preload_list):
                min_val = min(slots)
                slot_idx = slots.index(min_val)
                start_earliest = slots[slot_idx]
                start_time = add_active_minutes(start_earliest, 0, open_start, open_end)
                end_time = add_active_minutes(start_time, preload_item["duree"], open_start, open_end)
                slots[slot_idx] = end_time

                tasks.append({
                    "essieuxId": f"preload_{p['id']}_{preload_item['consId']}_{idx}",
                    "essieuxNom": f"[Attente] {preload_item['cons']['nom']}",
                    "consistanceId": preload_item["consId"],
                    "consistanceNom": preload_item["cons"]["nom"],
                    "consistanceCouleur": preload_item["cons"].get("couleur", "#888"),
                    "posteId": p["id"],
                    "posteNom": p["nom"],
                    "operationNom": f"En cours ({preload_item['op']['nom']})",
                    "slotIdx": slot_idx,
                    "start": start_time,
                    "end": end_time,
                    "departure": end_time,
                    "duree": preload_item["duree"],
                    "delai": 0,
                    "attente": 0,
                    "blocage": 0,
                    "blocageSegments": [],
                    "attenteTampon": 0,
                    "openStart": open_start,
                    "openEnd": open_end,
                    "isPreload": True,
                })

            poste_map[p["id"]] = {
                **p,
                "emplacements": emplacements,
                "capaciteTampon": cap_tampon,
                "slots": slots,
                "openStart": open_start,
                "openEnd": open_end,
                "buffer_intervals": [],
            }

        # Simuler le passage séquentiel de chaque essieu
        for essieu in essieux:
            consistance = cons_by_id.get(essieu.get("consistanceId"))
            if not consistance:
                continue

            valid_ops = [
                op for op in consistance.get("operations", [])
                if op.get("posteId") in poste_map
            ]
            if not valid_ops:
                continue

            arrival_time = int(essieu.get("arrivalTime", 0) or 0)
            essieu_tasks = []

            for op_idx, op in enumerate(valid_ops):
                poste = poste_map[op["posteId"]]
                delai = int(op.get("delai", 0) or 0)
                duree = int(op.get("duree", 0) or 0)

                # 1. Calcul de l'heure d'arrivée au plus tôt devant ce poste
                if op_idx == 0:
                    earliest_arr = arrival_time + delai
                else:
                    prev_task = essieu_tasks[-1]
                    earliest_arr = prev_task["end"] + delai

                # 2. Heure d'acceptation sur ce poste (tampon ou slot direct)
                t_arr = self._find_earliest_acceptance_time(poste, earliest_arr)

                # 3. Si ce n'est pas la 1ère op, mettre à jour le départ et le blocage de l'op précédente
                if op_idx > 0:
                    prev_task = essieu_tasks[-1]
                    prev_poste = poste_map[prev_task["posteId"]]
                    prev_departure = t_arr - delai
                    prev_blocage = get_active_minutes_between(
                        prev_task["end"],
                        prev_departure,
                        prev_poste["openStart"],
                        prev_poste["openEnd"],
                    )
                    prev_task["departure"] = prev_departure
                    prev_task["blocage"] = prev_blocage
                    prev_task["blocageSegments"] = get_active_intervals_between(
                        prev_task["end"],
                        prev_departure,
                        prev_poste["openStart"],
                        prev_poste["openEnd"],
                    )
                    prev_poste["slots"][prev_task["slotIdx"]] = prev_departure

                # 4. Planifier l'usinage sur ce poste
                min_slot_time = min(poste["slots"])
                slot_idx = poste["slots"].index(min_slot_time)
                slot_free_at = poste["slots"][slot_idx]

                start_earliest = max(t_arr, slot_free_at)
                start_time = add_active_minutes(start_earliest, 0, poste["openStart"], poste["openEnd"])
                end_time = add_active_minutes(start_time, duree, poste["openStart"], poste["openEnd"])

                attente_tampon = get_active_minutes_between(
                    t_arr, start_time, poste["openStart"], poste["openEnd"]
                )
                if start_time > t_arr:
                    poste["buffer_intervals"].append((t_arr, start_time))

                poste["slots"][slot_idx] = end_time

                task = {
                    "essieuxId": essieu["id"],
                    "essieuxNom": essieu["nom"],
                    "consistanceId": essieu["consistanceId"],
                    "consistanceNom": consistance["nom"],
                    "consistanceCouleur": consistance.get("couleur", "#888"),
                    "posteId": op["posteId"],
                    "posteNom": poste["nom"],
                    "operationNom": op.get("nom", poste["nom"]),
                    "slotIdx": slot_idx,
                    "start": start_time,
                    "end": end_time,
                    "departure": end_time,  # mis à jour par l'op suivante si blocage
                    "duree": duree,
                    "delai": delai,
                    "attente": attente_tampon,
                    "blocage": 0,
                    "blocageSegments": [],
                    "attenteTampon": attente_tampon,
                    "openStart": poste["openStart"],
                    "openEnd": poste["openEnd"],
                }
                essieu_tasks.append(task)
                tasks.append(task)

        makespan = max((t["departure"] for t in tasks), default=0)
        stats = self._compute_stats(tasks, postes, makespan, len(essieux))

        return {
            "tasks": tasks,
            "makespan": makespan,
            "stats": stats,
        }

    def _compute_stats(self, tasks: list, postes: list, makespan: int, nb_essieux: int) -> dict:
        if makespan == 0:
            return {}

        non_preload_tasks = [t for t in tasks if not t.get("isPreload")]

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
        for t in non_preload_tasks:
            eid = t["essieuxId"]
            wait_by_essieu[eid] = wait_by_essieu.get(eid, 0) + t.get("attenteTampon", 0)

        if wait_by_essieu:
            avg_wait = int(round(sum(wait_by_essieu.values()) / len(wait_by_essieu)))
        else:
            avg_wait = 0

        total_blocage = sum(t.get("blocage", 0) for t in non_preload_tasks)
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
