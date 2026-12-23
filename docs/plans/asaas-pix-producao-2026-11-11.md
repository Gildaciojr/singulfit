# Asaas Pix — piloto publicado, 11/11/2026

> Estado histórico: o proprietário solicitou posteriormente a volta ao PagBank. Novas compras agora usam Pix e cartão PagBank; admissão Asaas OFF. Consulte `pagbank-restaurado.md` para configuração e evidências atuais.

## Resultado publicado

Publicado na VPS o backend `singulfit-backend:asaas-8f23a17`, revisão `8f23a17e679833202014cc2a938ad8bb8af44bc0`, e o checkout somente Pix. A chave oficial foi validada por GET na VPS e depois dentro da própria imagem candidata. Nenhuma credencial foi exibida ou enviada ao chat.

O webhook produtivo foi criado no Asaas: `https://api.singulfit.com.br/api/v1/webhooks/asaas`, ID `2c7620fe-e131-4ae5-927a-892b69e4b365`. A API confirmou URL, habilitação e eventos configurados. Um evento não financeiro propositalmente ignorado comprovou resposta HTTP 200 com token correto, sem criar fatura ou ativação.

O piloto continua limitado ao WhatsApp informado pelo proprietário. Na verificação final, esse número já tinha uma conta e assinatura ACTIVE; o teste com ele é de renovação e preserva o perfil. Um teste de primeiro cadastro/boas-vindas precisa de outro número controlado pelo proprietário e habilitado na lista. Nenhum pagamento ASAAS existia no banco ao fim da verificação. Pagamento real e entrega final no WhatsApp ainda dependem do teste pessoal do proprietário.

## Escopo

Novas compras por Pix no checkout existente passam a usar Asaas quando `PAYMENTS_PIX_PROVIDER=ASAAS`. O cadastro, as faturas, as regras de ciclo, o ledger de acesso e a jornada WhatsApp existentes são reutilizados. Nenhum cartão é criado ou criptografado nesse modo: tanto a criação quanto a chave pública são bloqueadas no servidor. O seletor do checkout apresenta somente Pix.

O provedor antigo permanece disponível para consultar/processar eventos de cobranças PagBank históricas. Não se convertem pagamentos antigos em Asaas nem se cria um novo ciclo por simples repetição de notificação.

## Implementação

- `AsaasGateway`: destinos HTTPS fixos para Sandbox e Produção, credenciais separadas, timeout e redirecionamento bloqueado. O modo produtivo exige chave produtiva e habilitação explícita. Sandbox exige banco separado e ambiente não produtivo.
- `AsaasPaymentsService`: reserva persistida antes de criar cobrança, vínculo por usuário/fatura/referência/cliente Asaas/valor/ambiente, consulta de recuperação depois de resposta remota inconclusiva. Se não há evidência suficiente, bloqueia nova criação e exige conciliação; nunca repete cegamente um POST.
- A validade do QR Code vem do Asaas. Cobrança local antiga só é liberada para nova tentativa após consultar o provedor e comprovar estado não pago. `CONFIRMED`, que ainda aguarda disponibilização, não autoriza nova cobrança.
- `POST /api/v1/webhooks/asaas`: autentica o token próprio, aceita IDs opacos com os caracteres usados pelo Asaas, persiste o evento reduzido e a tarefa do outbox na mesma transação e responde 200 depois de gravar. Não persiste nome, CPF, cartão ou corpo completo do evento.
- O worker-outbox consulta a API canônica. Uma notificação RECEIVED ainda não refletida na API falha e fica disponível para retry; não é perdida como evento ignorado.
- Estornos somam somente itens `DONE` do array `refunds`. Pendentes/cancelados não são tratados como dinheiro devolvido. Estorno integral revoga somente a cobertura sem financiamento; parcial mantém a regra comercial já usada pelo sistema e registra `asaasRefund`. Um recebimento atrasado não restaura um ciclo integralmente estornado.
- A liquidação usa as transações serializáveis e o outbox existentes. Os testes cobrem notificação repetida e concorrência, incluindo uma única ativação.
- A data de pagamento da API, quando fornecida apenas como dia, é interpretada às 00h de Brasília. Não se inventa uma precisão de segundos que o provedor não retorna. Renovações preservam a regra de ciclos existente.

