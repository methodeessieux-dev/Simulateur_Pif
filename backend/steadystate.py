"""
backend/steadystate.py — Planificateur et optimisateur en régime stabilisé
"""

import time
from backend.simulator import (
    simulator,
    parse_time_to_minutes,
    compute_daily_union_minutes,
    _get_poste_ressource,
)
from backend.optimizer import optimizer


class SteadyStatePlanner:
    """Calculs de dimensionnement et simulation multi-jours en régime stabilisé."""

    def _distribute(self, total: int, bins: int) -> list[int]:
        if bins <= 0:
            return []
        base = total // bins
        extra = total % bins
        result = [base] * bins
        for i in range(extra):
            result[i] += 1
        return result

    def _generate_auto_preloads(self, target_obj: dict, postes: list, consistances: list) -> dict:
        preloads = {}
        cons_by_id = {c["id"]: c for c in consistances}
        for p in postes:
            matched_cons_id = None
            for c_id, qty in target_obj.items():
                if int(qty or 0) <= 0:
                    continue
                cons = cons_by_id.get(c_id)
                if cons and any(op["posteId"] == p["id"] for op in cons.get("operations", [])):
                    matched_cons_id = c_id
                    break
            if matched_cons_id:
                preloads[p["id"]] = {matched_cons_id: 1}
        return preloads

    def generate_daily_mix(self, target_obj: dict, consistances: list) -> list:
        daily_mix = []
        counter = 1
        ts = int(time.time() * 1000)
        cons_by_id = {c["id"]: c for c in consistances}

        for cons_id, qty in target_obj.items():
            qty_int = int(qty or 0)
            cons = cons_by_id.get(cons_id)
            if not cons or qty_int <= 0:
                continue
            prefix = cons["nom"][:3]
            for i in range(qty_int):
                daily_mix.append({
                    "id": f"ess_ss_daily_{cons_id}_{i}_{ts}",
                    "nom": f"{prefix}-{counter:02d}",
                    "consistanceId": cons_id,
                })
                counter += 1
        return daily_mix

    def optimize_daily_sequence(self, daily_mix: list, postes: list, consistances: list) -> dict:
        if not daily_mix:
            return {"sequence": [], "makespan": 0}

        virtual_postes = [
            {**p, "openStart": "00:00", "openEnd": "24:00"}
            for p in postes
        ]
        method = "exhaustive" if len(daily_mix) <= 7 else "neh"
        res = optimizer.optimize(method, daily_mix, virtual_postes, consistances, {"preloads": {}})
        return {
            "sequence": res["sequence"],
            "makespan": res["makespan"],
        }

    def calculate_ideal_hours(
        self,
        optimized_sequence: list,
        postes: list,
        consistances: list,
        start_hour_str: str = "06:00",
        freeze_start_hour: bool = True,
        auto_preload: bool = False,
        target_obj: dict | None = None,
        steady_state_day: int = 3,
    ) -> dict:
        if not optimized_sequence and not target_obj:
            return {"postesHours": {}, "makespan": 0, "tasks": [], "day": 1}

        # En régime stabilisé multi-jours (Day >= 2), extraire le cycle quotidien type du Jour J (défaut: Jour 3)
        if target_obj and any(int(v or 0) > 0 for v in target_obj.values()) and steady_state_day and steady_state_day >= 2:
            earliest_poste_open = min(
                (parse_time_to_minutes(p.get("openStart", "06:00")) for p in postes if p.get("openStart")),
                default=parse_time_to_minutes(start_hour_str)
            )
            base_minutes = min(parse_time_to_minutes(start_hour_str), earliest_poste_open)

            sim_days = max(3, steady_state_day)
            multi_sim = self.simulate_multi_day(
                target_obj,
                24,
                postes,
                consistances,
                sim_days=sim_days,
                auto_preload=auto_preload,
            )

            day_start = (steady_state_day - 1) * 1440 + base_minutes
            day_end = day_start + 1440

            day_tasks = [t for t in multi_sim["tasks"] if t["start"] < day_end and t["end"] > day_start]
            normalized_tasks = []
            for t in day_tasks:
                norm_t = dict(t)
                # Repère horloge réelle : 06:00 = base_minutes, fin de fenêtre = base + 1440
                norm_start = max(base_minutes, t["start"] - day_start + base_minutes)
                norm_end = min(base_minutes + 1440, t["end"] - day_start + base_minutes)
                norm_t["start"] = norm_start
                norm_t["end"] = norm_end
                norm_t["duree"] = t.get("duree", max(1, norm_end - norm_start))
                if "departure" in norm_t:
                    norm_t["departure"] = min(base_minutes + 1440, max(norm_start, t["departure"] - day_start + base_minutes))

                # Normalisation des segments de blocage dans la fenêtre [0, 1440[
                normalized_blocage_segments = []
                for bs, be in t.get("blocageSegments", []):
                    nbs = max(base_minutes, bs - day_start + base_minutes)
                    nbe = min(base_minutes + 1440, be - day_start + base_minutes)
                    if nbe > nbs:
                        normalized_blocage_segments.append([nbs, nbe])
                norm_t["blocageSegments"] = normalized_blocage_segments
                norm_t["blocage"] = sum(be - bs for bs, be in normalized_blocage_segments)

                # Normalisation des segments d'usinage (ressources partagées) dans la fenêtre [base, base+1440]
                if isinstance(t.get("workSegments"), list):
                    normalized_work_segments = []
                    for ws, we in t["workSegments"]:
                        ns = max(base_minutes, ws - day_start + base_minutes)
                        ne = min(base_minutes + 1440, we - day_start + base_minutes)
                        if ne > ns:
                            normalized_work_segments.append([ns, ne])
                    norm_t["workSegments"] = normalized_work_segments
                    if normalized_work_segments:
                        norm_t["duree"] = sum(ne - ns for ns, ne in normalized_work_segments)

                # openStart/openEnd réels du poste conservés : fins de poste respectées + hachures de fermeture

                normalized_tasks.append(norm_t)

            normalized_tasks.sort(key=lambda x: (x["start"], x["end"]))

            postes_hours = {}
            for p in postes:
                p_tasks = [t for t in normalized_tasks if t["posteId"] == p["id"]]
                if not p_tasks:
                    postes_hours[p["id"]] = {
                        "active": False,
                        "openStart": self._format_minutes_to_time(base_minutes),
                        "openEnd": self._format_minutes_to_time(base_minutes),
                        "duration": 0,
                        "startMin": base_minutes,
                        "endMin": base_minutes,
                    }
                    continue

                def _eff_end(t):
                    oe = t.get("openEnd")
                    if isinstance(oe, (int, float)) and oe < 1440 and t["start"] < oe:
                        return min(t["end"], oe)
                    return t["end"]

                start_min_rel = 0 if freeze_start_hour else min(t["start"] for t in p_tasks) - base_minutes
                end_min_rel = max(_eff_end(t) for t in p_tasks) - base_minutes
                duration = max(0, end_min_rel - start_min_rel)

                abs_start = base_minutes + start_min_rel
                abs_end = base_minutes + end_min_rel

                postes_hours[p["id"]] = {
                    "active": True,
                    "openStart": self._format_minutes_to_time(abs_start),
                    "openEnd": self._format_minutes_to_time(abs_end),
                    "duration": duration,
                    "startMin": abs_start,
                    "endMin": abs_end,
                }

            makespan = max((t["end"] for t in normalized_tasks), default=0)
            return {
                "postesHours": postes_hours,
                "makespan": makespan,
                "tasks": normalized_tasks,
                "day": steady_state_day,
            }

        virtual_postes = [
            {**p, "openStart": "00:00", "openEnd": "24:00"}
            for p in postes
        ]
        preloads = (
            self._generate_auto_preloads(target_obj or {}, postes, consistances)
            if auto_preload
            else {}
        )

        sim_result = simulator.simulate(optimized_sequence, virtual_postes, consistances, preloads)
        tasks = sim_result["tasks"]
        base_minutes = parse_time_to_minutes(start_hour_str)
        postes_hours = {}

        for p in postes:
            poste_tasks = [t for t in tasks if t["posteId"] == p["id"]]
            if not poste_tasks:
                postes_hours[p["id"]] = {
                    "active": False,
                    "openStart": start_hour_str,
                    "openEnd": start_hour_str,
                    "duration": 0,
                    "startMin": base_minutes,
                    "endMin": base_minutes,
                }
                continue

            start_min_rel = 0 if freeze_start_hour else min(t["start"] for t in poste_tasks)
            end_min_rel = max(t["end"] for t in poste_tasks)
            duration = end_min_rel - start_min_rel

            abs_start = base_minutes + start_min_rel
            abs_end = base_minutes + end_min_rel

            postes_hours[p["id"]] = {
                "active": True,
                "openStart": self._format_minutes_to_time(abs_start),
                "openEnd": self._format_minutes_to_time(abs_end),
                "duration": duration,
                "startMin": abs_start,
                "endMin": abs_end,
            }

        return {
            "postesHours": postes_hours,
            "makespan": sim_result["makespan"],
            "tasks": tasks,
            "day": 1,
        }

    def simulate_multi_day(
        self,
        target_obj: dict,
        frequency_hours: int,
        postes: list,
        consistances: list,
        sim_days: int = 5,
        auto_preload: bool = False,
    ) -> dict:
        total_minutes = sim_days * 24 * 60
        batch_interval_minutes = frequency_hours * 60
        total_batches = (sim_days * 24) // frequency_hours

        axles_list = []
        target_distributions = {}
        cons_by_id = {c["id"]: c for c in consistances}

        for cons_id, daily_qty in target_obj.items():
            total_qty = int(daily_qty or 0) * sim_days
            target_distributions[cons_id] = self._distribute(total_qty, total_batches)

        for b in range(total_batches):
            arrival_time = b * batch_interval_minutes
            batch_axles = []

            for cons_id, dist in target_distributions.items():
                qty = dist[b] if b < len(dist) else 0
                cons = cons_by_id.get(cons_id)
                if not cons or qty <= 0:
                    continue
                prefix = cons["nom"][:3]
                for i in range(qty):
                    batch_axles.append({
                        "id": f"ess_ss_multiday_{b}_{cons_id}_{i}",
                        "nom": f"{prefix}-B{b + 1}-{i + 1:02d}",
                        "consistanceId": cons_id,
                        "arrivalTime": arrival_time,
                    })

            if batch_axles:
                optimized_batch = self._optimize_batch_sequence_local(batch_axles, postes, consistances)
                axles_list.extend(optimized_batch)

        if not axles_list:
            return {
                "tasks": [],
                "makespan": 0,
                "stats": {},
                "isStable": True,
                "saturationByPoste": {},
                "saturationByRessource": {},
                "totalAxlesSimulated": 0,
            }

        preloads = (
            self._generate_auto_preloads(target_obj, postes, consistances)
            if auto_preload
            else {}
        )
        sim_result = simulator.simulate(axles_list, postes, consistances, preloads)
        tasks = sim_result["tasks"]

        saturation_by_poste = {}

        for p in postes:
            p_tasks = [t for t in tasks if t["posteId"] == p["id"]]
            total_work_time = sum(t["duree"] for t in p_tasks)

            open_start = parse_time_to_minutes(p.get("openStart") or "00:00")
            open_end = parse_time_to_minutes(p.get("openEnd") or "23:59")
            daily_opening_minutes = max(0, open_end - open_start)

            total_capacity_minutes = daily_opening_minutes * sim_days * int(p.get("emplacements", 1))
            saturation_rate = (
                int(round((total_work_time / total_capacity_minutes) * 100))
                if total_capacity_minutes > 0
                else 0
            )

            ends_after_period = any(t["end"] > total_minutes for t in p_tasks)
            poste_stable = (saturation_rate <= 100)

            saturation_by_poste[p["id"]] = {
                "nom": p["nom"],
                "saturationRate": saturation_rate,
                "totalWorkTime": total_work_time,
                "totalCapacityMinutes": total_capacity_minutes,
                "isStable": poste_stable,
                "endsAfterPeriod": ends_after_period,
            }

        # Diagnostic de stabilité en régime permanent (flux continu multi-jours) :
        # 1. Tous les postes et toutes les ressources partagées doivent présenter une charge <= 100%.
        # 2. Conservation du débit et encours borné :
        #    - L'encours journalier (WIP) ne doit pas diverger d'un jour sur l'autre (J >= 2)
        #    - L'intervalle de complétion des lots successifs ne doit pas dériver
        groups: dict[str, list] = {}
        for p in postes:
            g_name = _get_poste_ressource(p)
            if g_name:
                groups.setdefault(g_name, []).append(p)

        saturation_by_ressource = {}
        for g_name, g_postes in groups.items():
            g_pids = {p["id"] for p in g_postes}
            g_tasks = [t for t in tasks if t["posteId"] in g_pids]
            total_work_time = sum(t["duree"] for t in g_tasks)
            daily_union_minutes = compute_daily_union_minutes(g_postes)
            total_capacity_minutes = daily_union_minutes * sim_days
            saturation_rate = (
                int(round((total_work_time / total_capacity_minutes) * 100))
                if total_capacity_minutes > 0
                else 0
            )
            ends_after_period = any(t["end"] > total_minutes for t in g_tasks)
            res_stable = (saturation_rate <= 100)

            saturation_by_ressource[g_name] = {
                "nom": g_name,
                "postes": [p.get("nom", p["id"]) for p in g_postes],
                "postesIds": [p["id"] for p in g_postes],
                "saturationRate": saturation_rate,
                "totalWorkTime": total_work_time,
                "totalCapacityMinutes": total_capacity_minutes,
                "isStable": res_stable,
                "endsAfterPeriod": ends_after_period,
            }

        all_postes_stable = all(p_info["isStable"] for p_info in saturation_by_poste.values())
        all_ressources_stable = all(r_info["isStable"] for r_info in saturation_by_ressource.values())
        is_stable = all_postes_stable and all_ressources_stable

        if is_stable and total_batches > 1:
            axle_ends = {}
            for t in tasks:
                ax_id = t["essieuxId"]
                axle_ends[ax_id] = max(axle_ends.get(ax_id, 0), t["end"])

            # Suivi des encours (WIP) à chaque jalon quotidien J (t = J * 1440)
            daily_wip = []
            for j in range(1, sim_days + 1):
                t_j = j * 1440
                wip_j = sum(
                    1 for ax in axles_list
                    if ax.get("arrivalTime", 0) < t_j and axle_ends.get(ax["id"], 0) > t_j
                )
                daily_wip.append(wip_j)

            # Vérification encours borné : en régime permanent (J >= 2), l'encours ne doit pas dériver
            wip_exploding = False
            if len(daily_wip) >= 3:
                for j in range(2, len(daily_wip)):
                    if daily_wip[j] - daily_wip[j - 1] > 2:
                        wip_exploding = True
                        break

            # Dérive d'espacement des fins de lots successifs
            batch_ends = []
            for b in range(total_batches):
                b_ends = [
                    axle_ends[ax["id"]]
                    for ax in axles_list
                    if ax["id"].startswith(f"ess_ss_multiday_{b}_") and ax["id"] in axle_ends
                ]
                if b_ends:
                    batch_ends.append(max(b_ends))

            batch_drift = False
            if len(batch_ends) >= 2:
                for b in range(1, len(batch_ends)):
                    if (batch_ends[b] - batch_ends[b - 1]) > batch_interval_minutes * 1.35:
                        batch_drift = True
                        break

            if wip_exploding or batch_drift:
                is_stable = False

        return {
            "tasks": tasks,
            "makespan": sim_result["makespan"],
            "isStable": is_stable,
            "saturationByPoste": saturation_by_poste,
            "saturationByRessource": saturation_by_ressource,
            "totalAxlesSimulated": len(axles_list),
        }

    def _optimize_batch_sequence_local(self, batch_axles: list, postes: list, consistances: list) -> list:
        if len(batch_axles) <= 1:
            return batch_axles

        # Si le lot contient plusieurs consistances, appliquer l'entrelacement Heijunka (Bresenham)
        # pour garantir l'espacement protecteur régulier entre consistances (IS2) sans blocage machine.
        c_counts = {}
        for ax in batch_axles:
            cid = ax["consistanceId"]
            c_counts[cid] = c_counts.get(cid, 0) + 1

        if len(c_counts) > 1:
            from backend.idealmix import ideal_mix_planner
            heijunka_pattern = ideal_mix_planner.build_heijunka_sequence(c_counts, consistances, postes)
            by_cons = {cid: [] for cid in c_counts}
            for ax in batch_axles:
                by_cons[ax["consistanceId"]].append(ax)
            result = []
            for item in heijunka_pattern:
                cid = item["consistanceId"]
                if by_cons.get(cid):
                    result.append(by_cons[cid].pop(0))
            for cid, remaining in by_cons.items():
                result.extend(remaining)
            return result

        virtual_postes = [{**p, "openStart": "00:00", "openEnd": "24:00"} for p in postes]
        res = optimizer.neh(batch_axles, virtual_postes, consistances, {})
        arrival_time = batch_axles[0].get("arrivalTime", 0)
        for ax in res["sequence"]:
            ax["arrivalTime"] = arrival_time
        return res["sequence"]

    def _format_minutes_to_time(self, mins: float) -> str:
        rounded_mins = int(round(mins))
        day_offset = rounded_mins // 1440
        day_minutes = rounded_mins % 1440
        h = day_minutes // 60
        m = day_minutes % 60
        time_str = f"{h:02d}:{m:02d}"
        return f"J{day_offset + 1} {time_str}" if day_offset > 0 else time_str


steady_state_planner = SteadyStatePlanner()
