# Fechamento local e preparação do lançamento — 24/10/2026

## Decisão

As correções desta rodada estão implementadas no checkout isolado `.codex-a1-a2`, branch `codex/singulfit-a1-a2`. A produção continua em **rc-70fc5ac**. Não houve deploy, alteração de configuração, migrations, cobrança, estorno nem envio de mensagem a clientes na VPS nesta rodada.

O proprietário confirmou áudio desde o lançamento, renovação respeitando os ciclos e uso do contato atendimento@singulfit.com.br, ainda em criação. Informou Blackstore e CNPJ 52.820.702/0001-15. Em seguida pediu para preservar os depoimentos e não fazer novas alterações na landing page; essa orientação foi respeitada. Nenhuma autenticidade de depoimento foi presumida nesta entrega.

## Correções entregues

### Treinos e compreensão

- Experiência agora é interpretada por modalidade e por pessoa. Ser avançado em musculação não torna alguém avançado no CrossFit; frases sobre outra pessoa não alteram o perfil do cliente.
- Negação, correção e contradição são consideradas. Quando falta evidência suficiente, o fluxo pede confirmação em vez de copiar um nível antigo.
- A modalidade solicitada no pedido atual prevalece sobre atividades históricas mencionadas na mesma frase.
- A projeção auxiliar legada não impede um pedido atual confirmado só porque o leitor antigo considera o histórico ambíguo. A exceção é restrita a pedido identificado e confirmado; contratos legados continuam protegidos.
- Os contratos de prescrição e segurança permanecem ativos. Esta rodada não converte resposta inválida em treino aprovado e não promete compreensão perfeita de toda frase possível.

### Pagamentos, renovação e ativação

- A ativação valida o pagamento, a fatura, a assinatura e o ciclo **do próprio evento**, incluindo titularidade, estados atuais, plano/usuário ativos e vigência.
- A prova é revalidada antes de enviar aviso agendado. Um estorno posterior não é mascarado por outro ciclo válido do mesmo cliente.
- Ciclo futuro pago recebe aviso com data de início, sem iniciar onboarding se não houver cobertura atual. A rotina periódica também verifica cobertura do registro canônico.
- Avisos antigos de ativação sem referência verificável de ciclo são cancelados no despacho; não se deve reenviá-los cegamente.
- Duas cobranças aprovadas para a mesma fatura mantêm o acesso idempotente e registram `DUPLICATE_PAYMENT_REQUIRES_REFUND`. O registro exige tratamento financeiro; o sistema não realiza estorno automático nesta entrega.
- Pedidos PagBank com múltiplas cobranças usam a cobrança local identificada, sem escolher a primeira. Ambiguidade sem vínculo suficiente fica registrada como falha para investigação, sem liquidar outra cobrança.
- A regra de datas dos ciclos foi preservada conforme orientação do proprietário.

### Cadastro e experiência de compra

- Novo cadastro exige aceite dos termos e consentimento específico para os dados de saúde informados. As duas caixas começam desmarcadas; o backend exige booleano `true`, sem aceitar texto equivalente.
- A evidência do consentimento e suas versões é gravada na mesma transação que cria a assinatura pendente. Não foi fabricado consentimento para contas antigas.
- Login e renovação de conta existente não recebem a exigência indevida de novo cadastro.
- Checkout recebeu apoio ao login por e-mail, retorno ao início, links reais dos documentos e alternativa de cópia manual do PIX.
- Termos e privacidade receberam as informações fornecidas e descrição compatível com os fluxos revisados. Foi preservada a referência a Uruana–GO da alteração local anterior. Não foi inventado endereço comercial.
- A navegação dos documentos de volta às seções da página inicial foi corrigida antes da instrução mais recente de congelar a landing. Nenhuma nova mudança será feita nela sem nova solicitação.

## Evidência de validação

Os números abaixo são execuções distintas, com sobreposição de casos: **não somá-los como total de testes únicos**. Logs locais estão em `backend/coverage/`, ignorados pelo Git.

