# SingulFit — atualização do backend após 3050db3

## Preparação local

- Conferir o SHA completo com `git rev-parse HEAD` em codex/integracao-agente-local. Revisar o diff contra 429b59a e o estado do repositório. Após autorização, enviar somente essa branch e confirmar o SHA remoto.
- Exportar o diretório backend do commit com git archive em uma pasta nova. Construir para linux/amd64 com a revisão completa em org.opencontainers.image.revision e tag singulfit-backend:workout-<sha7>. Conferir o build e comparar SHA256 do docker save antes e depois do transporte para /opt/singulfit/release-builds/workout-<sha7>.
- Efetuar ensaio de restauração e migrations em PostgreSQL isolado antes da janela. Verificar que o cliente Prisma anterior consegue ler registros com os novos valores de CoachProfileAcquisitionField. Se falhar, preparar uma imagem de retorno compatível antes do corte.

## Conferência na VPS

1. Usar o projeto Compose singulfit-production. Conferir labels de projeto e serviço nos quatro contêineres e no PostgreSQL. Parar o procedimento se o backend divergir de workout-3050db3 ou se os arquivos Compose divergirem entre serviços.
2. Obter a cadeia completa em com.docker.compose.project.config_files do backend-api e o diretório em com.docker.compose.project.working_dir. Usar os arquivos na mesma ordem e /opt/singulfit/backend/.env.production. Preservar os overrides de PagBank, Asaas e as flags. Guardar IDs das imagens em uso e a configuração anterior em arquivo privado.
3. Gerar um último override apenas de image para migrate, backend-api, worker-ai, worker-outbox, worker-automation. Comparar os modelos Compose resolvidos localmente no servidor, sem imprimir segredos. Abortar se houver diferenças além das cinco imagens, alteração de rede, volume, porta ou banco.
4. Interromper a admissão de pedidos no SingulFit, drenar os trabalhos e executar [o gate obrigatório](workout-async-release-gate.md). Exigir zero pendências antigas. Impedir nova admissão até terminar. Parar apenas os quatro serviços da aplicação.
5. Fazer pg_dump -Fc do banco singulfit no contêiner singulfit-production-postgres-1 com umask 077 e caminho exclusivo em /opt/singulfit/backups. Conferir pg_restore -l e checksum. Exigir 71 migrations completas e nenhuma falha pendente. Verificar as duas adições de enum 20261223190000 e 20261223200000.

## Corte e retorno

- Com a cadeia conferida, executar Compose run --rm --no-deps migrate. Conferir 73 migrations concluídas. Em falha, examinar o estado antes de qualquer repetição.
- Executar Compose up -d --no-deps --no-build --pull never backend-api worker-ai worker-outbox worker-automation. Conferir SHA, saúde da API, reinícios, filas e logs de cada serviço. Validar a recusa e a entrega de duas sessões em conta controlada antes de reabrir o tráfego.
- Se houver falha, manter a admissão fechada e usar a cadeia anterior com a imagem de retorno validada nos mesmos quatro serviços. Conferir saúde, filas e perfil. As novas opções do enum permanecem no banco. Uma restauração integral requer decisão própria e análise das gravações posteriores ao backup.
- Escopo exclusivo do backend. Evitar down, prune, remoção de volumes, reinício do Docker e alterações em proxy compartilhado.
