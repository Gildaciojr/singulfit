# SingulFit — Rodada 1, entrega do Claude (B1 e B2)

Data: 23/10/2026. Autor: Claude. Escopo: blocos B1 (entendimento natural e perfil) e B2 (continuidade, envio e comunicação) do plano `plano-lancamento-singulfit-2026-10-22.md`.
Base de trabalho daqui em diante: branch integrada `codex/singulfit-a1-a2` (checkout `.codex-a1-a2`), conforme `rodada1-integrada-2026-10-22.md`.
Tudo local. Nenhuma publicação, flag da VPS, migration, dado de produção ou mensagem real foi alterado nesta rodada. V15 GLOBAL não foi liberado.

## 1. Commits

| Commit do Claude | Conteúdo | Integrado pelo Codex como |
| --- | --- | --- |
| `ad435b4` | B2 — turno morto é encerrado, auditado e avisado; não bloqueia os seguintes (D1) | `32a866c` |
| `8b25009` | B1 — pergunta de modalidade para qualquer perfil (D2); contrato e validador de interpretação (D3, parte 1) | `ab7ff73` |
| `0420249` | B2 — confirmação inicial, avisos solicitados, adiamentos com novo disparo, motivos das proativas | `9196c4b` |
| `9b96e1b` | B1 — autorização semântica de ponta a ponta (D3, parte 2); negação por oração e formas naturais nas respostas de perfil | `360aff8` |

Decisões D1, D2 e D3 aprovadas pelo proprietário em 22/10 (contratos em `rodada1-claude-b1-b2-contratos.md`).

## 2. B2 — continuidade, envio e comunicação

### 2.1 Turno morto não bloqueia mais o cliente (D1)
- **Problema (produção, 22/10):** a regra de ordenação (`activation/onboarding-ingress-order.ts`) transformava toda mensagem nova em DEAD_LETTER quando havia um turno antigo morto do mesmo usuário (`ORDERING_HISTORICAL_DEAD_LETTER` / `ORDERING_DEAD_LETTER`). O cliente ficava sem resposta para sempre; só limpeza manual resolvia.
- **Agora:** quando um turno do cliente morre (falha final em `markFailed` ou lease esgotado no `claimBatch`), na mesma transação: `turnProcessedAt` é preenchido, grava-se o evento de sistema `ORDERED_TURN_TERMINATED` (só códigos, sem texto do cliente) e agenda-se um aviso único: "Não consegui processar sua mensagem anterior. Pode me mandar de novo?". Predecessor histórico DEAD_LETTER deixa de bloquear; turno morto legado é encerrado e auditado na própria verificação de ordem. Turno ainda em retentativa continua bloqueando.
- **Arquivos:** `event-bus/ordered-turn-termination.ts` (novo), `event-bus/outbox.service.ts`, `event-bus/event-bus.constants.ts`, `activation/onboarding-ingress-order.ts`.
- **Testes:** `onboarding-ingress-order.spec.ts` (novo), `ordered-turn-termination.spec.ts` (novo), `outbox.service.spec.ts`; dois testes PostgreSQL reescritos em `onboarding-ingress-order.postgres.integration.spec.ts` (executados pelo Codex no banco exclusivo: 36 aprovados).

### 2.2 Confirmação inicial da geração
- **Problema:** a geração espera até 30 s e depois segue em segundo plano com a resposta suprimida; o cliente ficava de 30 s a mais de 2 min sem retorno.
- **Agora:** antes da chamada ao modelo, só quando há geração V2 real e autorizada, agenda-se "Recebi! Já estou montando seu treino. Pode levar cerca de 1 minuto, e eu te mando aqui assim que ficar pronto." ("ajustando" para atualização). Idempotente por `acknowledgedMessageId`, identidade distinta da resposta final, uma vez por pedido mesmo com retentativas. Se o aviso não puder ser agendado, a geração segue normalmente.
- **Arquivos:** `automation/workout-generation-acknowledgement.ts` (novo), `automation/coach-planning-execution.service.ts`.
- **Testes:** `workout-generation-acknowledgement.spec.ts` (4), `coach-planning-execution.acknowledgement.spec.ts` (8).

### 2.3 Avisos do sistema são respostas solicitadas
- **Problema encontrado durante a rodada:** o despacho cancela mensagens `DAILY_COACH` quando o cliente desligou lembretes, exceto origens "solicitadas". O aviso de turno encerrado (D1) e a confirmação inicial seriam cancelados para esses clientes.
- **Agora:** as duas origens são reconhecidas como solicitadas (com verificação de posse da mensagem / existência do evento morto). Acesso por assinatura continua exigido. Agendamento comum em `event-bus/direct-notice.ts` (novo).
- **Arquivos:** `automation/automation.service.ts`, `event-bus/direct-notice.ts`. **Testes:** `automation.service.spec.ts` (+4).

