# SingulFit — rodada 1 integrada localmente

Data: 22/10/2026. Base: `70fc5ac`. Branch: `codex/singulfit-a1-a2`. Referência de código e testes: `5af3543`; o commit posterior deste relatório altera somente documentação.
Checkout: `.codex-a1-a2`, dentro da pasta original. O checkout original do Claude e a VPS não foram alterados por esta integração.

## O que foi entregue

- **A1 / motor:** cálculos compartilhados de duração conhecida; orçamento de fase e limites de progressão retornam valores numéricos ao reparo. O schema das novas gerações evita uma segunda dose contraditória em atividades com relógio nativo. O reparo V12 para esse conflito exige que somente `prescription.execution` passe a `null`; qualquer outra mudança reprova. As demais validações continuam aplicadas.
- **A1 / retomada:** novas operações V15 registram a identidade que permite fallback. Retomadas após espera e após persistir a rejeição V15 podem seguir para V12, sob a flag existente. Pedidos históricos sem o marcador não adquirem essa permissão. V12 continua com operação e validação próprias.
- **A2:** correção dos 185 erros de TypeScript, atualização dos mocks e fixtures e inicialização das integrações apenas quando habilitadas. Adicionados executores de testes com PostgreSQL exclusivo e variáveis restauradas ao terminar.
- **B1 / Claude:** confirmação de modalidade para qualquer perfil em pedido genérico; uso da interpretação já produzida pelo modelo nas continuações para autorizar o efeito, mantendo evidência e vínculo ao pedido. Respostas de perfil reconhecem mais formas naturais de duração, horários, frequência, dias e equipamentos.
- **B2 / Claude:** encerramento auditado de turnos mortos para liberar os seguintes, confirmação inicial de geração, avisos solicitados, reagendamento do mesmo evento de entrega adiada e motivos específicos de rejeição das mensagens proativas.
- **Revisão integrada:** corrigidos negação em listas com vírgulas, pedido para terceiro omitido da citação curta e reabertura administrativa de turno já encerrado. Acrescentadas regressões. Testes com banco de ordenação passaram a contar somente a auditoria do evento daquele caso.

O motor não aumenta tetos para aprovar uma resposta, não inventa cadência para converter repetições em segundos e não reescreve planos históricos. Validação de contrato e execução controlada não comprovam, sozinhas, a qualidade de um programa gerado pelo provedor real.

## Integração dos trabalhos

| Origem | Commit integrado |
| --- | --- |
| Codex A1 | `1b7b17d` |
| Codex A2 | `362b394` |
| Claude `ad435b4` | `32a866c` |
| Claude `8b25009` | `ab7ff73` |
| Claude `0420249` | `9196c4b` |
| Claude `9b96e1b` | `360aff8` |
| Correções da revisão | `f09aa97` |
| Certificação PostgreSQL semanal | `63ef26b`, `5af3543` |

Houve um conflito em `coach.service.spec.ts`: foram preservados o acesso tipado corrigido em A2 e o texto de hidratação com uma pergunta do Claude. As alterações locais anteriores em Terms e migrations permanecem no checkout original.

## Evidências

- TypeScript completo e de produção: sem erros após a integração e as correções da revisão.
- Bateria integrada antes da revisão final: 359 suítes, 6.260 testes aprovados; 27 suítes / 382 testes ignorados na execução padrão.
- Dez integrações de nutrição, cotas, concorrência e relatório semanal: 83 testes aprovados em uma execução conjunta.
- Ordenação com PostgreSQL real: 36 testes aprovados, incluindo turno morto, continuação do atendimento e recusa de reabertura terminal.
- Regressões adicionais de linguagem e autorização: 7 suítes / 214 testes aprovados. Outbox unitário: 10 testes aprovados.
- Integração semanal de treinos com PostgreSQL: 35 testes aprovados; 5 casos ignorados por dependerem de arquivos externos de evidência ausentes. As verificações de relógio leem de volta os segundos apresentados, incluindo `1min15` e `1min30`; a dose de AMRAP é verificada junto com a instrução do circuito.
- **Bateria final: 360 suítes / 6.274 testes aprovados; zero falhas.** Na execução padrão, 27 suítes / 382 testes ficaram ignorados. Desses casos, 154 foram executados nas três baterias PostgreSQL separadas descritas acima; os demais 228 não foram certificados nesta rodada. Isso inclui os cinco casos semanais dependentes de evidência externa.

Os testes usam dados sintéticos, provedor e transporte controlados. Nenhuma chamada paga à OpenAI ou mensagem real de WhatsApp foi executada. Os resultados extensos estão em `backend/coverage/round1-*.txt`, ignorados pelo Git. Não somar testes de repetições como se fossem casos distintos.

## Reproduzir

No diretório `backend` deste checkout, com as dependências presentes:

```powershell
npx tsc --noEmit -p tsconfig.json
npx tsc --noEmit -p tsconfig.build.json
npx jest --runInBand
./test/scripts/round1-postgres.ps1
./test/scripts/round1-durable-postgres.ps1 -Suite Ordering
./test/scripts/round1-durable-postgres.ps1 -Suite Workout
```

As integrações exigem o contêiner local exclusivo `singulfit-a2-certification-20261022`, etiqueta `codex.scope=singulfit-a2-tests`, publicado apenas em `127.0.0.1:55473`. Bancos descartáveis: `singulfit_macro_consolidated_a2` e `singulfit_workout_weekly_a1`, ambos com as 70 migrations existentes aplicadas. O segundo é separado para os testes semanais exigirem ausência de usuários externos às fixtures. O usuário `codex_a2` e a senha dos executores são exclusivos desses testes e não são credenciais de produção. Os executores não criam bancos nem aplicam migrations.

## O que permanece para as próximas rodadas

1. **A3 / Codex:** qualidade dos programas por modalidade, substituições, calendário e apresentação. Avaliar saídas reais com limites de custo definidos e cenários de academia, crossfit, casa e corrida. Os testes desta rodada usam respostas controladas.
2. **A4 / Codex:** retomada de checkout, validade de novo PIX, renovação e eventos comerciais repetidos/fora de ordem, conforme o plano geral.
3. **B3 / Claude:** nutrição, memória e acompanhamento. **B4 / Claude:** operação, privacidade e diagnóstico, conforme o plano geral. Manter também no backlog as lacunas de B1: o contrato novo `TurnInterpretation` ainda não substitui todos os caminhos de entrada; fatos no pedido inicial continuam usando reconhecedores antigos; o corpus de 200 variantes inéditas ainda está pendente.
4. **A5/A6/B5/B6:** certificação completa do produto, revisão cruzada e preparação do candidato único de publicação. Não liberar tráfego pago com base apenas na aprovação dos testes locais desta rodada.

Limitações específicas a acompanhar: a confirmação inicial e o aviso de turno encerrado dependem de `DAILY_COACH` habilitado; a geração prossegue se o aviso não puder ser agendado. O fallback respeita a flag atual e a identidade marcada, sem reabrir todo job histórico que falhou. Ainda falta validar o recebimento e a experiência no WhatsApp real, além das integrações comerciais externas.

Nenhuma publicação, alteração de flags da VPS, migration de produção, limpeza de cliente ou reenvio de mensagens reais foi realizado. A integração está em uma branch local separada; o próximo trabalho deve partir dela para preservar A1/A2 e as correções cruzadas.
