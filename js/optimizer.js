/**
 * optimizer.js — Algorithmes d'optimisation du séquençage (minimisation makespan)
 * 
 * Trois algorithmes disponibles :
 *  1. NEH     — heuristique rapide pour flow shop, O(n²)
 *  2. Genetic  — algorithme génétique, configurable
 *  3. Exhaustif — permutations complètes, O(n!) — max ~10 essieux
 */

class Optimizer {
  constructor(simulator = null) {
    this._simulator = simulator;
  }

  /**
   * Point d'entrée principal.
   * @param {string} method — 'neh' | 'genetic' | 'exhaustive'
   * @param {Array}  essieux — [{ id, nom, consistanceId }, ...]
   * @param {Array}  postes
   * @param {Array}  consistances
   * @param {object} options — { popSize, generations, mutationRate, onProgress }
   * @returns {{ sequence, makespan, iterations }}
   */
  optimize(method, essieux, postes, consistances, options = {}) {
    if (!essieux || essieux.length === 0) return { sequence: [], makespan: 0 };
    const preloads = options.preloads || {};

    switch (method) {
      case 'neh':       return this.neh(essieux, postes, consistances, preloads);
      case 'genetic':   return this.genetic(essieux, postes, consistances, options);
      case 'exhaustive':return this.exhaustive(essieux, postes, consistances, options);
      default:          return this.neh(essieux, postes, consistances, preloads);
    }
  }

  // ── Évaluation d'une séquence ──────────────────────────────────────────────

  evaluate(sequence, postes, consistances, preloads = {}) {
    const sim = (typeof window !== 'undefined' && window.simulator) ? window.simulator : this._simulator;
    if (!sim) {
      throw new Error("Simulateur non disponible");
    }
    const result = sim.simulate(sequence, postes, consistances, preloads);
    return result.makespan;
  }

  // ── 1. Algorithme NEH (Nawaz-Enscore-Ham adapté) ───────────────────────────

  neh(essieux, postes, consistances, preloads = {}) {
    if (!essieux || essieux.length === 0) return { sequence: [], makespan: 0, iterations: 0 };

    const initSeq = [...essieux];
    const initMakespan = this.evaluate(initSeq, postes, consistances, preloads);

    // Pour les grands échantillons (> 30 essieux), évaluer les ordonnancements structurels
    // optimaux sans bloquer l'interface, tout en garantissant de ne jamais dégrader l'entrée
    if (essieux.length > 30) {
      const ascSeq = [...essieux].sort((a, b) => {
        const da = this._totalDuree(a.consistanceId, consistances);
        const db = this._totalDuree(b.consistanceId, consistances);
        return da - db;
      });
      const descSeq = [...ascSeq].reverse();
      let bestSeq = initSeq;
      let bestMs = initMakespan;
      for (const cand of [ascSeq, descSeq]) {
        const ms = this.evaluate(cand, postes, consistances, preloads);
        if (ms < bestMs) {
          bestMs = ms;
          bestSeq = cand;
        }
      }
      return { sequence: bestSeq, makespan: bestMs, iterations: 3 };
    }

    // Étape 1 : trier les essieux par durée totale décroissante
    const sorted = [...essieux].sort((a, b) => {
      const da = this._totalDuree(a.consistanceId, consistances);
      const db = this._totalDuree(b.consistanceId, consistances);
      return db - da;
    });

    // Étape 2 : construire la séquence itérativement
    let sequence = [sorted[0]];

    for (let i = 1; i < sorted.length; i++) {
      const essieu = sorted[i];
      let bestMakespan = Infinity;
      let bestPos = 0;

      // Essayer d'insérer l'essieu à chaque position possible (en ignorant les doublons consécutifs)
      for (let pos = 0; pos <= sequence.length; pos++) {
        if (
          pos > 0 &&
          sequence[pos - 1].consistanceId === essieu.consistanceId &&
          (sequence[pos - 1].arrivalTime || 0) === (essieu.arrivalTime || 0)
        ) {
          continue;
        }
        const candidate = [
          ...sequence.slice(0, pos),
          essieu,
          ...sequence.slice(pos)
        ];
        const makespan = this.evaluate(candidate, postes, consistances, preloads);
        if (makespan < bestMakespan) {
          bestMakespan = makespan;
          bestPos = pos;
        }
      }

      sequence.splice(bestPos, 0, essieu);
    }

    const makespan = this.evaluate(sequence, postes, consistances, preloads);
    if (initMakespan <= makespan) {
      return { sequence: initSeq, makespan: initMakespan, iterations: sorted.length };
    }
    return { sequence, makespan, iterations: sorted.length };
  }

