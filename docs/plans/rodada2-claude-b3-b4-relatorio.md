# Rodada 2 — Claude B3/B4 — relatório e contratos (23/10/2026)

Base: `codex/singulfit-a1-a2` @ `69c739e`. Tudo local, nada publicado na VPS, nenhum dado de produção alterado.

## B3 — Entendimento, nutrição e memória

### B3.1/B3.2 — Fatos embutidos no pedido (pendência B1)
- `context/profile-acquisition/request-fact-interpretation.ts` (novo): lê o pedido por cláusula com **sujeito** (cliente × terceiro), **polaridade** (afirmado × negado) e **correção** ("não, na verdade 4"). O parser compartilhado (`declaredWorkoutProfileFacts`) continua sendo o único reconhecedor; a camada só decide quais trechos ele pode ler.
  - "minha esposa treina 3x, eu consigo 5" → não usa o 3 da esposa; "em casa, não na academia" → HOME; "3 vezes, não, na verdade 4" → 4 (o número corrigido herda a unidade).
- `productive-profile-facts.ts` passa a usar os fatos interpretados.

### B3.3 — Entrada inicial e corpus (215 casos, `conversation/tests/behavioral-corpus.*`)
O corpus declara o **efeito** esperado (gerar / ler / alterar / nenhum), não as palavras.

| Categoria | Casos | Antes | Depois |
|---|---:|---:|---:|
| Efeito do turno (gerar/ler/alterar/relato/pergunta/recusa/narração) | 135 | 70/91 dos casos iniciais (77%) | 135/135 |
| Beneficiário (terceiro) | 12 | 12/12 | 12/12 |
| Respostas curtas de perfil | 40 | 30/40 | 40/40 |
| Não-respostas (não gravar) | 8 | 8/8 | 8/8 |
| Fatos embutidos | 20 | 19/20 | 20/20 |

A solução não é acrescentar palavras às regex. Foram feitas três mudanças estruturais:
1. **Quadro do ato** (`conversation/understanding/request-act-frame.ts`). Classifica o verbo que rege o objeto do plano pela morfologia: só imperativo, infinitivo ou presente, porque "montei" e "troquei" são relatos. O **determinante** separa criação de leitura: "me passa UM treino" cria, "me passa O treino" lê. Uma **pergunta modal dirigida ao coach** ("pode…?", "consegue…?") é pedido; "posso…?" e "como…?" continuam sendo pergunta. Um **sujeito narrado em 3ª pessoa** ("ela faz o treino") não gera efeito. A recusa ou negação veta o efeito. O quadro só entra quando as políticas atuais não acharam operação de plano.
2. **Reparo lexical**: tokens a uma edição de distância de um substantivo do domínio ("trino", "treinu", "academa") são normalizados. A família flexional legítima (treina, treine, fichas…) nunca é reescrita.
3. **Gramática de quantidade** (`context/profile-acquisition/answer-quantity.ts`). Lê números por extenso e compostos ("quarenta e cinco"), ignora atenuadores ("umas", "no máximo") e aplica correção ("3 não, 4"). Dois valores sem correção ficam ambíguos. Qualquer palavra fora da gramática anula a leitura, então "treino há 5 anos" não vira frequência.

Também foram feitos estes ajustes:
- "acho que 4x" grava o valor **pedindo confirmação**. "acho que sim", "talvez" e "não sei" continuam perguntando de novo.
- Abreviações de dia ("seg, qua e sex") só valem numa lista. "todos menos sábado".
- "academia do prédio/condomínio/hotel" vira LIMITED_GYM. "box de crossfit" é um único ambiente.
- `isWorkoutMutationRequest`: "não quero treino agora" deixou de ser mutação.
- O spec `coach-planning-execution.semantic-resume` passou a usar outra frase de fixture. "pode preparar minha ficha?" agora é lido de forma determinística, então o teste usa um pedido sem substantivo de plano para continuar provando a retomada pelo recibo semântico.

### B3.4 — Nutrição
- **Correção de refeição** (`nutrition/nutrition-intake-evidence.policy.ts`, `correctionCue`). Antes, "não foi arroz, corrige pra batata" era **recusado**, porque o "não" anterior bloqueava a correção. Agora a negação só veta quando rege o verbo de revisão ("não apaga", "não precisa corrigir"). A correção é reconhecida pela estrutura do discurso: revisão explícita, auto-reparo ("errei", "me enganei") ou contraste ("foi peixe e não frango"). O ledger continua exigindo um registro-alvo próprio, ativo e do mesmo tipo, e por isso **substitui** em vez de duplicar.
- **Quantidade desconhecida continua desconhecida**. Itens sem quantidade citada são descartados, nunca estimados. Porção escrita por extenso ou em unidade diferente da do plano não é escalada (`nutrition-intake-correction.spec.ts`).
- **Leitura × geração × relato**: "me manda minha dieta de novo" é leitura; "comi arroz e frango" e "segui o cardápio" não têm efeito de plano. Isso está coberto no corpus.
- **Propriedade**: a varredura de `context/`, `nutrition/` e `longitudinal/` não encontrou consulta sem escopo de usuário. As duas ocorrências são de administração ou já filtradas.

