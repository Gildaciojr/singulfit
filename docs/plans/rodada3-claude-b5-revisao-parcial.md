# B5 — Revisão independente (parcial: A3 commitado + A4 no disco) — 23/10/2026

Escopo: leitura do código do Codex. **Nenhum arquivo dele foi alterado.**
- A4: comparado com o checkout original, arquivo a arquivo, pelos 30 arquivos do manifesto.
- A3: políticas novas e o builder.

Cada achado indica o dono da correção.

## ALTO

### H1 — A experiência de outra modalidade ainda passa pelo fluxo de confirmação de modalidade (A3 × B1) — **parte B CORRIGIDA (23/10)**
**Correção aplicada (Claude):** `coach-profile-mutation.service.ts` → `resetExperienceOnModalityChange`. Ao gravar uma `TRAINING_MODALITY` diferente da modalidade já conhecida (CONFIRMED, INFERRED ou ANSWERED_UNCONFIRMED), o nível ativo (`TRAINING_EXPERIENCE`) é desativado, mantendo o histórico, sob o lock do próprio campo e com auditoria `EXPERIENCE_SCOPE_RESET_ON_MODALITY_CHANGE`. O nível volta a ser desconhecido; como é um campo CRITICAL, o coletor pergunta de novo, agora no contexto da nova modalidade. Reconfirmar a mesma modalidade ou defini-la pela primeira vez não altera o nível. Teste: `modality-experience-scope.spec.ts` (4 ✔) e regressão de profile-acquisition (280 ✔) + `a3-experience-scope` ✔.
**Continua com o Codex:** a parte A (`declaredExperience` no builder) e o teste integrado do fluxo completo.
`workout-experience-scope.policy.ts` só pede a experiência quando a modalidade **salva** é diferente da pedida.

No fluxo de pedido genérico, porém, a resposta "crossfit" é gravada em `TRAINING_MODALITY` **antes** da geração. Na retomada, `saved === target` e o nível salvo (por exemplo, AVANÇADO, que veio da academia) é usado no CrossFit sem perguntar. É o "limite concreto" registrado no contrato A3/B3, e ele se reproduz pelo fluxo atual.

Outro caminho: "sou avançado na academia, quero crossfit" é lido por `declaredExperience` (builder) como `CURRENT_EXPLICIT`.

- **Correção B (Claude):** ao gravar uma `TRAINING_MODALITY` diferente da modalidade conhecida, preservar a origem do nível (modalidade em que foi declarado) ou rebaixar `TRAINING_EXPERIENCE` para reconfirmação.
- **Correção A (Codex):** `declaredExperience` só deve valer quando a frase não qualifica outra modalidade.
- **Teste integrado:** perfil GYM+AVANÇADO → "gere um treino" → "crossfit" → precisa perguntar a experiência no CrossFit.

### H2 — O acesso passa a exigir ciclo pago comprovado (risco para dados atuais de produção)
`subscription-access.service.ts`: assinatura com `activationInvoiceId` só tem acesso se existir fatura PAID com pagamento APPROVED cobrindo a data atual (`paidSubscriptionWindows`). Qualquer assinatura de produção ativada sem esse par (ajuste manual, cortesia, migração antiga, pagamento ainda não APPROVED) **perde o acesso no deploy**.

- **Antes do deploy, consultar em modo somente leitura** (query abaixo) e corrigir os casos com o proprietário. Não corrigir dados sem autorização.

```sql
BEGIN TRANSACTION READ ONLY;
SELECT s.id, s.status, s."activationInvoiceId" IS NOT NULL AS has_activation,
       s."currentPeriodEnd",
       EXISTS (SELECT 1 FROM invoices i JOIN payments p ON p."invoiceId" = i.id
               WHERE i."subscriptionId" = s.id AND i.status = 'PAID' AND p.status = 'APPROVED'
                 AND i."paidAt" IS NOT NULL) AS has_paid_approved
FROM subscriptions s
WHERE s.status IN ('ACTIVE','PAST_DUE');
ROLLBACK;
```
Toda linha com `has_activation = true` e `has_paid_approved = false` perderia o acesso. A query não confere se a janela cobre hoje (regra de pagamento atrasado); o Codex deve rodar a regra exata num script de leitura.

