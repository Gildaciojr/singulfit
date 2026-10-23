# Plano de conclusão e lançamento do SingulFit

Data: 22/10/2026. Estado: rodada 1 implementada e integrada localmente; certificação registrada em rodada1-integrada-2026-10-22.md. Rodadas 2 e 3 pendentes; nenhuma publicação realizada.

## Objetivo e ponto de partida

Entregar um coach que compreenda linguagem natural, mantenha contexto e produza acompanhamento e planos úteis, com respostas claras quando precisar perguntar algo ou recuperar uma falha. A aprovação será feita pelo comportamento completo do produto, incluindo cadastro, pagamento, conversa, persistência e envio.

Base de código e última publicação comprovada na conversa: `70fc5ac`. Conferir novamente o estado antes de começar. O documento CLAUDE.md contém informações históricas de produção superadas por essa evidência; não usar seus SHAs antigos como destino de publicação.

Evidências que motivam o trabalho:

- Respostas naturais podem ser rejeitadas; negações podem produzir fatos contrários à mensagem e ser confirmadas indevidamente.
- Uma interpretação semântica pode esbarrar em uma segunda autorização dependente de vocabulário fechado.
- V15 repetiu tempos incompatíveis com o orçamento de cada fase após reparo. No incidente mais recente, V12 também falhou, com dez conflitos de representação da execução e sem reparo permitido para esse motivo.
- O pedido mais recente consumiu três chamadas de geração e terminou sem plano. Houve resposta registrada como SENT aproximadamente 130 segundos depois do horário associado ao pedido; SENT não comprova recebimento no aparelho.
- Há caminhos de ordenação que mantêm um usuário bloqueado por evento anterior morto, e caminhos de adiamento que deixam uma mensagem pendente com seu evento encerrado.
- Na verificação local: produção compila; a checagem completa tem 185 erros, sendo 184 em testes e um em prisma/seed.ts. Há testes locais com mocks incompletos e testes de PostgreSQL que falham ao construir o cliente mesmo quando deveriam ser ignorados.
- O erro genérico das mensagens proativas não distingue a causa da rejeição. A correção que informa limites ao modelo já está na base; seus efeitos devem ser medidos em execuções posteriores à publicação.
- Os achados comerciais incluem reaproveitamento de expiração de PIX vencido, retomada de checkout e atendimento à renovação com assinatura expirada.

Esta é a base de evidências para implementação e certificação. A auditoria não equivale a validação completa de todas as modalidades, das integrações externas ou de todos os casos de falha.

## Arquitetura que vamos buscar

1. Uma interpretação contextual por turno propõe intenção, domínio, fatos, negações, sujeito, referências, correções e perguntas pendentes. A saída tem contrato versionado e evidência ligada à mensagem original.
2. O backend valida identidade, vínculo com a conversa, autorização do efeito, assinatura, limites de uso, unidades, consistência e segurança. Uma interpretação válida não deve exigir novamente um verbo de uma lista fechada.
3. Fatos incertos ficam incertos. Inferência, ausência, negativa explícita e confirmação não se confundem. A ambiguidade gera uma pergunta curta que permita avançar.
4. O modelo escolhe e explica o conteúdo; uma representação estruturada única alimenta cálculo, persistência e apresentação. Tempos, séries, pausas, rodadas e progressões não têm versões contraditórias em campos diferentes.
5. Validação retorna motivo específico, caminho, valor encontrado, limite esperado e possibilidade de reparo. Texto legítimo não falha apenas por mencionar uma palavra proibida, sem análise do sentido.
6. Reparos são limitados e mantêm consentimento, equipamentos, restrições, propriedade e limites de uso. Alterar dose requer uma nova proposta validada; não reduzir ou renomear atividades silenciosamente para obter PASS.
7. A conversa informa início, andamento quando necessário e resultado final. Uma falha não deixa o usuário sem caminho para continuar.

Não vamos trocar todo o sistema por um framework novo, reescrever planos históricos ou retirar de uma vez todas as expressões regulares. Cada regra que impede uma resposta legítima será substituída com cobertura de comportamento. Reconhecimento simples e cálculos determinísticos continuam úteis.

