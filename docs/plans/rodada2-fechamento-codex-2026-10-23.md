# Fechamento local A3/A4 e verificação da combinação atual

23/10/2026. Checkout `.codex-a1-a2`, branch `codex/singulfit-a1-a2`.

## Estado conferido

A3 foi registrado pelo Codex em `de4ef9a`. Durante a interrupção, os commits do Claude acrescentaram B3/B4, revisão B5 e o registro de A4. O checkout foi reencontrado limpo em **`7a6273ddb7628efb833518b3a74a74a8f610cc1c`**. Este fechamento usa esse estado, em vez de reaplicar alterações antigas ou criar outro commit dos mesmos arquivos.

Sequência relevante: `b29da5f` B3; `3b2e17f` B4; `d9ce8c4` leitura de ontem; `da3d160` experiência ao mudar modalidade; `c6221ea` revisão; `6ec1aee` A4 e builder A3/B3; `7a6273d` correções de revisão e arquivos restantes de settlement/armazenamento do checkout.

Os relatórios A3/A4 anteriores descrevem seus respectivos snapshots. Os números abaixo são uma execução nova na combinação atual. Nenhum servidor de produção, pagamento, provedor de IA ou WhatsApp real foi utilizado. Não houve migração, alteração de flags ou publicação.

## Verificação repetida pelo Codex

| Verificação | Resultado no estado `7a6273d` | Log local ignorado em `backend/coverage/` |
| --- | --- | --- |
| TypeScript completo do backend | PASS, zero erros | `round2-close-types.txt` |
| Treinos, conhecimento/raciocínio, 11 áreas comerciais, event-bus, ativação, áudio e Evolution | **102 suítes / 2.011 testes aprovados**, 14 suítes / 213 testes ignorados | `round2-close-regression.txt` |
| Liquidação comercial no PostgreSQL local exclusivo | **29/29 aprovados** | `round2-close-commercial-pg.txt` |
| Programa semanal e retomada no PostgreSQL local exclusivo | **35 aprovados / 5 ignorados** | `round2-close-workout-pg.txt` |
| TypeScript do frontend, `tsconfig.app.json` | PASS | `round2-close-front-types.txt` |
| Recuperação de checkout e contratos comerciais do frontend | **10/10 aprovados** | `round2-close-front-tests.txt` |
| Build Vite do frontend | PASS; aviso de bundle acima de 500 kB permanece | `round2-close-front-build.txt` |

Os testes condicionais ignorados não contam como aprovação. As duas suítes PostgreSQL foram executadas separadamente, com os executores que restringem o destino aos bancos locais exclusivos de teste. Não somar indiscriminadamente esses números: existem cenários condicionais também descobertos pela regressão geral.

O teste de frontend foi empacotado localmente para Node com a configuração de ambiente vazia; suas chamadas HTTP são simuladas. A primeira tentativa de empacotamento falhou por interpretação de argumento no PowerShell; após corrigir a passagem do argumento, os dez testes passaram. Isso não foi uma falha funcional do checkout.

## O que já entrou na combinação

- Preservação de doses V15 com reparo limitado, contexto histórico preservado, duração por lado/sustentação, leitura de calendário e apresentação de prescrições.
- Compra e renovação manual, validade nova de PIX, retomada de conta/tentativa, liquidação transacional, repetição/concorrência, estorno comprovado e cobertura/cota por ciclo pago.
- A ligação A3/B3 antes pendente no builder já está registrada em `6ec1aee`; a referência semântica a ontem entrou em `d9ce8c4`.
- A revisão do Claude retirou carga herdada de exercício substituto, acrescentou veto de terceiros, alerta de pagamento duplicado, guarda de cobertura atual no consumidor de ativação e alternativa para `randomUUID`. Esses commits passaram na regressão acima. Isso não substitui os casos de integração adicionais descritos abaixo.

## Pendências para a próxima implementação e aceite

1. **Experiência qualificada por outra modalidade (H1-A).** A mudança de modalidade já invalida o nível salvo no perfil, mas `declaredExperience` ainda lê o texto completo. “Sou avançado na academia, quero CrossFit” precisa fornecer experiência apenas da academia e provocar esclarecimento sobre CrossFit. Falta corrigir a interpretação no builder e testar aquisição/retomada completas. Não declarar o problema integralmente resolvido pelo teste isolado da política.
2. **Ativação e avisos depois de estorno.** A guarda nova impede consumir ativação sem acesso atual. Ainda é necessário comprovar o ciclo específico: um evento de ciclo estornado não pode anunciar renovação apenas porque outro ciclo dá acesso. Cobertura exclusivamente futura hoje suprime o aviso; falta comunicar a data de início pelo fluxo apropriado. A jornada periódica de ativação também precisa ser exercitada independentemente do consumidor do event-bus.
3. **Compatibilidade dos dados atuais da VPS (H2).** Antes de publicar, executar somente leitura para comparar a cobertura exigida pelo código com faturas e pagamentos existentes, incluindo a regra exata de pagamento atrasado. Não modificar contas manuais/cortesia nem supor que os dados atuais possuem esse vínculo.
4. **Pedido PagBank com várias cobranças (M1).** Hoje a ambiguidade é rejeitada. Falta definir e testar a seleção pelo vínculo local do pagamento e o diagnóstico operacional da ambiguidade, sem escolher uma cobrança arbitrária.
5. **Recuperação de conta e clareza dos próximos passos.** Falta recuperação de senha ou canal de atendimento verificado no formulário; falha terminal determinística de treino precisa oferecer ajuste útil. Revisar linguagem de esforço e prescrições incompletas, além da experiência móvel.
6. **Aceite externo e operação.** Falta provar pagamento/webhook/estorno e entrega no aparelho em ambiente delimitado, medir geração real V15/V12, concluir páginas legais e tratar a decisão comercial sobre renovação paga dentro de período já iniciado. Testes sintéticos não demonstram esses resultados.

Essas pendências estão identificadas em `rodada3-claude-b5-revisao-parcial.md`, `rodada2-claude-b3-b4-relatorio.md` e `rodada2-contratos-integracao.md`. O último documento conserva o histórico dos contratos; o estado mais recente é o descrito aqui e nos commits, não a frase antiga de que todos esses arquivos continuam sem integração.

**Conclusão do escopo desta execução:** implementação local A3/A4 registrada e regressão da combinação atual aprovada. A certificação integral de lançamento permanece aberta pelos itens acima. Este documento não autoriza nem realiza publicação na VPS.