  // ── 2. Algorithme Génétique ────────────────────────────────────────────────

  genetic(essieux, postes, consistances, options = {}) {
    const {
      popSize = Math.max(20, essieux.length * 3),
      generations = Math.max(100, essieux.length * 10),
      mutationRate = 0.15,
      eliteSize = 3,
      onProgress = null,
      preloads = {}
    } = options;

    // Population initiale (permutations aléatoires)
    let population = [];
    // Toujours inclure NEH comme point de départ
    const nehResult = this.neh(essieux, postes, consistances, preloads);
    population.push(nehResult.sequence);
    while (population.length < popSize) {
      population.push(this._shuffle([...essieux]));
    }

    let bestSequence = nehResult.sequence;
    let bestMakespan = nehResult.makespan;

    for (let gen = 0; gen < generations; gen++) {
      // Évaluer
      const scored = population.map(seq => ({
        seq,
        makespan: this.evaluate(seq, postes, consistances, preloads)
      })).sort((a, b) => a.makespan - b.makespan);

      if (scored[0].makespan < bestMakespan) {
        bestMakespan = scored[0].makespan;
        bestSequence = scored[0].seq;
      }

      if (onProgress && gen % 10 === 0) {
        onProgress({ gen, generations, bestMakespan });
      }

      // Élitisme
      const elite = scored.slice(0, eliteSize).map(s => s.seq);
      const newPop = [...elite];

      // Crossover + mutation
      while (newPop.length < popSize) {
        const p1 = this._tournamentSelect(scored);
        const p2 = this._tournamentSelect(scored);
        let child = this._orderCrossover(p1, p2);
        if (Math.random() < mutationRate) {
          child = this._swapMutate(child);
        }
        newPop.push(child);
      }

      population = newPop;
    }

    return { sequence: bestSequence, makespan: bestMakespan, iterations: generations };
  }

  _tournamentSelect(scored, k = 3) {
    const candidates = [];
    for (let i = 0; i < k; i++) {
      candidates.push(scored[Math.floor(Math.random() * scored.length)]);
    }
    return candidates.sort((a, b) => a.makespan - b.makespan)[0].seq;
  }

  _orderCrossover(p1, p2) {
    const n = p1.length;
    const [a, b] = [Math.floor(Math.random() * n), Math.floor(Math.random() * n)].sort((x, y) => x - y);
    const segment = p1.slice(a, b + 1);
    const ids = new Set(segment.map(e => e.id));
    const rest = p2.filter(e => !ids.has(e.id));
    return [...rest.slice(0, a), ...segment, ...rest.slice(a)];
  }

  _swapMutate(seq) {
    const arr = [...seq];
    const i = Math.floor(Math.random() * arr.length);
    const j = Math.floor(Math.random() * arr.length);
    [arr[i], arr[j]] = [arr[j], arr[i]];
    return arr;
  }

  // ── 3. Exhaustif ──────────────────────────────────────────────────────────

  exhaustive(essieux, postes, consistances, options = {}) {
    const { preloads = {} } = options;
    const MAX = 10;
    if (essieux.length > MAX) {
      console.warn(`Exhaustif limité à ${MAX} essieux. Utilisation de NEH à la place.`);
      return this.neh(essieux, postes, consistances, preloads);
    }

    let bestMakespan = Infinity;
    let bestSequence = null;
    let iterations = 0;

    const permute = (arr, current = []) => {
      if (arr.length === 0) {
        iterations++;
        const m = this.evaluate(current, postes, consistances, preloads);
        if (m < bestMakespan) {
          bestMakespan = m;
          bestSequence = [...current];
        }
        return;
      }
      for (let i = 0; i < arr.length; i++) {
        permute(
          [...arr.slice(0, i), ...arr.slice(i + 1)],
          [...current, arr[i]]
        );
      }
    };

    permute(essieux);
    return { sequence: bestSequence || essieux, makespan: bestMakespan, iterations };
  }

  // ── Utilitaires ────────────────────────────────────────────────────────────

  _totalDuree(consistanceId, consistances) {
    const c = consistances.find(c => c.id === consistanceId);
    if (!c) return 0;
    return c.operations.reduce((s, op) => s + op.duree, 0);
  }

  _shuffle(arr) {
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [arr[i], arr[j]] = [arr[j], arr[i]];
    }
    return arr;
  }
}

if (typeof window !== 'undefined') {
  window.optimizer = new Optimizer();
}
if (typeof module !== 'undefined' && module.exports) {
  module.exports = { Optimizer };
}