### 2.4 Envio adiado mantém um novo disparo
- **Problema:** `dispatchDue` não é chamado em produção. Quando um contato ativo era adiado (horário de sono, limite diário, intervalo mínimo), a mensagem voltava a PENDING, mas o evento de disparo era encerrado: ficava parada para sempre.
- **Agora:** o handler lança `DeliveryDeferredError` e o outbox reagenda o MESMO evento para o novo horário, sem gastar tentativa. Adiamento que passaria de 36 h desde a criação cancela a mensagem (não envia lembrete velho). Restrito às origens de contato ativo (proativo/retenção); respostas em várias partes mantêm sua regra.
- **Arquivos:** `event-bus/delivery-pending.error.ts`, `event-bus/outbox.service.ts` (`deferUntil`), `event-bus/outbox-dispatcher.service.ts`, `event-bus/integration-event-handlers.service.ts`, `automation/automation.service.ts`.
- **Testes:** `outbox-dispatcher.service.spec.ts` (+1), `integration-event-handlers.service.spec.ts` (+1), `automation.service.spec.ts` (+2). Mensagens já presas em produção não são reenviadas, de propósito.

### 2.5 Mensagens proativas com motivo e regras iguais para reserva
- **Agora:** `proactiveTextIssue` devolve o motivo (EMPTY, TOO_LONG, MULTIPLE_QUESTIONS, SIDE_EFFECT_CLAIM, PUBLIC_BOUNDARY, UNPARSEABLE, MISSING_TEXT), gravado no job como `COACH_PROACTIVE_INVALID_OUTPUT:<motivo>` (sem o texto). Pergunta não é alegação de ação ("Treino concluído hoje?" passa). Quatro mensagens de reserva tinham duas perguntas e foram corrigidas; um teste garante que toda reserva cumpre as mesmas regras do texto gerado.
- **Arquivos:** `automation/coach-proactive-realizer.service.ts`, `automation/coach.service.ts`. **Testes:** `coach-proactive-realizer.service.spec.ts` (+9), `coach.service.spec.ts` (atualizado), golden de linguagem pública sem regressão.

## 3. B1 — entendimento natural e perfil

### 3.1 Pergunta de modalidade para qualquer perfil (D2)
- **Problema (WhatsApp, 22/10):** "gere um plano de treino" usava a modalidade salva sem perguntar; só perfil de corrida era confirmado, e só se nunca tivesse sido escolhido explicitamente.
- **Agora:** pedido sem modalidade confirma a modalidade salva de qualquer perfil, uma vez por pedido, citando a do perfil e as alternativas ("Seu perfil está como academia. Quer um treino de academia? Se preferir, diga: crossfit, corrida na rua ou treino em casa."). "sim" mantém a do perfil; modalidade dita por nome troca; pedido explícito não pergunta. A trava contra laço usa o ciclo respondido daquele pedido (`origin ...:<originalRequestMessageId>`), porque valor inalterado grava linha inativa.
- **Contratos:** `ConfirmableProfileModality`, `CONFIRMABLE_PROFILE_MODALITIES`, `profileModalityToConfirm`, `CONFIRM_PROFILE_MODALITY` (coletor); tipos de pergunta `MODALITY_CONFIRMATION_<MODALIDADE>` com `modalityPromptKind` / `modalityAcceptedByYes` (aquisição). Sem migration (`questionKind` é texto).
- **Arquivos:** `context/coach-adaptive-profile-collector.contract.ts`, `context/coach-adaptive-profile-collector.service.ts`, `context/profile-acquisition/profile-acquisition.contract.ts`, `profile-question.service.ts`, `profile-answer-recognizer.service.ts`, `profile-acquisition-internal-rollout.service.ts`, `automation/running-planning-gate.policy.ts`, `automation/coach-planning-execution.service.ts`.
- **Testes:** `profile-modality-confirmation.spec.ts` (novo), `profile-acquisition-internal-rollout.service.spec.ts` (+4 do caminho completo captura → gravação → retomada), `running-planning-gate.policy.spec.ts`, `coach-planning-execution.service.spec.ts`.

### 3.2 Autorização semântica de ponta a ponta (D3)
- **Problema:** a interpretação do modelo (citação + efeito) era anulada por um segundo classificador de vocabulário fechado; "pode preparar minha ficha?" não gerava treino.
- **Agora:** autorização com `interpreted: true` (somente origem modelo) dispensa o classificador por vocabulário, mantendo citação literal, polaridade afirmativa, veto de recusa ("não gere") e veto de terceiros. A retomada depois de uma pergunta de perfil lê o recibo durável `CONTINUATION_SEMANTIC_RECEIPT` do pedido original. Citações montadas pelo próprio código continuam com a regra antiga.
- **Contrato novo:** `conversation/contracts/turn-interpretation.contract.ts` e validador puro `conversation/understanding/turn-interpretation.policy.ts` (evidência, sujeito, polaridade; fatos de saúde incertos ou de terceiros nunca viram dado confirmado).
- **Arquivos:** `workout/v2/workout-generation-authorization.policy.ts` (exceção de propriedade do B1), `automation/coach-command.service.ts`, `conversation/runtime/conversation-continuation.service.ts`, `conversation/runtime/conversation-continuation.store.ts`, `conversation/runtime/continuation-semantic-receipt.ts` (novo), `automation/coach-planning-execution.service.ts`.
- **Testes:** `turn-interpretation.policy.spec.ts` (19), `continuation-semantic-receipt.spec.ts` (17), `coach-planning-execution.semantic-resume.spec.ts` (3); suítes de polaridade, repetição, incidentes, planejamento, comando e continuação sem regressão.