## Organização: dois blocos por responsável em cada rodada

Cada rodada tem quatro blocos. Codex executa A1/A2, depois A3/A4, depois A5/A6. Claude executa B1/B2, depois B3/B4, depois B5/B6. Cada responsável implementa seus dois blocos com dependências respeitadas. Rodadas são integradas localmente; haverá um único candidato para publicação em produção.

### Rodada 1 — destravar o uso e tornar a base verificável

| Bloco | Responsável | Entrega | Critério de conclusão |
| --- | --- | --- | --- |
| A1 — Motor de treinos e reparo | Codex | Alinhar V15, representação V12, cálculos de tempo/dose/progressão, feedback de reparo e fallback. | Incidentes auditados reproduzidos com dados sintéticos; orçamento respeitado; conflitos corrigíveis tratados; falha real continua bloqueada; retomada e fallback preservam versão, propriedade e contabilização. |
| A2 — Compilação, testes e ambiente isolado | Codex | Corrigir os 185 erros; atualizar mocks; corrigir skip das integrações; montar execução reproduzível com PostgreSQL exclusivo de testes. | TypeScript completo e de produção sem erros; nenhum teste falha por variável ausente; integrações exigidas executadas no banco de testes; nenhum erro ocultado com ts-ignore, any amplo ou retirada de verificações. |
| B1 — Entendimento natural e perfil | Claude | Integrar interpretação contextual às intenções, autorização e aquisição de perfil. Tratar negação, correção, sujeito, números por extenso, horários, dias, equipamentos e modalidade. | Variantes naturais levam ao mesmo efeito legítimo; negativas não viram autorização ou fato positivo; dados ambíguos geram pergunta útil; pedido genérico de treino pergunta a modalidade para qualquer perfil, conforme orientação do proprietário. |
| B2 — Continuidade, envio e comunicação | Claude | Recuperação da ordenação, conclusão assíncrona, confirmação inicial, lembretes adiados e mensagens proativas. | Falha de um turno não bloqueia todos os turnos posteriores; toda solicitação admitida tem resultado recuperável ou terminal explícito; adiamento mantém uma nova tentativa; mensagens não se duplicam em retries locais; textos de fallback e gerados seguem critérios coerentes. |

Escopo detalhado de A1:

- Inspecionar os candidatos numéricos dos incidentes para distinguir falha do modelo, contrato ambíguo e rejeição indevida.
- Definir uma fonte de dose e tempo por atividade, incluindo lateralidade, séries, pausas, ciclos e rodadas. Quando não houver dados para estimar duração, registrar incerteza em vez de inventar precisão.
- Reavaliar a distribuição fixa entre preparação, principal e desaceleração; publicar uma política explícita e coerente com a sessão, em vez de aumentar tetos apenas para aprovar um exemplo.
- Corrigir a geração e o feedback de reparo para DOSE_EXCEEDS_AUTHORED_BUDGET, progressões incompatíveis e conflitos entre duração nativa e execução redundante.
- Distinguir erros bloqueadores e avisos no resultado e no resumo operacional.
- Testar V15 rejeitado -> reparo -> plano válido; V15 rejeitado -> fallback V12 válido; ambas as versões rejeitadas -> resposta terminal; retomada após interrupção em cada etapa.
- Manter planos e operações históricas vinculados à sua versão. V12 é mecanismo transitório de recuperação, sujeito aos mesmos requisitos de qualidade e segurança.

Escopo detalhado de B1:

- Aproveitar a camada semântica existente e impedir que um segundo filtro lexical anule uma interpretação contextual comprovada.
- Separar evidência da mensagem atual, referência a terceiro, citação, desejo futuro e confirmação de ação. Um plano no perfil não autoriza gerar outro.
- Reconhecer, por exemplo, “só tenho elástico”, “não tenho halteres”, “consigo três vezes na semana”, “tenho uns 45 minutos” e “às sete da noite”.
- Preservar o significado de “não posso segunda; terça e quinta posso” e de “não sou iniciante”.
- Não gravar saúde, alergia, limitação ou remoção de informação sensível como fato confirmado a partir de uma interpretação incerta.
- Interpretar correções e respostas curtas no contexto de uma pergunta vinculada, sem reaproveitar confirmação vencida ou de outra conversa.
- Tratar sinais urgentes e relatos negados ou de terceiros de maneira distinta, preservando a prioridade do atendimento urgente.

