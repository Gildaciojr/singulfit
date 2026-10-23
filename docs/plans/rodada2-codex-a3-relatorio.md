# Rodada 2 — entrega Codex A3

23/10/2026. Checkout `.codex-a1-a2`, branch `codex/singulfit-a1-a2`. Implementação local; nenhuma publicação, alteração de flags ou chamada a cliente/provedor real.

## Defeitos corrigidos

- **Dose de circuitos:** novas operações V15 não reduzem silenciosamente séries em circuitos repetidos. Preservam a prescrição recebida, relatam a ambiguidade com caminho e limites numéricos e usam o reparo limitado existente. Violações de segurança continuam agregadas; uma ambiguidade estrutural não esconde intensidade inadequada. A política `PRESERVE_AUTHORED_V1` fica no contexto durável; operações históricas não marcadas mantêm o contrato anterior.
- **Experiência por modalidade:** admissão V15 com `MODALITY_V1` não transporta automaticamente experiência de academia para CrossFit. Ausência de experiência específica requer esclarecimento; evidência explícita atual continua utilizável. Compatibilidade V9–V12 foi mantida após regressões específicas.
- **Substituição localizada:** rejeita origem duplicada e troca apenas de maiúsculas/espaços; preserva a prescrição tipada e impede corrida virar caminhada por substituição de exercício. Calendário e demais atividades permanecem preservados.
- **Duração:** considera o mínimo mensurável de repetições com sustentação e a execução por lado. Não inventa cadência nem duplica relógios nativos; incerteza permanece indicada.
- **Leitura e apresentação:** “ontem” usa o dia civil anterior no fuso do cliente; “treino depois” usa o cursor de próximo treino. Apresentação compacta preserva descanso, esforço, intervalos, sustentação e medidas também no aquecimento e volta à calma.

## Verificação

- Regressão `src/workout/v2`, `src/workout-knowledge`, `src/workout-reasoning`: **53 suítes e 1.539 testes aprovados**, 7 suítes/80 testes ignorados por suas condições existentes. Log local ignorado: `backend/coverage/a3-final-workout.txt`.
- Persistência/retomada no PostgreSQL local exclusivo: **35 aprovados, 5 ignorados**. Executor `backend/test/scripts/round1-durable-postgres.ps1 -Suite Workout`; log `backend/coverage/a3-weekly-postgres-final.txt`.
- Casos novos em `a3-*`: circuitos, calendário/fusos, prescrição compacta, duração, experiência, mutação e seis perfis autorais de modalidade (academia, academia iniciante, casa, CrossFit, corrida e caminhada), incluindo equipamento incompatível em casa.
- Compilação TypeScript completa do backend sem erros na árvore de trabalho combinada; a certificação final deve ser repetida após congelamento de B3/B4.

## Limites e integração pendente

- Fixtures determinísticas comprovam os contratos exercitados; não certificam a qualidade de todas as respostas futuras do GPT nem entrega real no WhatsApp. Essa aceitação permanece na etapa integrada.
- O builder de treino já tem uma ligação local experimental com a interpretação contextual de B3 para impedir que equipamentos de terceiros virem restrições do cliente. Essa ligação e a alteração correspondente em `workout-declared-profile-facts.spec.ts` ficam fora do commit A3 enquanto a fonte de B3 está em edição. Não reaplicar ou sobrescrever o arquivo inteiro.
- `docs/plans/rodada2-contratos-integracao.md` detalha a origem da experiência quando a aquisição muda a modalidade e o encaminhamento semântico de “ontem”. São critérios explícitos da integração B3/A5, ainda não certificados de ponta a ponta.
- O marcador durável de dose é salvo no início da execução durável. Um processo encerrado entre a criação inicial do job e essa gravação requer cobertura adicional na certificação de falhas; não foi declarado resolvido por estes testes.
- A3 não remove validadores de propriedade, equipamento, dose, tempo, intensidade ou autorização. O objetivo é preservar significado e reparar contradições, sem aceitar uma prescrição contraditória.

## Arquivos do bloco

Fontes em `backend/src/workout/v2`: compiler semanal, engine, context builder/contract, readiness, política nova de experiência, política de mutação, estimador de duração, reader e formatter. Testes `a3-*`, `workout-weekly-program-engine.spec.ts` e `workout-v15-saray-replay.spec.ts`. O commit do builder inclui somente a marca de experiência; a ligação com B3 permanece separada.
