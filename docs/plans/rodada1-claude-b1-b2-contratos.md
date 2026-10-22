# Rodada 1 — Claude (B1/B2): contratos propostos e propriedade de arquivos

Base: `70fc5ac`. Estado: contratos e D1/D2/D3 APROVADOS pelo proprietário em 22/10; implementação local da rodada 1 (ver Status).
Nada publicado; nenhum dado de produção alterado; V15 GLOBAL não liberado.

## Achados que orientam B1/B2 (código lido em 22/10)

1. Autorização dupla: `workout/v2/workout-generation-authorization.policy.ts::isWorkoutEffectAuthorized` recebe a citação
   (`requestQuote`) da camada semântica (`ContinuationInterpretation.workoutEffect/workoutRequestQuote`), mas ainda exige
   `explicitPlanningIntent(request)` (operação/domínio/intenção por regras). Uma interpretação contextual correta é anulada
   se o verbo/substantivo não estiver no vocabulário ("pode preparar minha ficha?").
2. A camada semântica existente (`conversation-continuation-semantics.service.ts`, modelo) só roda em continuações;
   o pedido de entrada e a aquisição de perfil usam reconhecedores por regras
   (`profile-answer-recognizer.service.ts`, `productiveWorkoutProfileFacts`).
3. Modalidade: `automation/running-planning-gate.policy.ts` só confirma quando o perfil é RUNNING. Perfis
   academia/crossfit/casa seguem o perfil sem perguntar (contra a regra do proprietário).
4. Ordenação: `activation/onboarding-ingress-order.ts::assertOrderedTurn` bloqueia todo turno posterior quando um anterior
   está DEAD_LETTER (`ORDERING_HISTORICAL_DEAD_LETTER`, `ORDERING_DEAD_LETTER`). `event-bus/outbox.service.ts::markFailed`
   move para DEAD_LETTER sem encerrar o turno. A recuperação hoje é só administrativa (teste postgres
   "bounds orphan retries, exposes a dead letter and uses audited administrative recovery").
5. `QUESTION_ALREADY_ACTIVE` era silencioso (corrigido parcialmente em ec19e21 para ciclos ASKED simples).

## Contrato B1 — interpretação de turno (novo arquivo, aditivo)

`backend/src/conversation/contracts/turn-interpretation.contract.ts`

```ts
export const TURN_INTERPRETATION_VERSION = 'turn-interpretation:v1' as const;
export type InterpretationPolarity = 'AFFIRMED' | 'NEGATED' | 'UNCERTAIN';
export type InterpretationSubject = 'SELF' | 'THIRD_PARTY' | 'QUOTED' | 'HYPOTHETICAL';
/** Trecho literal da mensagem de origem; o backend recusa citação que não seja substring. */
export interface InterpretationEvidence { readonly messageId: string; readonly quote: string; }
export type InterpretedEffectKind =
  | 'GENERATE_WORKOUT' | 'UPDATE_WORKOUT' | 'READ_WORKOUT'
  | 'GENERATE_DIET' | 'UPDATE_DIET' | 'READ_DIET' | 'NONE';
export interface InterpretedEffect {
  readonly kind: InterpretedEffectKind;
  readonly modality: WorkoutModality | 'UNSPECIFIED';   // UNSPECIFIED => perguntar
  readonly polarity: InterpretationPolarity;
  readonly subject: InterpretationSubject;
  readonly evidence: InterpretationEvidence;
}
export interface InterpretedFact {
  readonly field: CoachProfileAcquisitionField;
  readonly value: RecognizedProfileValue | null;          // null = negativa/ausência explícita sem valor
  readonly polarity: InterpretationPolarity;
  readonly subject: InterpretationSubject;
  readonly kind: 'STATED' | 'CORRECTION' | 'ANSWER_TO_PENDING';
  readonly evidence: InterpretationEvidence;
}
export interface TurnInterpretation {
  readonly version: typeof TURN_INTERPRETATION_VERSION;
  readonly messageId: string;
  readonly source: 'MODEL' | 'DETERMINISTIC';
  readonly effect: InterpretedEffect | null;
  readonly facts: readonly InterpretedFact[];
  readonly pendingQuestion: { readonly cycleId: string } | null; // só o ciclo ativo desta conversa
  readonly ambiguity: { readonly field: CoachProfileAcquisitionField | null; readonly question: string } | null;
}
```

