"""
backend/optimizer.py — Algorithmes d'optimisation du séquençage (NEH, Génétique, Exhaustif)
"""

import itertools
import random
from backend.simulator import simulator


class Optimizer:
    """Optimiseur d'ordonnancement d'essieux (minimisation du makespan)."""

    def optimize(
        self,
        method: str,
        essieux: list,
        postes: list,
        consistances: list,
        options: dict | None = None,
    ) -> dict:
        if not essieux:
            return {"sequence": [], "makespan": 0, "iterations": 0}

        options = options or {}
        preloads = options.get("preloads") or {}

        method_clean = (method or "neh").lower()
        if method_clean == "genetic":
            return self.genetic(essieux, postes, consistances, options)
        if method_clean == "exhaustive":
            return self.exhaustive(essieux, postes, consistances, options)
        return self.neh(essieux, postes, consistances, preloads)

    def evaluate(self, sequence: list, postes: list, consistances: list, preloads: dict | None = None) -> int:
        res = simulator.simulate(sequence, postes, consistances, preloads or {})
        return res["makespan"]

    def neh(self, essieux: list, postes: list, consistances: list, preloads: dict | None = None) -> dict:
        preloads = preloads or {}
        if not essieux:
            return {"sequence": [], "makespan": 0, "iterations": 0}

        init_seq = list(essieux)
        init_makespan = self.evaluate(init_seq, postes, consistances, preloads)

        # Pour les grands échantillons (> 30 essieux), évaluer les ordonnancements structurels
        # optimaux sans explosion combinatoire O(N^3), tout en garantissant de ne jamais dégrader l'entrée
        if len(essieux) > 30:
            asc_seq = sorted(
                essieux,
                key=lambda e: self._total_duree(e.get("consistanceId"), consistances),
            )
            desc_seq = list(reversed(asc_seq))
            best_seq = init_seq
            best_ms = init_makespan
            for cand in (asc_seq, desc_seq):
                ms = self.evaluate(cand, postes, consistances, preloads)
                if ms < best_ms:
                    best_ms = ms
                    best_seq = cand
            return {
                "sequence": best_seq,
                "makespan": best_ms,
                "iterations": 3,
            }

        sorted_essieux = sorted(
            essieux,
            key=lambda e: self._total_duree(e.get("consistanceId"), consistances),
            reverse=True,
        )

        sequence = [sorted_essieux[0]]

        for i in range(1, len(sorted_essieux)):
            essieu = sorted_essieux[i]
            best_makespan = float("inf")
            best_pos = 0

            for pos in range(len(sequence) + 1):
                if (
                    pos > 0
                    and sequence[pos - 1].get("consistanceId") == essieu.get("consistanceId")
                    and (sequence[pos - 1].get("arrivalTime") or 0) == (essieu.get("arrivalTime") or 0)
                ):
                    continue
                candidate = sequence[:pos] + [essieu] + sequence[pos:]
                m = self.evaluate(candidate, postes, consistances, preloads)
                if m < best_makespan:
                    best_makespan = m
                    best_pos = pos

            sequence.insert(best_pos, essieu)

        makespan = self.evaluate(sequence, postes, consistances, preloads)
        if init_makespan <= makespan:
            return {
                "sequence": init_seq,
                "makespan": init_makespan,
                "iterations": len(sorted_essieux),
            }
        return {
            "sequence": sequence,
            "makespan": makespan,
            "iterations": len(sorted_essieux),
        }

    def genetic(self, essieux: list, postes: list, consistances: list, options: dict | None = None) -> dict:
        options = options or {}
        pop_size = int(options.get("popSize") or max(20, len(essieux) * 3))
        generations = int(options.get("generations") or max(100, len(essieux) * 10))
        mutation_rate = float(options.get("mutationRate") or 0.15)
        elite_size = min(3, pop_size)
        preloads = options.get("preloads") or {}

        neh_res = self.neh(essieux, postes, consistances, preloads)
        population = [neh_res["sequence"]]
        while len(population) < pop_size:
            shuffled = list(essieux)
            random.shuffle(shuffled)
            population.append(shuffled)

        best_sequence = neh_res["sequence"]
        best_makespan = neh_res["makespan"]

        for _ in range(generations):
            scored = [
                {"seq": seq, "makespan": self.evaluate(seq, postes, consistances, preloads)}
                for seq in population
            ]
            scored.sort(key=lambda x: x["makespan"])

            if scored[0]["makespan"] < best_makespan:
                best_makespan = scored[0]["makespan"]
                best_sequence = scored[0]["seq"]

            new_pop = [s["seq"] for s in scored[:elite_size]]
            while len(new_pop) < pop_size:
                p1 = self._tournament_select(scored)
                p2 = self._tournament_select(scored)
                child = self._order_crossover(p1, p2)
                if random.random() < mutation_rate:
                    child = self._swap_mutate(child)
                new_pop.append(child)

            population = new_pop

        return {
            "sequence": best_sequence,
            "makespan": best_makespan,
            "iterations": generations,
        }

    def _tournament_select(self, scored: list, k: int = 3) -> list:
        candidates = [random.choice(scored) for _ in range(k)]
        candidates.sort(key=lambda x: x["makespan"])
        return candidates[0]["seq"]

    def _order_crossover(self, p1: list, p2: list) -> list:
        n = len(p1)
        if n <= 1:
            return list(p1)
        a, b = sorted((random.randrange(n), random.randrange(n)))
        segment = p1[a : b + 1]
        ids = {e["id"] for e in segment}
        rest = [e for e in p2 if e["id"] not in ids]
        return rest[:a] + segment + rest[a:]

    def _swap_mutate(self, seq: list) -> list:
        arr = list(seq)
        if len(arr) <= 1:
            return arr
        i = random.randrange(len(arr))
        j = random.randrange(len(arr))
        arr[i], arr[j] = arr[j], arr[i]
        return arr

    def exhaustive(self, essieux: list, postes: list, consistances: list, options: dict | None = None) -> dict:
        options = options or {}
        preloads = options.get("preloads") or {}
        max_len = 8  # Limite raisonnable sur serveur synchrone (8! = 40320)
        if len(essieux) > max_len:
            return self.neh(essieux, postes, consistances, preloads)

        best_makespan = float("inf")
        best_sequence = list(essieux)
        iterations = 0

        for perm in itertools.permutations(essieux):
            iterations += 1
            candidate = list(perm)
            m = self.evaluate(candidate, postes, consistances, preloads)
            if m < best_makespan:
                best_makespan = m
                best_sequence = candidate

        return {
            "sequence": best_sequence,
            "makespan": best_makespan,
            "iterations": iterations,
        }

    def _total_duree(self, consistance_id: str, consistances: list) -> int:
        c = next((item for item in consistances if item["id"] == consistance_id), None)
        if not c:
            return 0
        return sum(int(op.get("duree", 0)) for op in c.get("operations", []))


optimizer = Optimizer()