Escopo detalhado de B2:

- A confirmação de início deve ser rápida e persistida de modo que retries não a repitam. Meta local: agendamento em até 3 segundos após admissão, sem depender da duração da geração.
- Uma interrupção deve retomar o mesmo pedido. Ordenação exige recuperação ou encerramento auditado do turno anterior; marcar PROCESSED sem executar ou reconciliar seu efeito não é solução.
- Mensagem adiada deve ter evento futuro ou outra retomada persistente comprovada. Não enviar lembretes antigos em massa ao recuperar a fila; considerar validade e relevância.
- Texto proativo precisa de motivos de rejeição específicos. Corrigir o bloqueio de linguagem legítima e a diferença de regras entre mensagens geradas e fallback.
- Recebimento incerto pelo WhatsApp exige reconciliação compatível com a versão real do provedor. Não prometer entrega exatamente uma vez nem reenviar cegamente após aceitação externa.
- O resultado final deve explicar o próximo passo de maneira útil, sem expor códigos internos ou exigir que o cliente descubra a frase aceita.

### Rodada 2 — qualidade do acompanhamento e jornada comercial

| Bloco | Responsável | Entrega | Critério de conclusão |
| --- | --- | --- | --- |
| A3 — Qualidade por modalidade | Codex | Validar academia, CrossFit, casa/calistenia, corrida e caminhada; substituições, evolução, leitura e registros. | Planos coerentes com objetivo, nível, tempo, equipamentos e restrições; alternativas realmente executáveis; calendário, recuperação, progressão e explicação consistentes; revisão técnica de amostras. |
| A4 — Compra, renovação e acesso | Codex | Corrigir PIX vencido, retentativa e retomada do checkout, identidade da conta, acesso e caminhos de renovação. | Repetir pagamento não duplica cobrança ou conta; renovar preserva histórico; acesso expirado mantém atendimento comercial; estorno e cancelamento refletem corretamente no acesso. |
| B3 — Nutrição, memória e acompanhamento | Claude | Aplicar os mesmos princípios contextuais ao relato alimentar, quantidades, leitura/alteração de plano, metas e relatórios. | Relato não dispara geração indevida; correção atualiza o fato certo; dados desconhecidos não viram gramas/calorias inventadas; leitura não recria plano; relatório usa fatos e período corretos. |
| B4 — Operação, privacidade e diagnóstico | Claude | Correlacionar pedido -> geração -> plano -> resposta -> envio; medir erros, pendências, custo e latência; retirar conteúdo sensível dos logs. | Pendência relevante e dead letter aparecem no diagnóstico; alertas distinguem saúde do processo e saúde da jornada; coleta operacional dispensa texto integral e dados de saúde; termos e privacidade têm verificação de publicação. |

Detalhes de A3:

- Academia: seleção e divisão coerentes com solicitação, tempo e capacidade; volume e descanso compatíveis; execução e substituição claras.
- CrossFit: estrutura do WOD, relógio, scaling, equipamentos e movimentos compatíveis com o perfil; falha de representação não deve ser confundida com autorização de movimento.
- Casa/calistenia: distinguir corpo livre de material disponível; apoio externo só quando confirmado; opções para pouco espaço e tempo.
- Corrida/caminhada: separar meta futura de capacidade atual; respeitar cada trecho e o conjunto da sessão; separar as duas atividades em intervalados; não converter tempo em distância inventada.
- Modalidades menos comuns, mobilidade e recuperação: reconhecer o pedido, apresentar a cobertura disponível e obter os dados necessários, sem reinterpretar silenciosamente como outra modalidade.
- Alterações preservam o restante do plano e sua versão. “Mande de novo” continua sendo leitura; registrar treino não gera outro plano.
- A3 inclui avaliação da qualidade do conteúdo, além de aprovação do esquema e das regras. A1 entrega correção estrutural; A3 verifica a utilidade dos programas.

