# Rodada 2 — divisão de trabalho Codex e Claude

Data: 23/10/2026. Base conferida: `a1fb802`, branch `codex/singulfit-a1-a2`, checkout `.codex-a1-a2`.
O commit acrescenta o relatório do Claude sobre a integração já validada. Não reaplicar os quatro commits antigos da rodada 1.

## Entregas

| Responsável | Bloco | Resultado esperado |
| --- | --- | --- |
| Codex | A3 — qualidade por modalidade | Academia, crossfit, casa/calistenia, corrida e caminhada: tempo, equipamentos, restrições, progressão, calendário, substituição, leitura e registro coerentes. |
| Codex | A4 — compra, renovação e acesso | PIX expirado com nova validade, retomada de checkout e identidade, renovação preservando histórico, eventos repetidos e fora de ordem sem duplicação de efeitos. |
| Claude | B3 — nutrição, memória e acompanhamento | Relato e correção alimentar contextualizados; quantidades desconhecidas permanecem desconhecidas; leitura não gera plano; alteração afeta o alvo certo; memória e relatórios usam fatos, proprietário e período corretos. |
| Claude | B4 — operação, privacidade e diagnóstico | Correlacionar pedido, geração, persistência e envio; distinguir falha, espera e conclusão; medir latência e custo; reduzir exposição de conteúdo sensível; verificar pendências das páginas legais. |

## Pendências anteriores que entram no trabalho do Claude

Não considerar B1/B2 universalmente concluídos apenas porque seus testes passaram.

1. **Como primeira etapa de B3**, mapear entrada inicial, continuação e resposta de perfil. Integrar a interpretação contextual validada aos caminhos ainda dependentes de reconhecedores fechados, incluindo fatos embutidos no pedido inicial (`productive-profile-facts`). Aproveitar a infraestrutura atual; não criar um segundo motor paralelo. Efeito e fato precisam de evidência literal, vínculo com a mensagem, sujeito e polaridade. Não resolver a limitação apenas aumentando listas de palavras.
2. Cobrir primeiro as falhas reproduzidas: recusa, terceiros, citação parcial, correção e listas negadas. Não gravar como fato positivo algo que foi negado ou que pertence a outra pessoa; incerteza relevante pede esclarecimento. Preservar confirmação de dados sensíveis e autorização de efeitos.
3. Ampliar o corpus para pelo menos 200 casos comportamentais, com variantes que não sejam mera cópia das regras. Incluir pedidos sem verbos canônicos, erros de digitação, respostas curtas contextualizadas, números por extenso, negação, correção, terceiros e ambiguidades. Medir o caminho produtivo, além de funções isoladas. Recalcular a cobertura atual: o relatório cita 37 casos anteriores às seis regressões adicionais de listas.
4. **Em B4**, resolver a dependência dos avisos transacionais em `DAILY_COACH`, ou apresentar o bloqueio concreto e o contrato necessário. Desligar lembretes cotidianos não deve impedir resposta a uma solicitação admitida. Preservar assinatura, propriedade, deduplicação e mecanismos explícitos de interrupção global de transporte. Não habilitar lembretes do cliente como forma de liberar um aviso solicitado.
5. WhatsApp real e provedor real permanecem como aceitação posterior identificada. Simulação não comprova recebimento no aparelho nem qualidade do conteúdo produzido ao vivo.

## Propriedade de arquivos nesta rodada

As áreas abaixo incluem os respectivos testes. Ler outras áreas é permitido; alterar arquivo de outro dono requer primeiro um contrato de integração. O integrador Codex aplica ligações comuns sequencialmente.

### Codex A3

- `backend/src/workout/**`, `backend/src/workout-knowledge/**`, `backend/src/workout-reasoning/**`.
- Exceções reservadas à integração: `workout/v2/workout-generation-authorization.policy.ts` e `workout/v2/generate-workout-plan-v2-input.builder.ts`.
- Os novos testes `a1-*` da rodada anterior continuam com Codex; Claude pode referenciá-los e propor casos adicionais.

### Codex A4

- `backend/src/checkout/**`, `billing/**`, `pagbank/**`, `payments/**`, `subscriptions/**`, `entitlements/**`, `usage/**`, `auth/**`, `users/**`, `webhooks/**`.
- Frontend da compra, cadastro, login, pagamento e conta, incluindo seus serviços e testes. Excluir páginas legais e componentes genéricos compartilhados até combinar o arquivo exato.
- `activation/**` não está automaticamente incluído: ajustes na ligação pagamento → ativação entram pela integração, preservando a ordenação corrigida.

### Claude B3