### 3.3 Respostas de perfil: negação e formas naturais
- **Problema (medido em 22/10):** o sistema gravava o contrário do que o cliente disse em quatro casos: "não tenho halteres, só elástico" → halteres; "não posso segunda; terça e quinta posso" → segunda; "não sou iniciante" → iniciante; "segunda a sexta" → só os dois extremos. "7 da noite" virava 07:00.
- **Agora:** negação por oração em equipamentos, dias e nível (inclui "menos/exceto"); "não sou iniciante" pergunta o nível; intervalos e grupos de dias ("segunda a sexta", "fim de semana", "dias de semana", "todos os dias"); frequência ("consigo três vezes", "posso treinar 4 vezes"); duração ("uns 45 minutos", "45 min", "meia hora", "1h30", "uma hora e meia"); horário ("às sete da noite", "7 da noite" = 19:00, "19h", "seis e meia da manhã", "meio-dia").
- **Arquivo:** `context/profile-acquisition/profile-answer-recognizer.service.ts`. **Testes:** `natural-language-profile-corpus.spec.ts` (37 casos, 4 críticos de negação); suítes de perfil e onboarding sem regressão.

## 4. Correções feitas pelo Codex na revisão integrada (área do Claude)

1. **Negação em lista com vírgulas** (`profile-answer-recognizer.service.ts`): a negação agora vale para a lista inteira ("não tenho halteres, banco ou barra") até uma afirmação explícita ("só", "tenho", "mas"...). A versão do Claude negava só o primeiro item.
2. **Terceiros** (`workout-generation-authorization.policy.ts`): o veto passou a examinar a mensagem inteira, não só o trecho citado pelo modelo.
3. **Reabertura de turno encerrado** (`outbox.service.ts::retry`): recusada, como previa o D1. O Claude havia documentado essa regra sem implementá-la.

## 5. Evidências (bateria integrada, registrada pelo Codex)

- TypeScript completo e de produção sem erros.
- Bateria final: 360 suítes / 6.274 testes aprovados, zero falhas; ordenação com PostgreSQL real: 36 aprovados.
- Dados sintéticos, provedor e transporte simulados. Nenhuma chamada paga à OpenAI nem mensagem real de WhatsApp.

## 6. Limitações e pendências do B1/B2

- `TurnInterpretation` ainda não substitui todos os caminhos de entrada; a interpretação semântica roda onde o runtime de continuação está habilitado.
- Fatos citados dentro do pedido inicial (`productive-profile-facts`) ainda usam o reconhecedor antigo.
- Corpus: 37 casos; meta do plano é 200 com variantes inéditas.
- Confirmação inicial e aviso de turno encerrado dependem da regra `DAILY_COACH` habilitada; sem ela, o turno é encerrado e auditado, mas o aviso não sai.
- Ao encerrar um turno morto, a mensagem seguinte é tratada contra a pergunta atual; valores fora de faixa voltam a ser perguntados, e o aviso pede para reenviar.
- Ainda não validado no WhatsApp real: confirmação inicial, aviso de turno encerrado, adiamento com novo disparo, pergunta de modalidade para perfil não corrida.

## 7. Transparência sobre produção

Antes deste plano, em 22/10 às 14h22, o proprietário executou na VPS um SQL proposto pelo Claude que marcou como resolvidos 9 eventos mortos da conta de teste do Gildacio e liberou seus turnos. Isso contraria a regra "nunca UPDATE para destravar" do CLAUDE.md e não se repete: a correção definitiva é o D1 acima. Depois disso, nenhuma alteração de produção foi feita pelo Claude.

## 8. Próximos passos do Claude (aguardando alinhamento)

1. **Rodada 2 — B3 (nutrição, memória e acompanhamento)** e **B4 (operação, privacidade e diagnóstico)**, conforme o plano, partindo da branch integrada.
2. **Backlog do B1** listado na seção 6, priorizado junto com o proprietário.
3. **B5 (revisão independente)** dos blocos A1–A4 do Codex na rodada 3.

Antes de começar, combinar com o Codex a lista de arquivos de cada bloco da rodada 2, para que cada arquivo tenha um único dono.
