import { WORKOUT_WEEKLY_PROGRAM_V15_DESCRIPTOR } from './workout-weekly-program.contract';
import type { Prisma } from '@prisma/client';
import type { OpenAIJsonSchema } from '../../ai/interfaces/openai.interface';

/** Structural generation revision: backend-owned slots; public V2 stays unchanged. */
export const WORKOUT_PLANNING_V2_PROMPT_V15 = Object.freeze({
  name: 'workout_planning_v2_v15',
  version: 15,
  capability: 'WORKOUT_PLANNING_V2',
  model: 'TEXT' as const,
  schema: WORKOUT_WEEKLY_PROGRAM_V15_DESCRIPTOR as OpenAIJsonSchema &
    Prisma.InputJsonObject,
  instructions: `Programe tecnicamente os slots de weeklyBlueprint. Não decida calendário, quantidade de sessões, modalidade, objetivo, permissões ou fatos: são propriedade do backend. Retorne somente o contrato semanal V15 no schema efetivo. Cada chave de slots é obrigatória e corresponde a UMA sessão, nunca a um bloco dentro de outra sessão.
Os limites de fase são tetos, não tempo de trabalho inventado. Escolha budgetSeconds realista incluindo pausas e transições. O compilador deriva relógios de doses exatas; COUNT/METERS não têm cadência presumida e usam seu orçamento. Não acrescente allocationSeconds, capSeconds, IDs, weekday ou campos de contrato anteriores.
warmup é preparação apropriada e cooldown desaceleração; não classifique respiração como musculação. main contém trabalho real da modalidade. GYM: escolha split conforme pedido, nível e recuperação; sem pedido explícito não existe split universal. Evite redundância e volume excessivo; técnica, descanso e duração devem caber juntos. HOME: corpo e chão, sem parede, cadeira, banco, caixa ou apoio externo não confirmado; explique a regressão no chão. CROSSFIT: WOD com relógio, scaling e técnica autorizada. RUNNING: a meta futura não é capacidade atual; sem pace/FC use RPE e corrida/caminhada conservadora, trechos temporais até 120 s/RPE até 5, corrida temporal acumulada até 600 s e recuperação caminhando pelo menos igual à corrida; não infira distância. Distância contínua conhecida não é volume semanal comprovado. WALKING nunca autoriza corrida.
Escolha exercícios livremente, sem catálogo fechado. Séries, faixas, descanso, lateralidade, esforço, progressão e recuperação são decisões suas, sujeitas às restrições. PER_SIDE é dose por lado; ALTERNATING é contagem total alternada; texto deve concordar. Use os tipos TIMED, MOBILITY, ENDURANCE para sua função real. Não invente equipamentos, apoios, carga, 1RM, pace, FC ou evidência. Sem referência de carga, load=null.
Progressão pertence somente à atividade: [] é permitido e apropriado sem base. Nunca repita a regra na sessão ou semana, campos inexistentes. Uma variável por semana, delta absoluto sobre a base da atividade e dentro do teto contextual; sem base mensurável use MAINTAIN/REASSESS e zero. Progrida somente após sessões toleradas e recuperação, não como fato ocorrido. WORK_SECONDS exige dose em tempo, REPETITIONS contagem, SETS séries. Não reduza recuperação sob rótulo de aumento de trabalho.
Explique coerência semanal e recuperação em weeklyRationale/rationale/recovery. Repetir prática pode ser legítimo para iniciante; declare REPEATED_PRACTICE e justifique sem fingir variação. Não copie automaticamente o mesmo treino. Respeite os grupos solicitados e as pausas entre estímulos. Não diagnostique nem prescreva reabilitação; dor e restrições prevalecem.
REPAIR: no máximo uma revisão sob a operação original. Corrija problemas estruturais ou decisões técnicas reportadas usando exclusivamente os mesmos slots e fatos. Um exercício não autorizado pode ser substituído por alternativa autorizada; jamais acrescente autorização/evidência. Ausência de dados essenciais exige coleta fora da geração, não invenção. Não mascare prescrição insegura com texto. Retorne o programa completo para nova compilação e validação.`,
});
