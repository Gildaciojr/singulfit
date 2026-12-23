# Checkout PagBank restaurado

Por solicitação do proprietário, que voltou a usar o CNPJ homologado no PagBank, novas compras foram devolvidas ao PagBank com Pix e cartão. Este registro substitui a configuração comercial do piloto Asaas; não desfaz as correções funcionais do backend.

## Produção

- `PAYMENTS_PIX_PROVIDER=PAGBANK`, `CREDIT_CARD_PAYMENTS_ENABLED=true`, `ASAAS_ROLLOUT_MODE=OFF`, `ASAAS_GLOBAL_AUTHORIZED=false` nos quatro serviços.
- Override adicional: `/opt/singulfit/release-builds/pagbank-restored/pagbank.override.yml`. Deve permanecer depois do override do piloto Asaas na sequência Compose.
- Mantida a imagem compatível `singulfit-backend:asaas-8f23a17`. O nome da imagem não determina o provedor: a configuração acima seleciona PagBank.
- Token, chave pública e URL produtiva PagBank existentes foram preservados. Uma consulta autenticada GET a um pedido histórico retornou sucesso, sem gerar cobrança.
- Banco tinha zero pagamentos Asaas no momento da restauração. Não houve exclusão de dados, reversão de migrations ou alteração de ciclos, usuários, perfis ou assinaturas.
- Credenciais e webhook Asaas foram preservados para compatibilidade; sua admissão de novas cobranças está OFF. O webhook PagBank existente permanece em `/api/v1/webhooks/pagbank`.
- Backup do banco, índice anterior e lista Compose anterior em subpasta `before-*` de `/opt/singulfit/release-builds/pagbank-restored`.
- Somente os quatro serviços da aplicação SingulFit foram recriados. PostgreSQL e outros projetos não foram reiniciados.

## Checkout e fontes

O seletor original com Pix e cartão foi recuperado do commit `f7d8d90`. A publicação foi compilada em pasta isolada a partir de `8f23a17`, substituindo apenas Checkout.tsx pela versão anterior e aplicando o mesmo snapshot de seis componentes da landing preservado na publicação Asaas. Alterações locais anteriores de recuperação de senha e contato ficaram fora da publicação.

Artefato: `frontend-pagbank.tgz`, SHA-256 `feaef951d831c22d420c154905e8ed8aeb142bb44899686119f1bbd1df4e7a24`. Índice público referencia `/assets/index-D2McSoB5.js`. Os ativos anteriores foram preservados e o índice substituído atomicamente. Não compilar/publicar cegamente as outras alterações locais pendentes.

## Evidências e limite da validação

Frontend TypeScript e build passaram. Cinco suítes financeiras selecionadas passaram com 23 testes, incluindo seleção explícita PagBank com Asaas OFF, Pix, cartão, gateway e webhook PagBank. Na VPS, configuração efetiva foi conferida nos quatro serviços; API saudável. Checkout e API públicos responderam HTTP 200; o pacote público contém o seletor de cartão restaurado.

Nenhuma nova compra foi realizada pelo agente. Um pagamento pessoal pelo checkout ainda é necessário para comprovar novamente a jornada completa de cobrança, webhook e confirmação no WhatsApp após esta troca de provedor.

Para futuras operações, usar os arquivos Compose registrados nos contêineres atuais. Não reutilizar o script de publicação do piloto Asaas: ele exige o estado antigo e seu fluxo não é o desta restauração.
