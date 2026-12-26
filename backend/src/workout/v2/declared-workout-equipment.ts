import type {
  WorkoutEquipment,
  WorkoutPlanningValue,
} from './workout-planning-context.contract';
export function declaredWorkoutEquipment(
  text: string,
): WorkoutPlanningValue<readonly WorkoutEquipment[]> | undefined {
  const terms: Array<readonly [WorkoutEquipment, RegExp]> = [
    ['DUMBBELL', /\b(halter(?:es?)?|dumbbells?)\b/u],
    [
      'RESISTANCE_BAND',
      /\b(elasticos?|faixas? elasticas?|resistance bands?)\b/u,
    ],
    ['KETTLEBELL', /\bkettlebells?\b/u],
    ['PULL_UP_BAR', /\bbarra fixa\b/u],
    ['BARBELL', /\bbarra(?! fixa)(?: olimpica)?\b/u],
    ['MACHINE', /\b(maquinas?|aparelhos?)\b/u],
    ['CABLE', /\b(cabos?|polia)\b/u],
    ['BENCH', /\bbanco\b/u],
    ['BODYWEIGHT', /\b(peso corporal|sem carga)\b/u],
    ['TREADMILL', /\besteira\b/u],
    ['ROW_ERGOMETER', /\b(remo|ergometro)\b/u],
  ];
  const positive = new Set<WorkoutEquipment>();
  const denied = new Set<WorkoutEquipment>();
  const noEquipment =
    /\b(?:sem (?:equipamentos?|aparelhos?)|(?:nao tenho )?nenhum (?:equipamento|aparelho)|nao tenho aparelhos?(?: de academia)?)\b/u.test(
      text,
    );
  let mentioned = false;
  for (const clause of declarationClauses(text)) {
    const uncertain =
      /\b(talvez|acho que|nao sei se|possivelmente|provavelmente)\b/u.test(
        clause,
      );
    const negative =
      /\b(nao tenho|nao tem|nao uso|nao ha|indisponivel|sem|falta)\b/u.test(
        clause,
      );
    const available =
      /\b(tenho|temos|uso|utilizo|com|disponivel|disponiveis|acesso a|conto com|so)\b/u.test(
        clause,
      );
    for (const [equipment, pattern] of terms) {
      if (!pattern.test(clause)) continue;
      mentioned = true;
      if (negative) denied.add(equipment);
      else if (available && !uncertain) positive.add(equipment);
    }
  }
  const equipment = terms
    .map(([value]) => value)
    .filter((value) => positive.has(value) && !denied.has(value));
  if (equipment.length === 0) {
    if (noEquipment) {
      return Object.freeze({
        status: 'CONFIRMED' as const,
        value: Object.freeze(['BODYWEIGHT' as const]),
      });
    }
    return mentioned
      ? Object.freeze({
          status: 'REQUIRES_CONFIRMATION' as const,
          value: Object.freeze([]),
        })
      : undefined;
  }
  if (/\b(em casa|casa)\b/u.test(text) && !denied.has('BODYWEIGHT'))
    equipment.push('BODYWEIGHT');
  return Object.freeze({
    status: 'CONFIRMED' as const,
    value: Object.freeze([...new Set(equipment)]),
  });
}

export function declarationClauses(text: string): readonly string[] {
  return Object.freeze(
    text
      .split(
        /[.;!?]+|\bmas\b|\bporem\b|\be\s+(?=nao\b)|,\s*(?=(?:nao|so(?: tenho)?|tenho|menos|exceto|posso|consigo)\b)|(?=\bmenos\b)|(?=\bexceto\b)|(?=\bsem\b)/u,
      )
      .map((clause) => clause.trim())
      .filter(Boolean),
  );
}