## Configuração privada e piloto

O usuário executou `asaas-private-config.sh` na VPS. Foi confirmada somente a permissão `600 root` de `/opt/singulfit/backend/.env.asaas`; o conteúdo não foi exibido nem copiado para o repositório. A chave não precisa ser enviada ao chat.

O arquivo contém modo de Produção, cartão desligado, token próprio aleatório do webhook, email de avisos informado pelo proprietário e lista de telefone piloto. A admissão de novas cobranças produtivas fica `ALLOWLIST`. Outros clientes não conseguem criar cobranças Asaas até uma liberação explícita; a conciliação de pagamentos existentes continua ativa. `GLOBAL` exige uma segunda autorização `ASAAS_GLOBAL_AUTHORIZED=true`.

O override `backend/deploy/asaas-pilot.override.yml` acrescenta esse arquivo privado aos quatro serviços da aplicação e exige imagem candidata explícita. O arquivo base de ambiente permanece na sequência Compose. A imagem da tarefa de migration também é a candidata. As flags de treino, áudio e relatório semanal não são alteradas por esse override.

## Validação

- Integração financeira PostgreSQL: 39 testes passaram no banco local exclusivo, com migrations reais completas e provedor HTTP controlado. Inclui fila durável, retry de consistência eventual, criação remota com resposta perdida, estornos parciais/totais e estorno antes da aprovação.
- Suítes unitárias específicas de gateway, roteamento, isolamento, autenticação, PagBank e ambiente passaram. Logs ficam em `backend/coverage/asaas-production-unit.txt` e `asaas-final-repair.txt`; são execuções sobrepostas, não somar como testes únicos.
- A regressão ampla final passou: **386 suítes e 6.803 testes aprovados**, com 421 testes ignorados por requisitos específicos de ambiente. O mock antigo de ConfigService foi corrigido para uma configuração real, sem afrouxar o bloqueio produtivo. Logs amplos inicial e final permanecem preservados.
- Backend TypeScript/build e frontend TypeScript/build passaram. A imagem foi construída do commit exato, excluindo alterações locais anteriores de recuperação de senha e contato. O frontend final também passou na checagem de `tsconfig.app.json` antes do build.
- Shell e Python do configurador privado passaram na verificação sintática, sem execução local de segredos. O script transferido também passou em `bash -n` na VPS.

## Infraestrutura e corte executado

Antes do corte, a produção estava em `singulfit-backend:rc-70fc5ac`, revisão `70fc5acb8ffdde01b9eb17bc8c273e86c9513cc5`. O frontend é servido de `/opt/singulfit/frontend/dist`; a API pública é `https://api.singulfit.com.br`. A localização `/` desse host encaminha à API em 3100; a localização especial Evolution em 3180 não captura a nova rota Asaas.

O corte criou backup do PostgreSQL e do frontend, parou somente os quatro serviços da aplicação, comprovou `LEGACY_INFLIGHT_ZERO`, aplicou somente `20261111190000_asaas_provider`, iniciou os quatro serviços candidatos e comprovou API viva/revisão correta. PostgreSQL e outros projetos não foram reiniciados. Não foram criadas cobranças reais nem enviado WhatsApp pelo agente nesta etapa.

- Backup do banco: `/opt/singulfit/backups/pre-asaas-8f23a17-20261111.dump`.
- Backup do frontend: `/opt/singulfit/release-builds/asaas-pilot-20261111/frontend-before-8f23a17.tgz`.
- Pasta operacional: `/opt/singulfit/release-builds/asaas-pilot-20261111`.
- SHA-256 do pacote da imagem: `9ed279806ad5edb4a5395bf61f0aafc5f97727f541166b368fbfb3ce3267a847`.
- SHA-256 do frontend publicado: `4de84adfb34f0d01bfe43fe726047110a37536b806003ddb5af4a1e2d52d6f81`.
- SHA-256 do snapshot de preservação da landing: `44864bc399eb12ef4680a757c050cbb1f49e94ab776ad9003b2c3ca5dc244d99`.