Detalhes de A4:

- Separar repetição idempotente de uma cobrança existente da criação autorizada de uma cobrança nova. Nova tentativa de PIX expirado precisa de validade nova e coerente.
- Retomar cadastro e checkout sem exigir outra conta com o mesmo e-mail/telefone.
- Verificar entrada e recuperação da conta que a experiência comercial promete. Sessão temporária de checkout não pode ser a única maneira de retomar uma compra.
- Tratar webhook repetido, atrasado e fora de ordem, falha do provedor, expiração, cancelamento, estorno e renovação; cada efeito deve ser idempotente.
- Definir e documentar o comportamento comercial efetivo: renovação manual, cobrança automática ou ambas. Se a oferta promete recorrência automática, implementar e validar a integração autorizada do provedor antes de anunciar essa modalidade. Não presumir suporte nem autorização de cobrança.
- A condição de aceite de compras inclui mensagem inicial, aquisição de perfil e primeiro valor entregue no WhatsApp.

### Rodada 3 — certificação, revisão e candidato único

| Bloco | Responsável | Entrega | Critério de conclusão |
| --- | --- | --- | --- |
| A5 — Certificação integrada | Codex | Rodar regressões e cenários completos de conversa, treino, nutrição e comércio; testar interrupções e retentativas. | Evidências ligadas ao SHA integrado; cenários críticos aprovados; relatório com cobertura, falhas, correções e riscos restantes; revisão dos blocos do Claude. |
| A6 — Pacote de publicação e retorno | Codex | Construir uma versão candidata imutável, verificar artefatos, configurações, schema e procedimento de retorno. | Um SHA e artefatos verificáveis; scripts limitados ao SingulFit; plano de backup e retorno; migrações, se necessárias, separadas e reversibilidade analisada. |
| B5 — Revisão independente | Claude | Revisar blocos do Codex e contratos entre componentes, procurando bypass, inconsistência, duplicação e perda de contexto. | Achados resolvidos pelo dono do arquivo; nenhuma pendência crítica ou alta; revisão inclui conclusão assíncrona e efeitos comerciais. |
| B6 — Aceitação da experiência | Claude | Validar onboarding, conversa, mensagens, landing/checkout, retomada e acompanhamento como cliente. | Linguagem agradável e curta; nenhuma instrução que exija vocabulário secreto; perguntas necessárias e contextualizadas; cliente encontra como continuar depois de erro ou expiração. |

## Propriedade dos arquivos e prevenção de conflitos

Antes de editar, registrar a lista de arquivos de cada bloco e atualizar essa lista quando o escopo mudar. Um arquivo tem um único dono por rodada.

| Primeira rodada | Arquivos e áreas principais |
| --- | --- |
| A1 / Codex | backend/src/workout/v2/: motor, compiladores, contratos de programa, prescrição, estratégias, schemas e testes próprios. Exceções abaixo. |
| A2 / Codex | prisma/seed.ts; infraestrutura de testes; fixtures e testes com erros fora dos arquivos ativos de A1/B1/B2; preparação do banco exclusivo de testes. |
| B1 / Claude | backend/src/context/profile-acquisition/; interpretação de conversa e evidência contextual em backend/src/conversation/; autorização semântica em workout-generation-authorization.policy.ts; integração de fatos no generate-workout-plan-v2-input.builder.ts quando necessária. Esses dois arquivos são exceções à propriedade de A1. |
| B2 / Claude | backend/src/activation/onboarding-ingress-order.ts; backend/src/event-bus/; backend/src/workers/; backend/src/ai/ai-recovery.service.ts; fluxo de entrega, mensagens proativas e execução da conversa em backend/src/automation/. |

Arquivos de módulo/injeção, contratos compartilhados e ligação com a IA exigem combinação antes da edição. O integrador Codex aplica alterações comuns de forma sequencial depois de receber o contrato acordado. Não substituir o arquivo de outro responsável por uma versão inteira.