### H3 — Cobrança dupla silenciosa: PIX aprovado no prazo e entregue depois do cartão (A4)
A4 passou a aceitar a aprovação de um PIX expirado localmente (`'PIX expirado antes de nova cobrança'` e `approvedAt <= expiresAt`). O cenário:
1. O PIX expira localmente.
2. O cliente paga com cartão; a fatura fica PAID.
3. Chega a aprovação legítima do PIX antigo.

O segundo pagamento vira APPROVED com `invoicePayment.changed = false`, sem ativação, **sem estorno e sem alerta**. O cliente pagou duas vezes e ninguém fica sabendo.

- **Correção A (Codex):** se a fatura já está PAID por **outro** pagamento, registrar o APPROVED e uma auditoria/evento `DUPLICATE_PAYMENT_REQUIRES_REFUND` (ou bloqueio operacional visível). Nunca descartar em silêncio. O teste Postgres precisa cobrir PIX tardio após cartão aprovado.

### H4 — Pendências já registradas que continuam abertas
- Aviso de ativação consumido depois de estorno ou cancelamento (`processSubscriptionActivated` / `notifyActivated` / `ActivationJourneyService.processUser`). É bloqueador de publicação e está com o Codex.
- Veto de terceiro no caminho léxico de `workout-generation-authorization.policy.ts` ("monta um treino pro meu filho" é autorizado). Contrato 1 do relatório B3/B4, com o Codex.

### H5 — A troca de exercício herda a carga do exercício original (A3, segurança)
`workout-targeted-mutation.policy.ts` agora copia `originals[0].prescription` **inteira** para o substituto. Isso inclui `load` (`LOAD_KG` / `PERCENT_1RM`, com `referenceId` do exercício antigo). Exemplo: "troca o leg press por agachamento" pode manter 120 kg do leg press no agachamento livre. Preservar execução e esforço (`execution`, `effort`) é correto; carga absoluta ou percentual não pode ser transferida entre exercícios diferentes.
- **Correção A (Codex):** no substituto, `load: null`, ou base `ADJUSTABLE_START` sem valor. Só manter a carga se o padrão de movimento, o equipamento e a referência forem os mesmos. `enduranceMetrics` de ritmo pode ser mantido se o modo for o mesmo (a política já exige o mesmo `mode`).
- **Teste:** substituir uma atividade com `LOAD_KG` → o substituto sai sem carga herdada.

## MÉDIO

### M1 — Webhook com id de pedido e mais de uma cobrança nunca liquida (A4)
`pagbank.gateway.ts`: se o `resourceId` é `ORDE…` e o pedido tem mais de uma charge, retorna `undefined`, a resposta é BadGateway e o webhook é retentado até DEAD_LETTER. Se o PagBank criar outra charge no mesmo pedido (nova tentativa de cartão), um cliente que pagou **não é ativado**.
- **Sugestão:** escolher a charge cujo id é igual ao `providerPaymentId` local, ou a única PAID, e gerar alerta explícito quando houver ambiguidade. Conferir na documentação do PagBank se várias charges por pedido acontecem no fluxo usado.

### M2 — Pagamento de renovação atrasado dentro do período dá menos dias (regra herdada)
`paidSubscriptionWindows` mantém a regra da ativação: se `paidAt < periodEnd`, a janela é `periodStart…periodEnd`. Uma renovação paga 20 dias depois do vencimento (fatura com o período antigo) cobre só cerca de 10 dias.
- **Decisão do proprietário:** a regra comercial é essa mesma? Se não for, o período da renovação de assinatura expirada deve começar no pagamento.

### M3 — `randomUUID` sem alternativa no armazenamento do checkout (frontend A4)
`frontend/src/lib/checkout-storage.ts` chama `window.crypto.randomUUID()` sem a verificação que `Checkout.tsx` faz. Em navegador antigo (Safari < 15.4), o PIX quebra.
- Reutilizar a mesma função de `Checkout.tsx`.

