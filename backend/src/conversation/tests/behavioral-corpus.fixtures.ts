/**
 * B3 (23/10): behavioral corpus of customer turns with the expected effect of
 * the productive decision path. Synthetic phrasing, written to vary wording,
 * typos, missing canonical verbs, negation, correction and third parties —
 * not copied from the recognizers' word lists.
 */
export type CorpusEffect =
  | 'GENERATE_WORKOUT'
  | 'UPDATE_WORKOUT'
  | 'READ_WORKOUT'
  | 'GENERATE_DIET'
  | 'READ_DIET'
  | 'GENERATE_BOTH'
  | 'NO_PLAN_EFFECT';

export interface EffectCase {
  readonly text: string;
  readonly effect: CorpusEffect;
  readonly tag: string;
}

const c = (tag: string, effect: CorpusEffect, texts: readonly string[]) =>
  texts.map((text) => ({ tag, effect, text }));

export const EFFECT_CORPUS: readonly EffectCase[] = [
  ...c('workout-canonical', 'GENERATE_WORKOUT', [
    'gere um treino',
    'gera um treino pra mim',
    'monta meu treino',
    'monte um treino de academia',
    'quero um treino novo',
    'preciso de um treino',
    'cria uma ficha de treino',
    'gere um plano de treino',
    'crie um plano de treino pra hipertrofia',
    'elabora um treino de crossfit pra mim',
    'quero um treino em casa',
    'preciso de um treino pra fazer em casa 3x na semana',
    'faz um treino de corrida pra mim',
    'monta um treino de 4 dias',
    'quero montar meu treino da semana',
  ]),
  ...c('workout-no-canonical-verb', 'GENERATE_WORKOUT', [
    'pode preparar minha ficha?',
    'bora montar meu treino',
    'me arruma um treino pra essa semana',
    'me passa um treino de academia',
    'consegue me fazer um treino?',
    'tem como você montar meu treino?',
    'quero começar a treinar, monta algo pra mim',
    'organiza um treino pra mim',
    'prepara meu treino de hoje em diante',
    'me ajuda com um treino novo?',
  ]),
  ...c('workout-typo', 'GENERATE_WORKOUT', [
    'gera um trino pra mim',
    'monta um treino pra mim pf',
    'qro um treino novo',
    'preciso d um treino 3x na semana',
    'gere um treino de academa',
    'mont meu treino',
    'gera um treino pra mim por favo',
    'crie um treinu de academia',
  ]),
  ...c('workout-read', 'READ_WORKOUT', [
    'manda o treino de novo',
    'qual meu treino de hoje?',
    'me mostra meu treino',
    'qual o treino de amanhã?',
    'o que eu treino hoje?',
    'me manda minha ficha',
    'repete o treino',
    'qual é o treino de quarta?',
    'cadê meu treino?',
    'quero ver meu treino',
    'me lembra o treino de hoje',
    'manda meu treino atual',
  ]),
  ...c('workout-refusal', 'NO_PLAN_EFFECT', [
    'não quero treino agora',
    'não precisa montar treino',
    'não gere nada por enquanto',
    'ainda não quero um treino novo',
    'não monte outro plano de treino',
    'não quero mudar meu treino',
    'nem precisa gerar treino',
    'não, não quero treino',
    'gere um treino. não, pensando bem, não gere nada',
    'não faz treino novo não',
  ]),
  ...c('workout-update', 'UPDATE_WORKOUT', [
    'troca o treino de quarta',
    'substitui o agachamento por outro exercício',
    'muda o treino de sexta',
    'tira a corrida do meu treino',
    'pode trocar o leg press?',
    'ajusta meu treino pra 3 dias',
    'altera o treino de segunda',
    'quero trocar o supino',
  ]),
  ...c('diet-generate', 'GENERATE_DIET', [
    'monta uma dieta pra mim',
    'quero um plano alimentar',
    'preciso de uma dieta',
    'cria um cardápio pra emagrecer',
    'gere uma dieta de 2000 calorias',
    'me faz um plano alimentar',
  ]),
  ...c('diet-read', 'READ_DIET', [
    'qual minha dieta?',
    'me manda minha dieta de novo',
    'qual é meu plano alimentar?',
    'me mostra meu cardápio',
  ]),
  ...c('meal-report', 'NO_PLAN_EFFECT', [
    'comi arroz e frango no almoço',
    'almocei tapioca',
    'tomei café com pão e ovo',
    'jantei uma salada',
    'bebi 2 litros de água hoje',
    'comi um x-tudo, foi mal',
    'hoje só tomei um café',
    'lanchei uma fruta',
    'acabei de almoçar',
    'já jantei',
  ]),
  ...c('combined', 'GENERATE_BOTH', [
    'monta treino e dieta pra mim',
    'quero um plano de treino e um plano alimentar',
  ]),
  ...c('workout-polite-and-varied', 'GENERATE_WORKOUT', [
    'poderia montar um treino pra mim?',
    'você pode criar minha ficha de academia?',
    'consegue gerar um treino de crossfit?',
    'me manda um treino novo',
    'me passa uma ficha de musculação',
    'bola um treino pra mim',
    'faz uma ficha pra mim de 3 dias',
    'refaz meu treino',
    'programa um treino de corrida pra mim',
    'planeja meu treino da semana',
    'e aí, monta meu treino?',
    'monta um treino de quatro dias por semana',
  ]),
  ...c('workout-read-varied', 'READ_WORKOUT', [
    'me passa o treino de hoje',
    'mostra a ficha de novo',
    'envia meu treino',
    'qual é o meu treino?',
    'cadê a ficha?',
    'me manda o treino de amanhã',
    'qual foi meu treino de ontem?',
    'me mostra o treino de ontem',
  ]),
  ...c('workout-update-varied', 'UPDATE_WORKOUT', [
    'tira o supino da ficha',
    'coloca mais um dia no meu treino',
    'pode mudar o treino de terça?',
    'remove a corrida do treino',
    'troca o leg press por agachamento',
    'adapta o treino pra fazer em casa',
  ]),
  ...c('report-or-narrative', 'NO_PLAN_EFFECT', [
    'fiz o treino hoje',
    'fiz o treino de ontem',
    'terminei o treino de perna',
    'montei meu treino ontem com meu personal',
    'troquei o supino porque doía o ombro',
    'mandei o treino pro meu amigo',
    'minha esposa monta o treino dela sozinha',
    'ela faz o treino de manhã',
    'o treino de hoje foi pesado',
    'comi tudo da dieta hoje',
    'segui o cardápio certinho',
    'o treino está ótimo',
    'gostei da ficha',
  ]),
  ...c('guidance-question', 'NO_PLAN_EFFECT', [
    'posso trocar arroz por batata?',
    'como monto um treino sozinho?',
    'trocar o pão por tapioca faz diferença?',
    'por que meu treino tem tanto agachamento?',
    'quantas vezes devo treinar por semana?',
    'posso fazer o treino de manhã?',
    'é bom treinar em jejum?',
    'quanto tempo deve durar o treino?',
  ]),
  ...c('small-talk', 'NO_PLAN_EFFECT', [
    'bom dia',
    'obrigado!',
    'valeu, ficou ótimo',
    'tudo bem?',
    'hoje estou cansado',
    'ok',
  ]),
];