Validação no backend (função pura, B1): `authorizeInterpretedEffect(interpretation, message, ownership)`:
citação ⊂ mensagem, mesmo messageId/conversa/usuário, `polarity=AFFIRMED`, `subject=SELF`, efeito permitido.
Aprovado assim, NÃO se exige de novo `explicitPlanningIntent`. Negado, terceiro, citado ou hipotético nunca autoriza.
Fatos de saúde/alergia/limitação com `UNCERTAIN`, `THIRD_PARTY` ou remoção nunca viram CONFIRMED (continuam pedindo confirmação).
Confiança do modelo não substitui evidência. `WorkoutEffectAuthorization` atual vira adaptador desta saída (compatível).

## Contrato B2 — estado de execução do turno (aditivo, sem migration)

```ts
export type TurnPhase = 'ADMITTED' | 'ACKNOWLEDGED' | 'IN_PROGRESS' | 'COMPLETED' | 'TERMINAL_FAILURE';
export interface TurnExecutionState {
  readonly requestMessageId: string;      // identidade do pedido
  readonly phase: TurnPhase;
  readonly attempt: number;
  readonly version: number;               // versão do gerador/prompt quando houver
  readonly deadlineAt: string | null;
  readonly failureCode: string | null;    // código, nunca texto do cliente
  readonly acknowledgementKey: string;    // `ack:<requestMessageId>` (idempotente)
  readonly completionKey: string;         // `done:<requestMessageId>` (idempotente, distinta)
}
```
Persistência inicial em estruturas existentes (outbox/coachMessage context/eventos de sistema). Migration só se demonstrada a necessidade.

## Decisões que mudam comportamento intencional (precisam de OK do proprietário)

D1. Ordenação: um turno que vira DEAD_LETTER é ENCERRADO automaticamente na mesma transação (`turnProcessedAt` +
    evento de sistema auditado `ORDERED_TURN_TERMINATED` com código, sem conteúdo) e o cliente recebe uma resposta
    terminal curta ("Não consegui processar sua mensagem anterior. Pode me mandar de novo?"). Predecessor histórico
    DEAD_LETTER passa a ser terminal (não bloqueia). Predecessor ainda em retry (PENDING/FAILED) continua bloqueando.
    Reenfileirar manualmente um turno já encerrado passa a ser recusado (evita processar fora de ordem).
    Muda o teste postgres de recuperação administrativa.
D2. Modalidade: pedido de treino sem modalidade explícita pergunta a modalidade para QUALQUER perfil, citando a do perfil
    primeiro ("Seu perfil está como academia. Quer treino de academia? Se preferir: crossfit, corrida na rua ou treino em casa.").
    Uma vez por pedido (mesma trava de laço de ec19e21). Pedido explícito ("treino de academia") não pergunta.
D3. Autorização: interpretação validada por D-contrato acima dispensa o segundo filtro lexical.

## Propriedade de arquivos (rodada 1)

B1: `backend/src/context/profile-acquisition/**`, `backend/src/context/coach-adaptive-profile-collector*`,
`backend/src/conversation/contracts/turn-interpretation.contract.ts` (novo), `backend/src/conversation/understanding/**`,
`backend/src/workout/v2/workout-generation-authorization.policy.ts` (exceção), `backend/src/workout/v2/generate-workout-plan-v2-input.builder.ts` (exceção, só integração de fatos).
B2: `backend/src/activation/onboarding-ingress-order.ts`, `backend/src/event-bus/**`, `backend/src/workers/**`,
`backend/src/ai/ai-recovery.service.ts`, `backend/src/automation/**` (entrega, proativas, execução da conversa,
`running-planning-gate.policy.ts`).
Contratos compartilhados (módulos/injeção, ligação com IA em `backend/src/ai/`): só após combinar com o integrador.

## Limitações do ambiente

- Git deste worktree só roda no PowerShell do proprietário; commits por bloco são feitos lá, só com os arquivos do bloco.
- Testes postgres (ordenação) dependem do banco exclusivo de testes de A2; até lá rodam só testes unitários.


## Status da implementação (22/10, local, sem publicação)