## B4 — Operação, privacidade e diagnóstico

### B4.1 — Avisos e respostas solicitadas sem depender de DAILY_COACH
- Nova regra `REQUESTED_REPLY` ("Respostas solicitadas"), criada por upsert na primeira necessidade, sem migration, como já acontece com `SUBSCRIPTION_LIFECYCLE`.
- `automation/requested-delivery-rule.ts`: usa DAILY_COACH enquanto ela estiver habilitada, com comportamento idêntico ao atual. Se DAILY_COACH estiver desligada ou ausente, usa REQUESTED_REPLY.
- Esse caminho já é usado por: avisos diretos (`event-bus/direct-notice.ts`: confirmação de geração e turno encerrado), resposta de comando (`coach-command.service.ts`) e resposta a mensagem proativa (`coach-proactive-response.service.ts`).
- No despachante (`automation.service.ts`):
  - desligar DAILY_COACH não cancela mais uma resposta solicitada **validada** (origem própria, conversa ativa e mensagem de origem do mesmo usuário);
  - REQUESTED_REPLY tem chave própria: desligada, ela cancela;
  - REQUESTED_REPLY nunca leva lembrete: uma origem não validada é cancelada, mesmo com lembretes ligados;
  - a regra fica oculta da lista de automações do usuário e não pode ser agendada manualmente.
- Os controles abaixo continuam valendo:
  - acesso da assinatura é exigido no despacho;
  - propriedade da conversa e da mensagem;
  - deduplicação por chave de contexto;
  - limite e janela de outreach controlado;
  - o kill switch de transporte continua no envio.

### B4.2 — Rastreamento do pedido
- `GET /api/v1/admin/observability/request-trace?requestId=<uuid da mensagem>` (ADMIN), em `observability/request-trace.service.ts`.
- Percorre as etapas ORDERING (ingresso e outbox), GENERATION (ai_jobs, tokens, custo, duração), PERSISTENCE (plano gravado) e DELIVERY (outbound e scheduled).
- Estados:
  - `PENDING` para quem ainda pode mudar (inclui outbox FAILED, que é retentável);
  - terminais `SUCCEEDED`, `FAILED`, `CANCELED`.
- `DELIVERED` só com **evidência do provedor** (sentAt + externalMessageId). Linha "SENT" sem evidência aparece como `DELIVERY_UNCONFIRMED`.
- Detecta a **resposta silenciosa**: turno processado e nada enfileirado → `TURN_PROCESSED_WITHOUT_REPLY`.
- Privacidade: não retorna texto, conteúdo de plano, telefone, credenciais nem dados de saúde. Erro livre vira código (`traceReasonCode`), e texto não estruturado vira `UNCLASSIFIED_ERROR`.

### B4.3 — Termos e Política (somente achados; nenhum arquivo alterado)
No checkout original há uma alteração pendente em `frontend/src/pages/Terms.tsx`: o foro mudou de "São Bernardo do Campo – SP" para "Uruana – GO". Ela não está nesta branch.

Achados para revisão do proprietário (não é parecer jurídico):

Política de Privacidade:
1. Diz que as mensagens são processadas "exclusivamente dentro da infraestrutura autorizada" e que não há compartilhamento além de PagBank, mas texto, áudio e imagem passam pelo provedor de IA (OpenAI, fora do Brasil) e pelo WhatsApp/Evolution. Faltam operadores e transferência internacional.
2. O sistema coleta **dados de saúde** (limitações físicas, condições médicas, alergias, intolerâncias), mas a política fala só em "informações corporais (opcional)". Faltam base legal e consentimento para dado sensível.
3. Faltam prazos de retenção (o código já tem retenção configurável), identificação do controlador e canal do encarregado, bases legais e menção a recomendações automatizadas.
4. Cita integração com Google Calendar, que não existe no backend atual.
5. A data é 14/11/2025.

Termos de Uso:
6. Os serviços são definidos só como nutrição, mas o produto gera treinos (academia, crossfit, corrida, casa). Faltam avisos de risco de exercício e liberação médica.
7. Faltam regras de cancelamento, reembolso e arrependimento de compra online.

