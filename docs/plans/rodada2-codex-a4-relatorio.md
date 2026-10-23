# Rodada 2 — A4: compra, renovação e acesso

Data: 23/10/2026. Base de trabalho: `69c739e`, checkout isolado `.codex-a1-a2`.

## Resultado local

PIX substituto recebe validade nova. Repetir uma chave consulta a cobrança original antes de buscar outra fatura, respeitando proprietário, método e provedor. A renovação é manual e exige intenção explícita quando o contrato está ativo. Login retoma a conta existente, incluindo tentativa PIX interrompida antes de persistir o QR.

A liquidação continua transacional. Uma fatura já paga não reaplica ativação depois de cancelamento ou expiração; falhar a ativação desfaz pagamento/fatura/eventos da mesma transação e permite recuperação pela confirmação original. Atualizações assíncronas de status usam comparação com o estado lido para impedir regressão concorrente.

Estorno parcial e integral passam a ter evidência financeira separada do status textual. O estorno integral comprovado reconcilia a cobertura do ciclo correspondente; outros ciclos pagos, histórico e cancelamento solicitado pelo usuário são preservados. Pré-pagamento não transforma dois ciclos em uma única janela de cotas e não libera uso antes do início de uma janela paga.

Não houve publicação, alteração de flags, migração, instalação de dependências, chamada real de pagamento, estorno ou mensagem ao cliente. Somente o PostgreSQL local exclusivo de testes foi utilizado.

## Defeitos reproduzidos e correções

| Defeito | Correção e proteção mantida |
| --- | --- |
| Nova chave PIX herdava `expiresAt` vencido da cobrança anterior. | Nova tentativa recebe 30 minutos novos. A mesma chave mantém sua tentativa; PIX vencido não é reapresentado como utilizável. |
| Repetir cobrança aprovada falhava em Billing antes de encontrar a chave original. | Consulta autenticada por chave ocorre primeiro. Proprietário, método e provedor diferentes continuam bloqueados; replay não cria cobrança/fatura. |
| Fatura de renovação preparada automaticamente permitia cobrança pelo caminho inicial de contrato ativo. | `renewal: true` é opt-in validado; sem ele, contrato ativo não entra em nova cobrança, mesmo com fatura OPEN já preparada. |
| Frontend gerava uma chave a cada tentativa, inclusive após erro de rede ou atualização de token. | Chave PIX persiste por tentativa, é substituída uma vez por origem terminal e é limpa ao trocar de conta. Recuperação de CREATED usa a chave exposta apenas no status autenticado do proprietário. |
| PIX novo permanecia atrás do estado terminal em cache; atualização concorrente podia reutilizar refresh já rotacionado. | Consulta posterior utiliza o token efetivamente usado na operação; cache é atualizado pela chave desse token. Polling e pagamento compartilham refresh em andamento. Falha de rede no refresh não encerra sessão como se fosse credencial inválida. |
| Retorno PENDING atrasado podia sobrescrever aprovação concorrente. | UPDATE condicionado ao status observado; conflito exige nova consulta em vez de regredir a cobrança. |
| Repetir confirmação antiga podia reativar assinatura cancelada. | Ativação depende da primeira liquidação da fatura, dentro da mesma transação Serializable. Teste PostgreSQL comprova rollback e recuperação. |
| Aprovação PIX anterior ao vencimento, recebida após expiração local por retry, era rejeitada. | Recuperação canônica delimitada a PIX PagBank expirado localmente antes de nova cobrança e `approvedAt <= expiresAt`. Demais estados terminais não são abertos. |
| Recusa/cancelamento assíncronos ficavam PENDING localmente. | Estado canônico negativo validado atualiza somente CREATED/PENDING/PROCESSING. APPROVED/REFUNDED não regredem por evento negativo tardio. |
| Renovação antecipada podia deixar `currentPeriodStart` no futuro e bloquear cotas. | Janelas de faturas pagas determinam cobertura e período comercial na data de uso, separando ciclo atual e futuro. Expiração concorrente com renovação usa versão e datas observadas, com nova leitura quando perdeu a corrida. |
| Checkout anunciava ACTIVE sem verificar fim do período ou podia ficar ativando indefinidamente após estorno. | Consulta usa cobertura paga: nenhuma janela resulta em EXPIRED; somente janela futura resulta em PAID_ACTIVATING. Frontend informa a data futura e não pede outro pagamento confirmado. |
| CANCELED isolado era insuficiente para distinguir cancelamento de cobrança e estorno. | Resumo canônico de valores validado e persistido, com conciliação transacional. Ausência de prova em cobrança paga é erro explícito para investigação/retry, sem estorno inventado ou remoção arbitrária de acesso. |

## Contrato oficial do provedor utilizado

Fontes oficiais consultadas em 23/10/2026:

- [Objeto Charge](https://developer.pagbank.com.br/reference/objeto-charge): define `amount.summary.total`, `paid` e `refunded` em centavos.
- [Devolvendo uma cobrança paga](https://developer.pagbank.com.br/page/passo-a-passo-devolvendo-uma-cobran%C3%A7a-paga): demonstra devolução integral e parcial; a parcial mantém o estado pago, exigindo leitura do valor devolvido.
- [Consultar pagamento](https://developer.pagbank.com.br/reference/consultar-pagamento): referência da consulta canônica da cobrança. Nenhuma consulta autenticada real foi realizada nesta rodada.

`CanonicalGatewayPayment.amountSummary?` transporta `totalInCents`, `paidInCents` e `refundedInCents`. Os três campos devem ser inteiros seguros, não negativos, coerentes entre si e com o valor da cobrança. `paid_at` é necessário para admitir evidência de restituição de cobrança paga.

Restituição integral exige `total == paid == refunded > 0`, além de identidade e valor/moeda locais correspondentes. Parcial preserva o estado APPROVED e não chama a reconciliação de acesso integral. Evidência persiste em `Payment.metadata.pagbankRefund` e auditoria; um resumo anterior não reduz o valor já registrado nem reativa pagamento REFUNDED.

A conciliação chama `SubscriptionsService.reconcileRefundedInvoiceInTransaction` depois de registrar REFUNDED, na mesma transação. O método valida vínculo do pagamento/fatura/assinatura e preserva janelas financiadas por outros pagamentos aprovados. `refundedAt` nessa chamada é o horário local da observação/conciliação; não se inventa uma data de restituição do provedor.

Estes caminhos constatam a situação retornada pelo provedor. Não implementam nem executam POST de estorno, débito recorrente, cancelamento automático de cobrança ou política de chargeback.

## Verificação

| Verificação | Resultado |
| --- | --- |
| TypeScript completo do backend | PASS, zero diagnósticos no snapshot final executado pelo agente A4. |
| Regressão das 11 áreas A4 | 28 suítes, 134 testes PASS; 71 testes condicionais separados como skipped. |
| PostgreSQL A4, executado pelo integrador fora da restrição de rede do sandbox | 29/29 PASS, `backend/coverage/a4-postgres-final.txt`. |
| Checkout após ajuste final do integrador para ausência de cobertura e início futuro | 17/17 PASS, `backend/coverage/a4-checkout-final.txt`. |
| Frontend TypeScript | PASS. |
| Frontend: recuperação e contratos comerciais | 10/10 PASS. |
| Build do frontend isolado | PASS; avisos existentes de tamanho do bundle e base Browserslist antiga permanecem. |
| `git diff --check` | PASS. |

Testes PostgreSQL cobrem duplicação concorrente, falha/rollback/recuperação, nova validade, replay, renovação no mesmo contrato, divergência financeira positiva e negativa, estorno parcial, integral antes/depois da aprovação, resumo atrasado, cancelamento manual, ciclo futuro estornado e ciclo histórico estornado com ciclo posterior ainda pago.

Os 71 skipped não são aprovação de integrações. Os 29 testes PostgreSQL foram executados separadamente com banco real exclusivo. Erro P1001 no sandbox foi distinguido de falha de negócio; somente a execução com acesso permitido ao loopback validou a integração.

Runner reproduzível: `backend/test/scripts/round2-commercial-postgres.ps1`. A guarda permite somente loopback, porta 55473 e banco `singulfit_macro_consolidated_a2`, usuário sintético `codex_a2`. Ele restaura variáveis no `finally` e não cria/migra bancos. Fixtures usam UUIDs próprios e limpam apenas seus registros.

## Integração restante e limites de aceite

1. B3/B4 ainda estavam em trabalho ao fechar A4. O integrador precisa validar a combinação final; este relatório não declara o produto inteiro pronto para tráfego pago.
2. Revalidar o consumidor `event-bus/integration-event-handlers.service.ts:processSubscriptionActivated` ao integrar B4. Um evento admitido antes de cancelamento/estorno pode ser consumido depois: antes de avisar ativação/renovação, conferir financiamento do ciclo e estado atual. `ActivationJourneyService.processUser` verifica status e fim do período, mas também precisa respeitar a ausência de cobertura atual quando só há janela futura. `SubscriptionLifecycleService.notifyActivated` não deve prometer continuidade imediata a partir apenas de `cycleNumber/reactivated`; informar início futuro ou suprimir aviso obsoleto. Esses arquivos compartilhados não foram alterados por este agente.
3. Navegação real em dispositivo, SDK/cartão, pagamento, webhook, estorno integral/parcial reais e recebimento WhatsApp continuam como aceite posterior delimitado. Os testes desta rodada não utilizam credenciais nem comprovam comunicação com o provedor real.
4. Renovação é manual, sem débito automático. Busca na landing/componentes/checkout não encontrou promessa de cobrança automática; os textos de ativação/polling automático foram mantidos. O CTA de renovação agora declara explicitamente a ausência de débito automático.
5. Páginas legais, arquivos B3/B4, schema, migrações, módulos e dependências não foram editados por A4. O frontend reutilizou dependências instaladas por junction autorizada; não houve instalação.

## Arquivos e propriedade

O manifesto exato dos 30 arquivos de produto/testes do bloco está em `backend/coverage/a4-file-manifest.txt` (ignorado pelo Git); este relatório é o 31º arquivo documental.

O integrador assumiu a conclusão de `subscriptions/subscriptions.service.ts`, `subscription-access.service.ts`, `paid-subscription-coverage.policy.ts`, `a4-paid-coverage.spec.ts` e `checkout/checkout.service.ts/.spec.ts` para resolver janelas/cotas e refund. O agente A4 preservou essas edições e encerrou as alterações concorrentes nesses caminhos.

Os demais caminhos abrangem Billing, PIX/cartão/Payments/Settlement, contratos PagBank, DTOs, testes A4 e frontend `Checkout.tsx`, API, armazenamento e hook de status. Nenhum commit foi criado por este agente; o integrador separará commits por bloco com caminhos explícitos.