| Item | Estado | Testes |
| --- | --- | --- |
| D1 ordenação (B2) | FEITO: dead letter de turno fecha `turnProcessedAt` na mesma transação (markFailed e lease esgotado no claimBatch), evento `ORDERED_TURN_TERMINATED`, aviso único ao cliente via scheduledMessage/AUTOMATION_TRIGGERED; histórico DEAD_LETTER não bloqueia; legado morto é encerrado e auditado em `assertOrderedTurn` (ramo sequenciado e não sequenciado). | unit: onboarding-ingress-order.spec (4), ordered-turn-termination.spec (6), outbox.service.spec (+2). postgres: 2 testes reescritos — rodar no banco de testes de A2. |
| D2 modalidade (B1) | FEITO: pedido sem modalidade confirma QUALQUER modalidade salva (`MODALITY_CONFIRMATION_<MOD>`; corrida mantém `RUNNING_MODALITY_CONFIRMATION`), uma vez por pedido; "sim" mantém a do perfil; modalidade dita por nome troca; texto de adiamento lista as 4 opções. | profile-modality-confirmation.spec (novo), rollout spec (+4 caminho completo captura→gravação→retomada), gate spec, planning-execution spec. |
| D3 autorização (B1) | FEITO: `WorkoutEffectAuthorization.interpreted` (só origem modelo) dispensa o classificador por vocabulário, mantendo citação literal, polaridade, veto de recusa e veto de terceiros (`isThirdPartyWorkoutRequest`); a retomada após pergunta de perfil lê o recibo durável `CONTINUATION_SEMANTIC_RECEIPT` do pedido original (`continuation-semantic-receipt.ts`). Spans montados por código continuam com a regra antiga. | continuation-semantic-receipt.spec (17), coach-planning-execution.semantic-resume.spec (3); polarity, repeat, incident, planning, coach-command e continuação sem regressão. |
| B1 entendimento natural | FEITO (respostas a perguntas): negação por oração em equipamentos/dias/nível ("não tenho halteres, só elástico", "não posso segunda; terça e quinta posso", "menos/exceto", "não sou iniciante" pergunta de novo), intervalos de dias ("segunda a sexta", "fim de semana", "todos os dias"), frequência ("consigo três vezes"), duração ("uns 45 minutos", "meia hora", "1h30", "uma hora e meia"), horário ("às sete da noite", "19h", "7 da noite"=19:00, "meio-dia"). | natural-language-profile-corpus.spec (37 casos; 4 críticos de negação). Corpus de 200 com variantes inéditas: PENDENTE (ampliar). Fatos embutidos no pedido inicial (`productive-profile-facts`): não alterado. |
| B2 confirmação inicial | FEITO: aviso "Recebi! Já estou montando seu treino..." agendado antes da chamada ao modelo (só geração V2 real e autorizada), idempotente por `acknowledgedMessageId`, identidade distinta da resposta final, falha do aviso nunca bloqueia a geração. | workout-generation-acknowledgement.spec (4), coach-planning-execution.acknowledgement.spec (8). |
| B2 avisos solicitados | CORREÇÃO do D1: aviso de turno encerrado e confirmação inicial agora são "requested" no despacho (antes seriam cancelados para quem desligou lembretes); acesso por assinatura continua exigido. Helper único `event-bus/direct-notice.ts`. | automation.service.spec (+4). |
| B2 adiamentos | FEITO: `dispatchDue` não é chamado em produção; adiamento de proativo/retenção encerrava o evento e deixava a mensagem PENDING para sempre. Agora o handler lança `DeliveryDeferredError` e o outbox reagenda o MESMO evento para o novo horário (sem gastar tentativa); adiamento além de 36 h da criação CANCELA (sem lembrete velho). | outbox-dispatcher.spec (+1), integration-event-handlers.spec (+1), automation.service.spec (+2). Mensagens já presas em produção não são reenviadas (de propósito). |
| B2 proativas | FEITO: `proactiveTextIssue` (EMPTY, TOO_LONG, MULTIPLE_QUESTIONS, SIDE_EFFECT_CLAIM, PUBLIC_BOUNDARY, UNPARSEABLE, MISSING_TEXT) gravado no job como `COACH_PROACTIVE_INVALID_OUTPUT:<motivo>`; pergunta não é alegação ("Treino concluído hoje?" aceito); 4 textos de reserva tinham 2 perguntas e foram corrigidos; teste garante que toda reserva passa nas mesmas regras. | coach-proactive-realizer.spec (+9), coach.service.spec atualizado, golden de linguagem pública sem regressão (73). |

Limitação conhecida do D1: ao encerrar um turno morto, a mensagem seguinte é processada contra a pergunta atual; um valor fora de faixa volta a ser perguntado pelos validadores existentes, e o aviso pede para o cliente reenviar a mensagem perdida.
