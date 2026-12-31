import { activeConfig, ages, genders, personName, validateConfig, type Assignment, type Config } from './model.ts';

type Outcome =
  | { kind: 'ok'; options: string[]; score: number }
  | { kind: 'impossible' | 'limit'; message: string };

export function solve(config: Config, committed: Assignment = {}, next?: string, budget = 1_000_000): Outcome {
  const invalid = validateConfig(config);
  const impossible = (message: string): Outcome => ({ kind: 'impossible', message });
  if (invalid) return impossible(invalid);
  const { people, teams, rules } = activeConfig(config);
  // Dance couples balance genders in place of age groups.
  const groups: readonly string[] = config.dance ? genders : ages;
  const groupOf = (i: number) => config.dance ? people[i].gender : people[i].age;
  const balance = config.dance ? 'prefer' : rules.age;
  const n = people.length;
  const k = teams.length;
  if (!n || !k) return impossible('Lege mindestens eine Person und ein Team an.');
  if (rules.age === 'required' && people.some(p => !p.age)) return impossible('Für zwingende Altersbalance brauchen alle Personen eine Alterskategorie.');
  const adultCount = people.filter(p => p.age === 'Erwachsener').length;
  if (rules.adult === 'required' && adultCount < k && people.some(p => !p.age)) {
    return impossible('Trage zuerst alle Alterskategorien ein, damit die Erwachsenenregel geprüft werden kann.');
  }

  const teamIndex = new Map(teams.map((t, i) => [t.id, i]));
  const personIndex = new Map(people.map((p, i) => [p.id, i]));
  if (next !== undefined && !personIndex.has(next)) return impossible('Die ausgewählte Person ist unbekannt.');
  const min = rules.size === 'required' ? Math.floor(n / k) : 0;
  const caps = teams.map(t => Math.min(t.max ?? n, rules.size === 'required' ? Math.ceil(n / k) : n));
  if (caps.reduce((a, b) => a + b, 0) < n || caps.some(cap => cap < min)) return impossible('Die Teamkapazitäten reichen für diese Gruppengrößen nicht aus.');

  const parent = people.map((_, i) => i);
  function root(i: number): number {
    while (parent[i] !== i) {
      parent[i] = parent[parent[i]];
      i = parent[i];
    }
    return i;
  }
  for (const rule of rules.pairs) {
    if (rule.b && rule.mode === 'required' && rule.kind === 'together') parent[root(personIndex.get(rule.a)!)] = root(personIndex.get(rule.b)!);
  }
  const components: number[][] = [];
  const componentMap = new Map<number, number>();
  const belongs = parent.map((_, i) => {
    const key = root(i);
    if (!componentMap.has(key)) {
      componentMap.set(key, components.length);
      components.push([]);
    }
    const group = componentMap.get(key)!;
    components[group].push(i);
    return group;
  });
  if (config.dance && components.some(members => members.length > 2)) return impossible('Ein Tanzpaar besteht aus zwei Personen. Entferne Zusammen-Regeln, die mehr als zwei Personen verbinden.');
  const forPerson = (id: string) => belongs[personIndex.get(id)!];
  const apart = components.map(() => new Set<number>());
  const preference = components.map(() => new Map<number, { together: number; apart: number }>());
  const pins = components.map(() => new Set<number>());
  const preferredPins = components.map(() => new Map<number, number>());
  for (const [id, team] of Object.entries(committed)) {
    if (!personIndex.has(id) || !teamIndex.has(team)) return impossible('Der Spielstand enthält eine unbekannte Person oder ein unbekanntes Team.');
    pins[forPerson(id)].add(teamIndex.get(team)!);
  }
  for (const pin of rules.pins) {
    const c = forPerson(pin.person);
    const t = teamIndex.get(pin.team)!;
    if (pin.mode === 'required') pins[c].add(t);
    else preferredPins[c].set(t, (preferredPins[c].get(t) ?? 0) + 1);
  }
  if (pins.some(set => set.size > 1)) return impossible('Personen, die zusammenbleiben müssen, haben widersprüchliche feste Teams.');
  let constant = 0;
  function pair(a: number, b: number, kind: 'together' | 'apart', required: boolean) {
    if (required) {
      apart[a].add(b);
      apart[b].add(a);
    } else if (a !== b) {
      const entry = preference[a].get(b) ?? { together: 0, apart: 0 };
      entry[kind]++;
      preference[a].set(b, entry);
      preference[b].set(a, entry);
    } else if (kind === 'apart') constant++;
  }
  for (const rule of rules.pairs) {
    if (!rule.b || (rule.mode === 'required' && rule.kind === 'together')) continue;
    pair(forPerson(rule.a), forPerson(rule.b), rule.kind, rule.mode === 'required');
  }
  if (rules.family !== 'off') {
    const families = new Map<string, number[]>();
    people.forEach((p, i) => {
      const name = p.family.trim().normalize('NFC').toLocaleLowerCase('de');
      if (!name) return;
      const family = families.get(name) ?? [];
      for (const member of family) pair(belongs[i], belongs[member], 'apart', rules.family === 'required');
      family.push(i);
      families.set(name, family);
    });
  }
  const conflict = apart.findIndex((list, i) => list.has(i));
  if (conflict >= 0) return impossible('Eine Zusammen- und Trennregel widersprechen sich bei ' + personName(people[components[conflict][0]]) + '.');

  const counts = components.map(members => groups.map(group => members.filter(i => groupOf(i) === group).length));
  const totals = groups.map((_, a) => counts.reduce((sum, row) => sum + row[a], 0));
  const ageMax = totals.map(total => balance === 'required' ? Math.ceil(total / k) : n);
  const ageMin = totals.map(total => balance === 'required' ? Math.floor(total / k) : 0);
  const adultRequired = rules.adult === 'required' && adultCount >= k;
  if (adultRequired) ageMin[2] = Math.max(1, ageMin[2]);
  const selected = next === undefined ? -1 : forPerson(next);
  // People without any individual rule are interchangeable; relax() distributes them exactly.
  const free = (c: number) => c !== selected && components[c].length === 1 && !pins[c].size && !apart[c].size && !preference[c].size && !preferredPins[c].size;
  const order = components.map((_, c) => c).filter(c => !free(c)).sort((a, b) =>
    Number(b === selected) - Number(a === selected) || pins[b].size - pins[a].size || apart[b].size - apart[a].size ||
    components[b].length - components[a].length || preference[b].size - preference[a].size || (counts[b][2] ?? 0) - (counts[a][2] ?? 0));
  const open = groups.length;
  const kinds = (c: number) => [...counts[c], components[c].length - counts[c].reduce((x, y) => x + y, 0)];
  const left = [components.map((_, c) => c).filter(free).reduce((sum, c) => sum.map((v, a) => v + kinds(c)[a]), Array<number>(open + 1).fill(0))];
  for (const c of [...order].reverse()) left.unshift(left[0].map((v, a) => v + kinds(c)[a]));

  const loads = teams.map(() => 0);
  const ageLoads = groups.map(() => teams.map(() => 0));
  const assigned = components.map(() => -1);
  const pinTotals = preferredPins.map(entries => [...entries.values()].reduce((sum, count) => sum + count, 0));
  const sizeWeight = n * 2 + 1;
  let visited = 0;
  let limited = false;

  const must = 1e9;
  const sizeStep = (load: number) => (rules.size === 'prefer' ? sizeWeight * (2 * load + 1) : 0) - (load < min ? must : 0);
  const ageStep = (a: number, load: number) => a === open ? 0 : (balance === 'prefer' ? 2 * load + 1 : 0) -
    (load < ageMin[a] ? must : 0) - (a === 2 && !load && rules.adult !== 'off' && !adultRequired ? 4 : 0);

  // Min-cost flow (age -> team -> size) for everyone left. Ignores blocks and pair rules, so it is a
  // lower bound while ruled people remain and the exact optimum once only interchangeable people do.
  function relax(remaining: number[]) {
    const size = loads.slice();
    const age = [...ageLoads.map(row => row.slice()), teams.map(() => 0)];
    const flow = age.map(() => teams.map(() => 0));
    for (let source = 0; source <= open; source++) for (let unit = 0; unit < remaining[source]; unit++) {
      const toAge = Array<number>(open + 1).fill(Infinity);
      const toTeam = teams.map(() => Infinity);
      const ageFrom = Array<number>(open + 1).fill(-1);
      const teamFrom = teams.map(() => -1);
      toAge[source] = 0;
      for (let changed = true; changed;) {
        changed = false;
        for (let a = 0; a <= open; a++) for (let t = 0; t < k; t++) {
          if (a === open || age[a][t] < ageMax[a]) {
            const d = toAge[a] + ageStep(a, age[a][t]);
            if (d < toTeam[t]) { toTeam[t] = d; teamFrom[t] = a; changed = true; }
          }
          if (flow[a][t]) {
            const d = toTeam[t] - ageStep(a, age[a][t] - 1);
            if (d < toAge[a]) { toAge[a] = d; ageFrom[a] = t; changed = true; }
          }
        }
      }
      let end = -1;
      let best = Infinity;
      for (let t = 0; t < k; t++) if (size[t] < caps[t] && toTeam[t] + sizeStep(size[t]) < best) { end = t; best = toTeam[t] + sizeStep(size[t]); }
      if (end < 0) return Infinity;
      size[end]++;
      for (let t = end; ;) {
        const a = teamFrom[t];
        flow[a][t]++; age[a][t]++;
        if (a === source) break;
        t = ageFrom[a];
        flow[a][t]--; age[a][t]--;
      }
    }
    if (size.some(load => load < min) || ageMin.some((m, a) => age[a].some(load => load < m))) return Infinity;
    let cost = 0;
    if (rules.size === 'prefer') for (const load of size) cost += sizeWeight * load * load;
    if (balance === 'prefer') for (let a = 0; a < open; a++) for (const load of age[a]) cost += load * load;
    if (rules.adult !== 'off' && !adultRequired) cost += 4 * age[2].filter(load => !load).length;
    return cost;
  }

  function search(forced: number, cutoff = Infinity) {
    let best = Infinity;
    const place = (c: number, t: number, sign: number) => {
      assigned[c] = sign > 0 ? t : -1;
      loads[t] += sign * components[c].length;
      counts[c].forEach((count, a) => { ageLoads[a][t] += sign * count; });
    };
    const visit = (depth: number, cost: number, lower: number) => {
      if (++visited > budget) { limited = true; return; }
      if (lower >= best || lower > cutoff) return;
      if (depth === order.length) { best = lower; return; }
      const c = order[depth];
      const pin = [...pins[c]][0];
      if (c === selected && pin !== undefined && pin !== forced) return;
      const eligible = c === selected ? [forced] : pin !== undefined ? [pin] : loads.map((_, t) => t);
      const equivalent = new Set<number>();
      const children: { t: number; cost: number; lower: number }[] = [];
      for (const t of eligible) {
        if (loads[t] + components[c].length > caps[t] ||
            counts[c].some((count, a) => ageLoads[a][t] + count > ageMax[a]) ||
            [...apart[c]].some(other => assigned[other] === t)) continue;
        // Only interchange empty teams that cannot be distinguished by any named rule.
        const symmetric = c !== selected && pin === undefined && loads[t] === 0 && t !== forced &&
          !pins.some(set => set.has(t)) && !preferredPins.some(map => map.has(t));
        if (symmetric && equivalent.has(caps[t])) continue;
        if (symmetric) equivalent.add(caps[t]);
        let next = cost + pinTotals[c] - (preferredPins[c].get(t) ?? 0);
        for (const [other, edge] of preference[c]) {
          if (assigned[other] >= 0) next += assigned[other] === t ? edge.apart : edge.together;
        }
        place(c, t, 1);
        children.push({ t, cost: next, lower: eligible.length === 1 && depth + 1 < order.length ? lower : next + relax(left[depth + 1]) });
        place(c, t, -1);
      }
      children.sort((x, y) => x.lower - y.lower);
      for (const child of children) {
        if (!Number.isFinite(child.lower)) break;
        place(c, child.t, 1);
        visit(depth + 1, child.cost, child.lower);
        place(c, child.t, -1);
        if (limited || best === lower) break;
      }
    };
    visit(0, constant, constant + relax(left[0]));
    return best;
  }

  let optimum = Infinity;
  let options: string[] = [];
  const candidates = selected < 0 ? [-1] : teams.map((_, t) => t);
  for (const t of candidates) {
    const score = search(t, optimum);
    if (limited) return { kind: 'limit', message: 'Das Suchlimit wurde erreicht. Für diese Kombination konnte die Auslosung nicht vollständig geprüft werden. Vereinfache die Regeln und prüfe erneut.' };
    if (!Number.isFinite(score)) continue;
    if (score < optimum) { optimum = score; options = []; }
    if (t >= 0) options.push(teams[t].id);
  }
  return Number.isFinite(optimum) ? { kind: 'ok', options, score: optimum } :
    impossible('Keine gültige Verteilung gefunden. Prüfe feste Teams, Trennregeln, Altersvorgaben und Teamkapazitäten.');
}