Os testes de um arquivo ativo pertencem ao dono do bloco. A2 relaciona erros nesses testes e o dono os resolve; A2 corrige os demais. A rodada só fecha quando o conjunto integrado passa, mesmo que um bloco tenha terminado antes.

Preferir uma cópia de trabalho ou worktree por responsável e commits pequenos por bloco. Não trocar a branch da pasta que o outro está usando. Se houver uso da mesma pasta, a lista de propriedade acima é obrigatória. Nenhum push ou publicação pública faz parte deste plano.

Preservar alterações locais anteriores, especialmente migrations com diferenças de fim de linha, Terms.tsx, arquivos operacionais e arquivos ignorados. Não incluir pendências de outra frente em commits. A situação atual de CLAUDE.md deve ser atualizada pelo responsável por esse arquivo, sem publicar informações privadas do ambiente.

## Contratos a fechar antes das mudanças paralelas

- Interpretação: intenção e efeito propostos, mensagem de origem, evidência, polaridade, sujeito, referências, fatos e estado de confirmação, ambiguidade e pergunta necessária. Confiança declarada pelo modelo não substitui evidência ou autorização.
- Treino: dose única por atividade, relógio único por bloco, tempo estimável ou desconhecido, teto de progressão contextual e estrutura pública derivada dos fatos.
- Execução: identificador do pedido, fase, tentativa, versão, estado pendente ou terminal, prazo e motivo de falha. A confirmação inicial e a conclusão devem ter identidades distintas e idempotentes.
- Validação: código, gravidade, categoria, caminho, motivo, dado observado, limite esperado e classe de reparo. Não registrar texto integral do cliente para preencher esses campos.
- Mudanças inicialmente aditivas e compatíveis com leitores e operações históricos. Qualquer nova persistência deve ter necessidade demonstrada antes de propor migration.

## Como vamos verificar qualidade

### Conversa

- Corpus mínimo de 200 cenários, com variantes não usadas no desenvolvimento, erros de digitação, acentos, ordem diferente, múltiplas informações, negação, terceiros, correções, interrupção e retomada.
- Incluir frases reais reproduzidas com dados sintéticos. Exemplos: “pode preparar minha ficha?”, “consigo três vezes na semana”, “não tenho halteres, só elástico”, “não posso segunda; terça e quinta posso”, “não sou iniciante”, “tenho 45 minutos”, “às sete da noite”, “manda o treino de novo” e “quero renovar”.
- 100% dos casos críticos de consentimento, sujeito, segurança, propriedade e persistência corretos. Meta de pelo menos 98% de intenção e fatos corretos no corpus não crítico; ambiguidade genuína deve resultar em pergunta pertinente.
- Checar resposta útil e continuidade, não apenas o rótulo da intenção. Testar resistência a instruções do cliente que tentem ignorar limites ou dados de outra pessoa.

### Planos e integrações

- Primeiro: fixtures e provedores simulados, sem custo externo. Depois: bateria de provedor real em ambiente isolado, com chave de teste, número de chamadas e teto de gasto apresentados antes da execução pelo proprietário.
- Bateria inicial planejada: pelo menos dez perfis por modalidade principal, em três repetições, separando resultados sem reparo, com reparo, com fallback e com pedido de esclarecimento. Registrar modelo e versão efetivamente usados.
- Meta inicial de aceite: pelo menos 98% de aprovação após reparo no conjunto de solicitações válidas e pelo menos 95% por modalidade. Essa meta é para a bateria medida; não representa garantia estatística sobre qualquer mensagem futura.
- 100% dos planos aprovados respeitam os requisitos obrigatórios de propriedade, autorização, equipamentos, restrições, unidades e consistência. Conteúdo que exige dados ausentes deve gerar pergunta, sem inventar o dado para elevar a taxa de aprovação.
- Avaliar duração, volume, progressão, recuperação, execução e utilidade por amostra, com revisão técnica do conteúdo. Passar no JSON não comprova excelência do treino ou da orientação nutricional.
- Exercitar interrupção do worker, resposta tardia, falha transitória, repetição do webhook, duplicação do pedido, recusa do modelo e aceitação externa seguida de falha ao salvar o envio.
- Medir latência de admissão, confirmação inicial, geração, reparo e envio; chamadas e tokens por pedido; aprovação, rejeição indevida, esclarecimentos, repetição de perguntas e respostas finais. Definir prazo de conclusão a partir da medição e tratá-lo explicitamente.