## Contratos para o Codex (arquivos reservados ou compartilhados)
1. **Veto de terceiro no caminho léxico**: em `workout/v2/workout-generation-authorization.policy.ts`, no ramo sem `semantic`, aplicar `!isThirdPartyWorkoutRequest(text)` (ou `requestIsForThirdParty`). Hoje "monta um treino pro meu filho" e "faz uma ficha pra minha esposa" passam com autorização lexical (o corpus registra `requestIsForThirdParty = true` nesses casos).
2. **Builder**: `generate-workout-plan-v2-input.builder.ts` / `resolveDeclaredContext` deve usar `interpretRequestFacts(message).facts` em vez de `declaredWorkoutProfileFacts(message)`. Mesma interface (`DeclaredWorkoutProfileFacts`).
3. **Leitura do plano atual**: `workout/v2/workout-current-plan-read.policy.ts` pode consultar `requestActFrame(text).act === 'READ'` com `object === 'WORKOUT'` ("manda o treino de novo", "repete o treino", "cadê a ficha?"). O resolvedor de operação já faz isso; a policy direta ainda não.
4. **Regra de entrega solicitada**: `audio/audio-conversation.service.ts` (linhas ~136 e ~583) e `evolution/evolution-webhook.service.ts` (~711) ainda buscam `DAILY_COACH` diretamente. Basta trocar por `requestedDeliveryRule(transaction)` e usar `rule.code` no payload. O despachante já aceita as duas regras.
5. **Campos de log para A3/A4 (geração e despacho)**. Em toda falha de geração ou envio, registrar só:
   - `requestId` (id da mensagem de origem), `aiJobId`, `stage` (`ORDERING|GENERATION|PERSISTENCE|DELIVERY`);
   - `reasonCode` (código estável em MAIÚSCULAS, como `DOSE_EXCEEDS_AUTHORED_BUDGET`, `INVALID_PARAMETER`, `SCOPED_INCREASE_EXCEEDS_CAP`), `attempt`, `durationMs`, `engine` (`V15|V12`), `fallbackApplied`.

   Nunca registrar texto, telefone ou condição de saúde. Gravar o código no início de `ai_jobs.error` / `outbox_events.lastError` (`CODIGO: detalhe técnico`), porque o trace lê o primeiro token. Pontos de chamada: o catch de geração V15/V12 em `workout/v2/**`, `workers/base-outbox-worker.ts` (catch ~110) e os gateways de envio (FAILED com `errorMessage`).

## Testes executados (localmente, jest do checkout principal sobre `.codex-a1-a2`)
- Corpus comportamental: 226 ✔
- profile-acquisition (corpus natural, matriz, request-facts, productive-facts, incident-p0, fresh-user, modality, running ×2, confirmation): 317 ✔
- conversation (pipeline, polarity, understanding, targeted-mutation, repeat, nutrition-request, routing, plan-reference, read-only, nutrition-mutation, daily-query, continuation, goal-preparation, understanding/*, semantic-receipt): 695 ✔
- automation (coach-command 173, planning-execution 52, semantic-resume, ack, pending-flow, coach.service, mutation, legacy-adapter, running-gate, short-reply, read-side-effect, automation.service 66, proactive-response): todos ✔
- workout/v2 a1-integration-authorization ✔; event-bus ordered-turn-termination ✔
- nutrition (correction novo, evidence, recorded-portion): 44 ✔; observability (trace novo, admin controller): 14 ✔
- `tsc` dos arquivos alterados: sem erro. Resta só um erro de ambiente (tipos do express em `jwt-auth.guard.ts`), causado pelo path mapping do container.

## Limitações e pendências
- **Não rodados aqui**: a suíte completa e os specs de integração Postgres, que foram pulados por falta de banco. Rodar `npx tsc --noEmit` e `npx jest` completos no PowerShell.
- O corpus mede o caminho determinístico. O caminho interpretado (modelo) não foi exercitado, pois o Claude não roda a OpenAI.
- O trace não segue WorkoutPlanV2 / programa semanal assíncrono além do vínculo ai_job → plano. Notificações de áudio só são achadas pelo `audioSourceMessageId`.
- O frontend pode não ter rótulo para `REQUESTED_REPLY` no admin. A regra fica oculta para o usuário.
- A falha ao vivo de geração de academia (V15 cooldown / V12 INVALID_PARAMETER) segue com o Codex (A3).

## Adendo (23/10, tarde) — contrato A3/B3 "treino de ontem"
- `conversation-continuation-semantics.service.ts`: `YESTERDAY` entra no enum de dias do `WORKOUT_QUERY`; o prompt explica que é o treino de ontem (nunca hoje nem o mesmo dia da próxima semana) e que a consulta não registra treino realizado.
- `conversation-continuation.service.ts`: `DAY_REQUEST.YESTERDAY = 'ontem'`, encaminhado ao reader canônico do A3, que resolve a data civil anterior no fuso do cliente. A resposta é só leitura (`outcome: UNKNOWN`), sem registro de conclusão.
- O caminho determinístico já repassa a frase inteira ao reader ("qual foi meu treino de ontem?" → leitura). O corpus ganhou 3 casos: 2 leituras de ontem e "fiz o treino de ontem", que é relato e não tem efeito de plano.
- Testes: `conversation-continuation.spec` + corpus, 389 ✔; `a3-calendar-reading.spec` ✔; tsc dos arquivos ✔.
