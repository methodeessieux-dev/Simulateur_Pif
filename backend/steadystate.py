"""
backend/steadystate.py — Planificateur et optimisateur en régime stabilisé
"""

import time
from backend.simulator import simulator, parse_time_to_minutes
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
        start_hour_str: str = "07:00",
        freeze_start_hour: bool = True,
        auto_preload: bool = False,
        target_obj: dict | None = None,
    ) -> dict:
        if not optimized_sequence:
            return {"postesHours": {}, "makespan": 0, "tasks": []}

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
        is_stable = True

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
            poste_stable = (saturation_rate <= 100) and (not ends_after_period)
            if not poste_stable:
                is_stable = False

            saturation_by_poste[p["id"]] = {
                "nom": p["nom"],
                "saturationRate": saturation_rate,
                "totalWorkTime": total_work_time,
                "totalCapacityMinutes": total_capacity_minutes,
                "isStable": poste_stable,
                "endsAfterPeriod": ends_after_period,
            }

        return {
            "tasks": tasks,
            "makespan": sim_result["makespan"],
            "isStable": is_stable,
            "saturationByPoste": saturation_by_poste,
            "totalAxlesSimulated": len(axles_list),
        }

    def _optimize_batch_sequence_local(self, batch_axles: list, postes: list, consistances: list) -> list:
        if len(batch_axles) <= 1:
            return batch_axles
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