### M4 — Custo no caminho de cada mensagem (A4)
A verificação de acesso faz uma consulta a mais (faturas + pagamentos) em toda mensagem e em todo despacho. Pequeno, mas no caminho quente.
- Medir após o deploy e, se preciso, limitar a busca às faturas com `periodEnd` futuro.

## BAIXO
- L1: a aprovação de PIX tardio depende da igualdade exata da string `statusDetail`. Funciona, mas é frágil; preferir um marcador estruturado (metadata).
- L2: o checkout passou a mostrar EXPIRED para assinatura CANCELED. Conferir o texto mostrado ao cliente, que é decisão de UX.

## Pontos verificados sem achado
- Estorno integral exige `total == paid == refunded`, identidade e valor locais. Estorno parcial não mexe no acesso. Um resumo antigo não reduz o valor já registrado.
- A reconciliação preserva os ciclos pagos por outros pagamentos. Uma assinatura nunca ativada não é alterada.
- A expiração concorrente usa a versão e as datas lidas, com uma nova leitura.
- PIX novo recebe validade nova. A mesma chave devolve a mesma tentativa. Chave usada por outro usuário, método ou provedor é recusada.
- Atualização de status condicionada ao status lido (sem regressão concorrente).
- A renovação de assinatura ativa exige `renewal: true`.
- A ligação do builder com `interpretRequestFacts` respeita `legacyV9`.

## A1 — motor V15/V12, reparo e fallback (revisado em 23/10)
Sem achado alto. Pontos verificados:
- O fallback V12 só vale para operações V15 nascidas com a marca `V15_FALLBACK_V1`, com o mesmo usuário, operação e pedido. Operações históricas não ganham fallback.
- Uma rejeição V15 persistida antes de uma queda é retomada pelo fallback em vez de virar falha permanente (`isRecoverableWorkoutV15Rejection`, usado no engine e na conclusão assíncrona).
- O reparo de execução nativa (`NATIVE_EXECUTION_V1`) só é usado quando **todos** os erros são `EXECUTION_KIND_CONFLICT`. Ele zera apenas a execução redundante dos caminhos apontados e reconfere o invariante depois da resposta do modelo.
- `DOSE_EXCEEDS_AUTHORED_BUDGET` agora recebe orientação própria de orçamento de tempo, em vez da orientação de redução de volume.
- A política de experiência por modalidade é retirada antes da preparação quando o usuário não está autorizado no V15, o que preserva o contrato V9–V12.

Médio (B6/UX, dono Codex): a mensagem terminal de falha da geração ("Tente novamente em alguns instantes") convida a repetir o mesmo pedido, que tende a falhar do mesmo jeito quando a reprovação é determinística. O plano exige um próximo passo útil: por exemplo, oferecer uma versão mais simples ou perguntar o que ajustar (tempo, dias, equipamento).

Baixo: `workoutDraftActivitySeconds` conta 0 s para exercícios em repetições, porque não há cadência inventada. O orçamento de tempo do rascunho só limita a parte cronometrada. Isso é por desenho, e o estimador A3 cobre a incerteza.

## A3 — montagem do treino, dose, duração e apresentação (revisado em 23/10)

### M5 — Risco de mais falhas terminais com `PRESERVE_AUTHORED_V1` (medir na bateria real)
Nas operações novas, séries > 1 dentro de ROUNDS/FOR_TIME/INTERVAL deixaram de ser normalizadas em silêncio. Agora elas viram `CIRCUIT_DOSE_IS_PER_ROUND` e **todos** os achados seguintes entram na mesma lista, inclusive os não reparáveis. Se houver um único achado não reparável junto (por exemplo, um de segurança), não há reparo e o resultado vai para o fallback ou para falha terminal.

O desenho está correto: não esconde intensidade inadequada. O efeito colateral provável é uma taxa maior de falha no pedido de academia/CrossFit com circuito, justamente o incidente ao vivo. **Dono: Codex (A5).** A bateria com o provedor real precisa reportar, por modalidade, a taxa de `CIRCUIT_DOSE_IS_PER_ROUND` e quantas vezes ela aparece junto de achado não reparável.