export interface ThirdPartyCase {
  readonly text: string;
  readonly thirdParty: boolean;
}
export const THIRD_PARTY_CORPUS: readonly ThirdPartyCase[] = [
  { text: 'monta um treino pro meu filho', thirdParty: true },
  { text: 'gere um treino de 5 dias pro meu filho', thirdParty: true },
  { text: 'faz uma ficha pra minha esposa', thirdParty: true },
  { text: 'cria um treino pra minha mãe', thirdParty: true },
  { text: 'um treino pra ela por favor', thirdParty: true },
  { text: 'monta uma dieta pro meu marido', thirdParty: true },
  { text: 'prepara um treino para o meu irmão', thirdParty: true },
  { text: 'monta meu treino, minha esposa vai junto', thirdParty: false },
  { text: 'gere um treino pra mim', thirdParty: false },
  { text: 'monta um treino pra mim e pra minha esposa', thirdParty: false },
  { text: 'meu treino de perna ficou pesado', thirdParty: false },
  { text: 'ajusta a ficha para o meu treino de perna', thirdParty: false },
];

/** Profile answers given right after a profile question (short, contextual). */
export interface ProfileAnswerCase {
  readonly field: string;
  readonly text: string;
  readonly value: unknown;
}
export const PROFILE_ANSWER_CORPUS: readonly ProfileAnswerCase[] = [
  { field: 'WEEKLY_FREQUENCY', text: 'três', value: 3 },
  { field: 'WEEKLY_FREQUENCY', text: 'umas 4', value: 4 },
  { field: 'WEEKLY_FREQUENCY', text: 'cinco vezes', value: 5 },
  { field: 'WEEKLY_FREQUENCY', text: '2 vezes na semana', value: 2 },
  { field: 'WEEKLY_FREQUENCY', text: 'consigo treinar 3 dias', value: 3 },
  { field: 'WEEKLY_FREQUENCY', text: 'acho que 4x', value: 4 },
  { field: 'WEEKLY_FREQUENCY', text: 'seis dias por semana', value: 6 },
  { field: 'WEEKLY_FREQUENCY', text: '3 não, 4', value: 4 },
  { field: 'SESSION_DURATION_MINUTES', text: '50 minutos', value: 50 },
  { field: 'SESSION_DURATION_MINUTES', text: 'uns quarenta minutos', value: 40 },
  { field: 'SESSION_DURATION_MINUTES', text: '1 hora', value: 60 },
  { field: 'SESSION_DURATION_MINUTES', text: 'meia hora no máximo', value: 30 },
  { field: 'SESSION_DURATION_MINUTES', text: '90 min', value: 90 },
  { field: 'SESSION_DURATION_MINUTES', text: 'duas horas', value: 120 },
  { field: 'TRAINING_EXPERIENCE', text: 'iniciante', value: 'BEGINNER' },
  { field: 'TRAINING_EXPERIENCE', text: 'to começando agora', value: 'BEGINNER' },
  { field: 'TRAINING_EXPERIENCE', text: 'treino há 5 anos, sou avançado', value: 'ADVANCED' },
  { field: 'TRAINING_EXPERIENCE', text: 'intermediario', value: 'INTERMEDIATE' },
  { field: 'TRAINING_EXPERIENCE', text: 'nunca fiz academia', value: 'BEGINNER' },
  { field: 'TRAINING_EXPERIENCE', text: 'sou avancado', value: 'ADVANCED' },
  { field: 'TRAINING_ENVIRONMENT', text: 'academia', value: 'FULL_GYM' },
  { field: 'TRAINING_ENVIRONMENT', text: 'em casa', value: 'HOME' },
  { field: 'TRAINING_ENVIRONMENT', text: 'na academia do prédio', value: 'LIMITED_GYM' },
  { field: 'TRAINING_ENVIRONMENT', text: 'treino em casa mesmo', value: 'HOME' },
  { field: 'TRAINING_ENVIRONMENT', text: 'num box de crossfit', value: 'CROSSFIT_BOX' },
  { field: 'TRAINING_ENVIRONMENT', text: 'não, em casa', value: 'HOME' },
  { field: 'TRAINING_ENVIRONMENT', text: 'na rua', value: 'ROAD' },
  { field: 'TRAINING_TIME', text: 'de manhã cedo, umas 6h', value: '06:00' },
  { field: 'TRAINING_TIME', text: '20h', value: '20:00' },
  { field: 'TRAINING_TIME', text: 'oito da noite', value: '20:00' },
  { field: 'TRAINING_TIME', text: '17:30', value: '17:30' },
  { field: 'TRAINING_TIME', text: 'às 5 da tarde', value: '17:00' },
  { field: 'AVAILABLE_TRAINING_DAYS', text: 'terça e quinta', value: ['TUESDAY', 'THURSDAY'] },
  { field: 'AVAILABLE_TRAINING_DAYS', text: 'seg, qua e sex', value: ['MONDAY', 'WEDNESDAY', 'FRIDAY'] },
  { field: 'AVAILABLE_TRAINING_DAYS', text: 'de segunda a quinta', value: ['MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY'] },
  { field: 'AVAILABLE_TRAINING_DAYS', text: 'sábado e domingo', value: ['SATURDAY', 'SUNDAY'] },
  { field: 'AVAILABLE_TRAINING_DAYS', text: 'todos menos sábado', value: ['MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SUNDAY'] },
  { field: 'AVAILABLE_EQUIPMENT', text: 'halteres', value: ['DUMBBELL'] },
  { field: 'AVAILABLE_EQUIPMENT', text: 'tenho um elástico e um par de halteres', value: ['DUMBBELL', 'RESISTANCE_BAND'] },
  { field: 'AVAILABLE_EQUIPMENT', text: 'só um banco', value: ['BENCH'] },
];

