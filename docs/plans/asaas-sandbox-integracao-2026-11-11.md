# Asaas Pix — integração de teste, 11/11/2026

## Evidência real já obtida

O proprietário criou e aprovou uma cobrança no Asaas Sandbox e executou a consulta local. Resultado: `status: RECEIVED`, `received: true`. A conferência valida ID da cobrança, cliente, referência externa, modalidade PIX e valor bruto. A chave não foi enviada ao chat, gravada no código nem usada pelo agente.

## Implementação desta etapa

- Provider `ASAAS` adicionado ao schema com migration aditiva, ainda não aplicada em produção.
- Liquidação compartilhada com o fluxo existente de fatura, assinatura e outbox. Entrada PagBank preservada; entrada Asaas usa busca estrita por provider, método, referência e ambos os IDs da cobrança.
- `POST /api/v1/payments/asaas-sandbox/pix`: exige sessão do usuário, cria fatura inicial ou de renovação, reserva a tentativa local antes de chamar a API e retorna QR Code. Uma falha inconclusiva não repete o POST remoto automaticamente. Tentativa sem ID remoto exige conciliação.
- `POST /api/v1/webhooks/asaas-sandbox`: exige token próprio em `asaas-access-token`, com comparação em tempo constante. O corpo do evento não autoriza o acesso: apenas fornece o ID para consultar a cobrança canônica na API. Uma falha de consulta/liquidação não é respondida como sucesso.
- Eventos repetidos passam pela liquidação serializável já existente, que publica os eventos de aprovação/ativação uma única vez quando há mudança financeira. Esses eventos alimentam a jornada e o WhatsApp existentes. Isso ainda requer prova de integração com PostgreSQL nesta rodada.
- Ativação é bloqueada fora de banco local chamado exatamente `singulfit_asaas_sandbox`, fora dos hosts localhost/127.0.0.1, com NODE_ENV=production, sem flag explícita ou com credencial sem prefixo de Sandbox. Os clientes criados no Asaas por esse endpoint são fixtures fictícias, sem email/telefone e com notificações desligadas; não é um cadastro de pagadores reais.
- Nenhuma mudança na landing page, cobrança de produção, VPS ou dados financeiros antigos. Alterações anteriores de recuperação de senha e textos locais não foram incluídas nesta implementação.

## Configuração para o próximo teste

Usar um backend local separado, PostgreSQL exclusivo com schema/migrations do projeto e base `singulfit_asaas_sandbox`. Não copiar usuários nem dados de produção.

- `ASAAS_SANDBOX_ENABLED=true`
- `ASAAS_SANDBOX_API_KEY`: inserir privadamente, nunca em código/log/chat.
- `ASAAS_SANDBOX_WEBHOOK_TOKEN`: segredo aleatório próprio, no mínimo 32 caracteres, diferente da API key.
- `DATABASE_URL`: somente o banco local exclusivo acima.
- `NODE_ENV`: development/test, nunca production.

Ainda não registrar webhook no painel: falta preparar e validar o servidor de teste e sua URL. Não usar a URL de produção PagBank.

## Validação e bloqueios

- 36 testes passaram em sete suítes: cliente HTTP, isolamento, autenticação do webhook e regressão de pagamentos PagBank/PIX/cartão.
- Integração financeira no PostgreSQL: **34 testes passaram**, incluindo aprovação Asaas concorrente/repetida com uma ativação e dois eventos, rejeição de cobrança divergente sem alteração da fatura e regressão PagBank.
- Ponte completa de teste no banco `singulfit_asaas_sandbox`: **35 testes passaram**. O cenário adicional cria o Pix pelo novo serviço, repete o pedido sem criar segunda cobrança remota, recebe uma notificação falsa de pagamento com a API ainda pendente (não ativa), depois aceita duas notificações simultâneas e uma repetição com a API recebida. Resultado: fatura PAID, assinatura ACTIVE, um PAYMENT_APPROVED e um SUBSCRIPTION_ACTIVATED. A API é simulada nesse teste; PostgreSQL, fatura, liquidação e outbox são reais.
- Executor reproduzível: `backend/test/scripts/round3-asaas-postgres.ps1`, que atesta contêiner e porta exclusivos antes de acessar o banco de teste. A soma dos números acima não representa casos únicos: a suíte financeira se repete nos dois bancos.
- O problema anterior do Docker foi resolvido após reinício. Foi iniciado somente `singulfit-a2-certification-20261022`, conferindo o label `codex.scope=singulfit-a2-tests` e a porta 127.0.0.1:55473. O banco macro estava sem tabelas; as migrations versionadas completas foram aplicadas somente aos bancos locais exclusivos. Não foi usado db push nem removido outro banco/volume.
- A prova atual de recebimento foi externa ao banco do SingulFit; não prova a entrega no WhatsApp.

## Antes de produção

Esta implementação é deliberadamente restrita ao Sandbox. Ainda faltam conciliação robusta de resultado remoto inconclusivo, estornos totais/parciais Asaas e notificações fora de ordem, rastreio durável dos eventos Asaas/reprocessamento, política de expiração e data canônica por ciclo, adaptação do checkout para só Pix e homologação completa do WhatsApp. O caminho atual de estorno Asaas lança erro explícito e bloqueia a homologação produtiva; não substitui o tratamento financeiro já existente no PagBank.

A cobrança Sandbox confirmada não deve ser vinculada manualmente a uma fatura de cliente real. A ativação local já foi comprovada com provedor controlado. Para comprovar a cadeia externa, o próximo pagamento real de Sandbox deverá ser criado pelo novo endpoint a partir de uma assinatura fictícia no banco isolado, com webhook HTTP autenticado. A entrega ao WhatsApp ainda exige teste próprio e autorização para envio à conta piloto.

Referências: [Pix](https://docs.asaas.com/docs/cobrancas-via-pix), [retries e idempotência](https://docs.asaas.com/docs/retries-e-idempot%C3%AAncia), [Sandbox](https://docs.asaas.com/docs/sandbox), [webhooks](https://docs.asaas.com/docs/about-webhooks).