### M6 — A carga herdada (H5) fica visível para o cliente
O formatter passou a exibir `prescription.load` e `enduranceMetrics` em linha própria. Somado ao H5, o substituto aparece no WhatsApp com a carga do exercício antigo. Corrigir o H5 resolve os dois.

### Textos para o cliente (B6, dono Codex)
- `pare com ~2 de sobra` (RIR) é ambíguo. Sugestão: "pare quando ainda conseguiria fazer umas 2 repetições".
- `(confirme a recuperação antes de executar)` e `(confirme trabalho e recuperação antes de executar)` passam ao cliente uma incerteza interna. Ele não tem a quem confirmar. Melhor: o coach pergunta, ou usa um valor seguro autoral.

Sem achado: o estimador de duração passou a contar execução por lado e o mínimo de sustentações de mobilidade, sem inventar cadência. As orientações de reparo trazem observado, máximo e segundos por atividade, sem texto do cliente.

## Frontend do checkout (A4, revisado em 23/10)

### M7 — Não existe recuperação de senha
O novo caminho "Entre na sua conta" é a única forma de retomar a compra e renovar fora da sessão temporária do checkout. Não há "esqueci a senha" nem no backend nem no frontend. Quem esqueceu a senha não consegue renovar e tende a criar outra conta, o que o A4 queria evitar. O critério do plano diz: "Verificar entrada e recuperação da conta que a experiência comercial promete". **Dono: Codex (A4).** Mínimo para o lançamento: link de redefinição por e-mail, ou orientação clara de atendimento no próprio formulário.

Sem achado: os textos de renovação dizem "A renovação é manual. Gerar o PIX não efetua débito automático"; o pagamento confirmado com início futuro informa a data e diz "não é necessário pagar novamente"; uma falha de consulta mantém a sessão.

## Ainda não revisado (próxima etapa do B5)
- Workers: `base-outbox-worker.ts` não mudou desde a rodada 1.
- `Checkout.tsx`: só o fluxo e os textos foram revisados, não o layout em celular. Isso fica para o B6, junto com a aceitação da experiência como cliente.

## Correções aplicadas pelo Claude nos blocos do Codex (23/10, a pedido do proprietário, enquanto o Codex estava sem cota)
| Achado | Correção | Teste |
|---|---|---|
| H5 carga herdada | `workout-targeted-mutation.policy.ts`: o substituto mantém `execution`/`effort` e recebe `load: null` | `a3-targeted-mutation.spec.ts` (+1) |
| H4 terceiro léxico | `workout-generation-authorization.policy.ts`: veto `isThirdPartyWorkoutRequest` também no caminho léxico; "pra mim e pra minha esposa" continua permitido | `a5-third-party-lexical.spec.ts` (7) + corpus |
| H4 ativação após estorno | `SubscriptionLifecycleService.activationStillCovered` (exige ciclo pago cobrindo **agora**) e `processSubscriptionActivated`, que não roda onboarding nem aviso sem cobertura atual | `integration-event-handlers.service.spec.ts` (+1) |
| H3 cobrança dupla | `payment-settlement.service.ts`: pagamento aprovado numa fatura já paga por outro gera a auditoria `DUPLICATE_PAYMENT_REQUIRES_REFUND` e um log de erro (o estorno continua manual) | `payment-settlement.service.spec.ts` (+1) |
| Contrato 4 | `audio-conversation.service.ts` e `evolution-webhook.service.ts` usam `requestedDeliveryRule` | regressão existente |
| M3 | `checkout-storage.ts`: alternativa a `randomUUID` | — |

Ainda abertos para o Codex:
- **H2:** rodar a consulta somente leitura em produção antes do deploy.
- **H1-A:** `declaredExperience`.
- **M1:** pedido com várias cobranças.
- **M5:** medir na bateria real.
- **M7:** recuperação de senha.
- Textos para o cliente.
- O caso de cobertura **futura** sem cobertura atual. Hoje o aviso é suprimido; o contrato pedia informar a data de início.