### Condições para considerar a versão pronta

- TypeScript completo, build de produção e testes exigidos sem falhas. Integração ignorada não conta como integração aprovada.
- Nenhum defeito crítico/alto aberto; nenhum bloqueio indefinido por turno anterior; nenhuma gravação contrária à mensagem nos cenários críticos.
- Cadastro -> pagamento -> webhook -> boas-vindas -> perfil -> primeiro plano ou orientação -> acompanhamento testado por completo, incluindo falhas.
- Renovação, acesso expirado, cancelamento e estorno com comportamento validado conforme a oferta comercial.
- Logs e diagnósticos úteis sem segredos, telefones completos ou dados de saúde; termos e política de privacidade publicados e revisados no fluxo real.
- Mesmo SHA certificado no pacote de release. Nenhuma alteração posterior sem repetir as verificações afetadas.

## Publicação única, com ativação controlada

“Subir tudo de uma vez” significa integrar os blocos em uma única versão certificada. A ativação para todos os clientes acontece após conferir essa versão com as contas de teste, sem exigir outro build.

1. Congelar o candidato integrado e registrar SHA, artefatos, configurações e resultados. Revalidar qual versão está realmente em produção.
2. Preparar build limpo a partir do commit, preservando checksums das migrations históricas. Conferir hashes na origem e no destino.
3. Executar preflight limitado aos serviços e banco do SingulFit. Preparar backup e procedimento de retorno. Não tocar em outros projetos, volumes ou redes compartilhadas.
4. Se houver migration nova, apresentar a alteração e sua necessidade; aplicar pelo procedimento específico depois da aprovação exigida pelas instruções do repositório. Não executar migrate reset/db push.
5. Apresentar o candidato verificável ao proprietário. A publicação em produção depende da aprovação final prevista em CLAUDE.md; nenhuma autorização é solicitada para tarefas locais rotineiras já incluídas no escopo.
6. Publicar a mesma imagem certificada nos serviços necessários, com rollback para a última versão efetiva. Respeitar a janela do relatório semanal descrita nas instruções locais.
7. Validar compra/conversa/treino/retomada com contas de teste e conferir efeitos persistidos e aceitação pelo provedor, distinguindo-os do recebimento no aparelho.
8. Abrir os recursos certificados para os clientes por configuração, com critérios objetivos de continuar ou reverter. Áudio tem gate próprio se entrar na oferta.
9. Observar tráfego real controlado por pelo menos 24 horas antes de ampliar investimento em aquisição. O relatório semanal requer evidência do seu ciclo real, além dos testes com relógio controlado; recurso ainda não validado fica fora da ativação geral.

O retorno deve considerar compatibilidade de schema e configuração, não apenas a tag da imagem. Uma migration incompatível exige estratégia própria antes da publicação.

## Entrega obrigatória de cada bloco

- O que o cliente passa a conseguir fazer e qual incidente foi resolvido.
- Lista exata de arquivos e commits do bloco, dependências e contratos alterados.
- Testes executados, cenários cobertos e resultado completo em caso de falha.
- Limitações, comportamento quando o provedor falha, impacto em chamadas/latência e em dados persistidos.
- Evidência de que não houve alteração em produção ou em outros projetos durante a implementação local.

O bloco não termina com “o prompt foi melhorado” ou apenas com teste isolado aprovado. Termina quando seu comportamento de aceite foi demonstrado e integrado.

## Primeiro encaminhamento ao Claude

Executar somente B1 e B2 da rodada 1. A1 e A2 ficam com o Codex. Ler este plano antes de editar, fechar os contratos de interpretação/execução e respeitar as exceções de propriedade dos arquivos. Preservar pendências existentes. Não publicar, ativar GLOBAL, alterar dados de produção nem executar migration nesta etapa. Entregar commits por bloco, testes e interfaces alteradas para integração local.