| Verificação | Resultado |
|---|---|
| Regressão ampla backend | 379 suítes, 6.742 testes passaram; 414 ignorados |
| Casos afetados pela última proteção de ativação/despacho | 79 passaram, 2 suítes |
| Experiência/modalidade e contratos relacionados | 400 passaram, 8 suítes |
| Consentimento e PagBank/webhook | 30 passaram, 4 suítes |
| Integrações macro em PostgreSQL local | 83 passaram, 10 suítes |
| Conversas/incidentes em PostgreSQL local | 119 passaram, 1 ignorado |
| Ordenação/recuperação em PostgreSQL exclusivo, com CHECKs | 36 passaram |
| Comercial/estornos/cobrança duplicada, versão final | 32 passaram |
| Programa semanal em PostgreSQL local, versão final | 35 passaram, 5 ignorados |
| TypeScript backend e frontend | Sem erros |
| Build Nest e build Vite | Passaram |
| Prévia de celular, 390 × 844 | Cadastro sem excesso lateral; consentimentos desmarcados; apoio ao login e navegação aos planos verificados |
| Compose dos dois overrides preparados | Sintaxe/configuração válida; não aplicado |

A regressão ampla precedeu a última proteção adicional de usuário ativo/vigência no helper de ativação; os testes afetados e o comercial com banco real foram repetidos depois. Testes ignorados exigem ambiente/capacidades específicas e não equivalem a aprovação desses caminhos.

As simulações de conversa reproduzem vários dias/turnos dentro de um teste. O executor usa 30 segundos para o cenário completo, mantendo as assertivas. Isso não é meta de latência de resposta do produto. O teste de ordenação passou a usar banco separado `singulfit_ordering_a2`: o banco macro contém eventos de outras suítes que interferem em testes que reivindicam a fila inteira. A preparação desse banco usa o schema e os dois CHECKs da migration existente `20261013210000_onboarding_ingress_order`; `db push` sozinho não cria CHECKs. Nenhuma migration do projeto foi alterada.

## Áudio: confirmação real do provedor

Foi realizada uma única execução autorizada com conteúdo sintético, sem dados de clientes, banco ou WhatsApp: duas chamadas, uma para produzir a amostra de voz e outra para transcrever usando o gateway compilado em produção.

- Frase: “Olá. Quero um treino em casa. Tenho vinte minutos e dois halteres.”
- Transcrição: “Olá, quero um treino em casa. Tenho 20 minutos e dois halteres.”
- Resultado: aprovado; transcrição em 3.716 ms; 302.444 bytes; 82 tokens contabilizados.
- Estimativa da transcrição: US$ 0,00017375. A geração da amostra teve cobrança separada; o endpoint não retornou o valor exato. Este número não representa o custo total das duas chamadas.
- Modelo compatível testado: `gpt-4o-mini-transcribe-2025-12-15`. O teste não ativou áudio para usuários.