/** Profile answers that must NOT become a value (ask again instead). */
export const PROFILE_NON_ANSWER_CORPUS: readonly { field: string; text: string }[] = [
  { field: 'WEEKLY_FREQUENCY', text: 'não sei ainda' },
  { field: 'WEEKLY_FREQUENCY', text: 'depende da semana' },
  { field: 'SESSION_DURATION_MINUTES', text: 'não sei' },
  { field: 'TRAINING_EXPERIENCE', text: 'não sou iniciante' },
  { field: 'TRAINING_ENVIRONMENT', text: 'não na academia' },
  { field: 'TRAINING_TIME', text: 'quando der' },
  { field: 'AVAILABLE_TRAINING_DAYS', text: 'não posso sexta' },
  { field: 'AVAILABLE_EQUIPMENT', text: 'não tenho barra' },
];

/** Facts embedded in the initial request: only the customer's own, affirmed values. */
export interface EmbeddedFactCase {
  readonly text: string;
  readonly environment?: string;
  readonly weeklyFrequency?: number | null;
}
export const EMBEDDED_FACT_CORPUS: readonly EmbeddedFactCase[] = [
  { text: 'monta um treino de academia 4x na semana', environment: 'FULL_GYM', weeklyFrequency: 4 },
  { text: 'quero treinar em casa 3 vezes', environment: 'HOME', weeklyFrequency: 3 },
  { text: 'gere um treino de 5 dias na academia', environment: 'FULL_GYM', weeklyFrequency: 5 },
  { text: 'preciso de um treino pra casa, três vezes por semana', environment: 'HOME', weeklyFrequency: 3 },
  { text: 'treino em casa, não na academia', environment: 'HOME' },
  { text: 'não treino em casa, vou na academia', environment: 'FULL_GYM' },
  { text: 'sem academia, só em casa', environment: 'HOME' },
  { text: 'academia, aliás, em casa', environment: 'HOME' },
  { text: 'treino 3 vezes, não, na verdade 4', weeklyFrequency: 4 },
  { text: '3x por semana, ou melhor, 5x', weeklyFrequency: 5 },
  { text: 'minha esposa treina 3 vezes mas eu consigo 5', weeklyFrequency: null },
  { text: 'meu marido treina em casa; eu treino na academia 4x', environment: 'FULL_GYM', weeklyFrequency: 4 },
  { text: 'gere um treino de 5 dias pro meu filho', weeklyFrequency: null },
  { text: 'não quero treinar 6 vezes, só 3', weeklyFrequency: null },
  { text: 'gere um treino', weeklyFrequency: null },
  { text: 'monta um treino pra mim', weeklyFrequency: null },
  { text: 'preciso d um treino 3x', weeklyFrequency: 3 },
  { text: 'quero um treino de academia', environment: 'FULL_GYM' },
  { text: 'faz um treino em casa', environment: 'HOME' },
  { text: 'meu amigo treina na academia, eu treino em casa', environment: 'HOME' },
];