- `backend/src/nutrition/**`, `diet/**`, `nutrition-knowledge/**`, `nutrition-reasoning/**`.
- `backend/src/responses/nutrition-*`, `backend/src/context/**`, `backend/src/conversation/**`, `backend/src/longitudinal/**`, `backend/src/longitudinal-coaching/**`.
- `backend/src/automation/**`, exceto `workout-async-completion.service.ts`, reservado ao Codex. B4 pode alterar a mesma área somente após B3 liberar cada arquivo; um arquivo tem um único editor ativo.
- Excluir módulos/injeção, esquemas Prisma e interfaces compartilhadas das edições paralelas até combinar o contrato.

### Claude B4

- `backend/src/observability/**`, `backend/src/operations/**`, `backend/src/event-bus/**`.
- Novos instrumentos de diagnóstico com dados sintéticos e documentação própria.
- Páginas `frontend/src/pages/Terms.tsx` e `PrivacyPolicy.tsx`: primeiro conferir o diff pendente no checkout original; registrar achados e propor alterações separadas, preservando o trabalho anterior. Não substituir a versão local modificada por uma cópia antiga da worktree.
- Logs dentro dos arquivos A3/A4 continuam pertencendo ao Codex: entregar o contrato de campos e a lista exata de pontos de chamada para aplicação pelo integrador. Não editar todos os arquivos do backend para padronizar logs.

### Integração reservada ao Codex

- Os dois arquivos de treino excepcionados acima; `backend/src/ai/**`, `workers/**`, `activation/**`, módulos/injeção e tipos compartilhados entre os blocos.
- `backend/prisma/schema.prisma`, `backend/prisma/migrations/**`, manifests/lockfiles e executores compartilhados de testes não serão alterados por blocos em paralelo. Necessidade nova deve vir com justificativa e proposta delimitada.
- Antes de editar um arquivo compartilhado, registrar: caminho, problema, entrada/saída ou campos novos, compatibilidade histórica, efeito sobre autorização/uso e teste de integração esperado. Claude pode continuar nos arquivos de sua propriedade enquanto o contrato é alinhado.

## Forma de trabalhar e entregar

- Conferir branch e estado antes de começar. Não trocar a branch do checkout que o outro está usando. Não fazer reset, limpeza global, instalação de dependências compartilhadas ou adicionar todos os arquivos ao Git.
- Como os dois podem usar `.codex-a1-a2`, respeitar a propriedade acima e separar commits por bloco com lista explícita de arquivos. Um teste falhando em arquivo ativo de outro bloco é comunicado ao dono; não substituir o arquivo inteiro por uma versão anterior.
- Manter versão e comportamento dos planos históricos, propriedade do usuário, idempotência, assinatura e limites de uso. Reprovar uma saída contraditória continua correto; reparar deve resolver a contradição, não retirar sua verificação.
- Trabalhar localmente com fixtures e bancos exclusivos. Não usar dados, chaves, mensagens ou cobranças reais. Publicação e testes externos continuam em uma etapa posterior delimitada; esta rodada não publica na VPS nem altera suas flags.
- Não desativar testes nem afrouxar assertions para obter aprovação. Corrigir expectativa antiga somente com evidência do comportamento previsto, mantendo a verificação do efeito relevante.
- Ao entregar cada bloco, registrar: arquivos alterados, defeito reproduzido, resultado esperado, correção, testes executados, casos ignorados, limitações e contratos de integração pendentes. Não confundir quantidade de testes com cobertura de todas as jornadas.
- O integrador executará a checagem completa de TypeScript, regressões e integrações apropriadas na combinação final dos quatro blocos.

## Critérios mínimos de aceite do Claude

- Uma frase alimentar não cria nem substitui um plano sem autorização; uma correção afeta o registro certo e não duplica ingestão.
- Quantidade ou alimento desconhecido não ganha valor inventado; fatos e memória de outro usuário nunca entram na resposta.
- Leitura, geração, alteração e registro continuam efeitos distintos, inclusive após pergunta de perfil e retomada.
- Corpus ampliado verifica decisões do caminho produtivo, com negação e sujeito preservados.
- Diagnóstico permite seguir a identidade opaca do pedido até seu resultado e despacho, sem precisar coletar texto integral, telefone completo, credenciais ou dados de saúde nos logs.
- Estados pendentes e terminais são distinguíveis. Métricas de geração/aplicação/envio não declaram sucesso de entrega antes da evidência correspondente.
- Avisos solicitados têm tratamento próprio e idempotente, com os bloqueios legítimos preservados. Falhas e dependências não resolvidas ficam explícitas no relatório.

Referências: `plano-lancamento-singulfit-2026-10-22.md`, `rodada1-integrada-2026-10-22.md`, `rodada1-claude-b1-b2-relatorio.md`.