O modelo compatível tem encerramento anunciado para 26/02/2027. A migração para o sucessor exige adaptar a contabilidade por duração: o gateway atual rejeita esse tipo de cobrança. Não basta trocar o nome do modelo. Confirmar novamente datas e preços antes do deploy. Referências: [modelo](https://developers.openai.com/api/docs/models/gpt-4o-mini-transcribe), [preços](https://developers.openai.com/api/docs/pricing), [transcrição](https://developers.openai.com/api/docs/guides/speech-to-text).

## Estado observado na VPS, sem escrita

- Quatro serviços da aplicação em rc-70fc5ac, sem reinícios na coleta. API e PostgreSQL tinham healthcheck aprovado; os três workers não possuem healthcheck Docker definido.
- V15 em ALLOWLIST para duas contas nos serviços API, outbox e AI. **Worker de automação estava sem esse modo e sem a lista**, uma divergência a corrigir no deploy.
- Relatório semanal em CANARY para duas contas; áudio desligado por ausência de modo/modelo.
- Cobertura financeira: duas assinaturas ativas; uma legada sem obrigação de ledger e outra coberta no momento da consulta; nenhuma lacuna encontrada nessa coleta.
- Gate legado de treinos: zero operações em andamento no instante da consulta. Repetir o gate com entrada antiga bloqueada durante o corte; a fotografia atual não elimina a necessidade de drenar.
- Últimos sete dias: treinos com 6 falhas e 2 conclusões; texto com 13 falhas e 23 conclusões. Esses dados são anteriores ao candidato e não comprovam o resultado dele em produção.
- Sem dead letters na janela consultada; duas automações pendentes, sem conclusão de que estavam atrasadas; três mensagens enviadas. Não calcular taxa de entrega misturando eventos de tipos diferentes.

As coletas usam transação somente leitura, tempo limitado e saída reduzida. Não imprimem credenciais nem conteúdos de saúde. Scripts versionados: `launch-configuration-preflight.cjs`, `launch-operations-preflight.cjs` e `launch-paid-coverage-preflight.{cjs,sh}`.

## Sequência restante antes da divulgação

1. Construir a imagem a partir dos commits desta branch e identificar o artefato exato, hash e rollback. Publicar frontend e backend compatíveis na mesma janela: o cadastro antigo não envia os novos consentimentos.
2. Rever o compose efetivo da VPS e anexar `backend/deploy/launch-canary.override.yml` aos arquivos existentes. Ele uniformiza os quatro serviços e exige imagem/IDs de piloto explícitos. Não substitui volumes, banco nem projetos vizinhos.
3. Executar o gate documentado em `backend/docs/operations/workout-async-release-gate.md`, drenar trabalho legado e repetir preflights de schema, cobertura, configuração e operação. Não ativar consumidor novo com legado em andamento.
4. Validar no WhatsApp das contas piloto: academia, casa, CrossFit e corrida; pedido genérico, troca de modalidade, experiência distinta, correção de perfil, segurança, geração completa, falha comunicada e entrega final. Validar envio de áudio real pelo WhatsApp, transcrição, limites e continuação da conversa. A chamada sintética do provedor não cobre download de mídia/Evolution nem todo o caminho do cliente.
5. Confirmar fluxo de cadastro → pagamento → uma ativação → mensagem → onboarding; renovação sem reiniciar perfil; estorno suprimindo aviso; duplicidade sinalizada. Não criar cobranças reais sem autorização específica.
6. Testar envio e recebimento de atendimento@singulfit.com.br antes de divulgar esse contato. Endereço comercial completo ainda não foi informado; não há dado inventado nos documentos. Dados legais e tratamento de revogação/contas antigas continuam exigindo verificação do responsável.
7. Após evidência do piloto, aplicar o override global preparado, repetir a comparação dos quatro serviços e acompanhar falhas, fila, entregas, latência e custo. Só então iniciar tráfego pago. A configuração global pronta não é evidência de funcionamento global.

Os overrides são artefatos de preparação, **não um comando completo de deploy aprovado**. O rollback deve considerar código, configuração, trabalhos duráveis e compatibilidade entre frontend/backend. Não executar um rollback de imagem com tarefas novas em andamento sem seguir o gate operacional.

## Limites conhecidos

- Replay durável com entrada congelada foi preservado. Reconstruir um pedido histórico usando texto que hoje conflita com as regras de segurança pode parar na preparação antes de buscar um resultado antigo; não foi demonstrado um caminho de produção que exija remover essa proteção.
- Ordem PagBank sem identificação suficiente entre várias cobranças exige reconciliação; o sistema não adivinha o pagamento correto.
- Acesso legado sem ledger continua com a regra de compatibilidade existente; não foi convertido silenciosamente em cadastro novo.
- Os resultados sustentam a entrega local e a preparação do piloto. Não sustentam promessa de inteligência infalível, ausência absoluta de falhas ou liberação imediata de tráfego pago.

Referências usadas para revisar os textos já autorizados: [LGPD](https://www.planalto.gov.br/ccivil_03/_ato2015-2018/2018/lei/l13709.htm), [CDC](https://www.planalto.gov.br/ccivil_03/leis/l8078compilado.htm) e [comércio eletrônico](https://www.planalto.gov.br/ccivil_03/_ato2011-2014/2013/decreto/d7962.htm). Esta revisão técnica não certifica conformidade jurídica.