A comparação de componentes encontrou diferenças de conteúdo entre seis componentes públicos da landing na VPS e a branch local, além de diferenças normais Windows/Linux em outros arquivos. Para preservá-la, o pacote final foi montado a partir do commit e recebeu o snapshot atual dos componentes HowItWorks, Testimonials, Guarantee, Pricing, Header e Footer da VPS, antes de compilar. Os fontes ativos da landing no servidor não foram sobrescritos. O HTML foi trocado atomicamente e os ativos antigos foram mantidos. Não publicar cegamente um build da árvore local, que também contém alterações pré-existentes de outro trabalho: reproduzir o commit com o snapshot versionado por hash na pasta operacional.

A conferência no navegador público mostrou plano Basic de R$ 29,90, cadastro, consentimentos inicialmente desmarcados e somente Pix disponível. Nenhum formulário foi preenchido ou enviado pelo agente.

## Roteiro aplicado e próximo teste

1. Construir e identificar imagem/backend e pacote/frontend, com hashes e fontes definidos. Confirmar preservação da landing. Verificar documentos vinculados ao checkout: ainda há referência ao CNPJ antigo, que o proprietário informou não possuir mais; isso precisa ser alinhado antes da divulgação pública, sem inventar dados pessoais.
2. Validar a credencial de produção sem cobrança: CLI `dist/cli/asaas-configure-webhook.js --credentials-only`, usando o ambiente privado da imagem candidata. Nenhum segredo é impresso.
3. Backup do banco e do frontend atual. Confirmar os quatro contêineres e compose do projeto SingulFit, revisão antiga e imagem candidata. Nenhum comando deve selecionar serviços por wildcard ou afetar outros projetos.
4. Coordenar a interrupção temporária da admissão antiga e executar o gate em `backend/docs/operations/workout-async-release-gate.md`. Só migrar se o gate for zero, com workers antigos parados/drenados. Erro de consulta ou legado em andamento bloqueia o corte; não terminalizar jobs para forçar aprovação.
5. Aplicar a migration aditiva ASAAS e iniciar somente os quatro serviços com a configuração candidata e o override Asaas. PostgreSQL e outros projetos não são recriados. Verificar saúde, revisão e configuração uniforme dos quatro serviços.
6. Publicar o checkout preservando os demais componentes e com backup/reversão do HTML/ativos. Não remover os ativos antigos durante o piloto.
7. Conferir a rota pública; executar a CLI do webhook sem `--apply` para checar e, depois, com `--apply` para criá-lo. Se já existe webhook na mesma URL ou houve resposta inconclusiva, revisar no painel em vez de criar duplicado. O script não sobrescreve webhooks existentes.
8. O proprietário acessa a landing, escolhe o plano, faz cadastro/login e realiza pessoalmente o pagamento. O agente não faz transferências nem paga a cobrança. Conferir recebimento, evento persistido, liquidação, ciclo e entrega no WhatsApp. Conta já ativa deve usar renovação e preservar o perfil; não apagar a conta para simular um cliente novo.
9. Só liberar GLOBAL depois de comprovar o piloto e o canal de suporte/documentos. Não iniciar tráfego pago com a etapa externa ainda pendente.

## Retorno seguro

Após gravar pagamentos ASAAS, retornar à imagem antiga rc-70fc5ac não é rollback compatível: o Prisma antigo não conhece o novo enum. O primeiro recurso de contenção é manter a versão nova e definir `ASAAS_ROLLOUT_MODE=OFF`, bloqueando novas cobranças sem perder a conciliação de recebimentos/estornos. Não remover o enum nem registros financeiros para voltar uma versão. Qualquer retorno completo exige uma imagem compatível com o schema e com os eventos já persistidos.

Referências primárias: [cobranças Pix](https://docs.asaas.com/docs/cobrancas-via-pix), [webhooks](https://docs.asaas.com/docs/about-webhooks), [eventos](https://docs.asaas.com/docs/webhook-para-cobrancas), [estornos](https://docs.asaas.com/docs/estornos), [criar webhook](https://docs.asaas.com/reference/criar-novo-webhook).
