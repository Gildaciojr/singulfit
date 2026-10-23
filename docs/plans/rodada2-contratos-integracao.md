# Contratos de integração — rodada 2

## A3/B3: fatos do pedido usados na geração de treinos

23/10/2026. Integração aplicada pelo Codex nos arquivos de treino, sem editar fontes de B3.

- Entrada: `interpretRequestFacts(message)` de `context/profile-acquisition/request-fact-interpretation.ts`, implementado por B3. Saída consumida: `.facts`, com o contrato existente `DeclaredWorkoutProfileFacts`.
- `workout/v2/generate-workout-plan-v2-input.builder.ts` usará essa projeção para ambiente, frequência e escopo de equipamentos nos pedidos atuais; o caminho `legacyV9=true` continuará usando o reconhecedor anterior.
- Motivo: o perfil produtivo de B3 já descarta a declaração de uma terceira pessoa; gerar com o texto integral anterior fazia o perfil e o gerador discordarem sobre o mesmo pedido. Exemplo: “Treino na academia; em casa minha esposa só tem halteres”. O material da esposa não pode virar restrição do cliente. A academia permite apenas o baseline INFERRED existente, não equipamento explicitamente confirmado.
- Compatibilidade: não alterar operações históricas nem o reconhecedor público legado por dentro; não criar evidência confirmada a partir de um baseline.
- Regressão: a projeção do perfil e o construtor de geração devem concordar sobre os fatos próprios e sua qualidade de evidência; o reconhecedor legado continua com seus testes próprios.

## A3/B3: experiência em modalidade diferente

- `workout-experience-scope.policy.ts` impede que um nível salvo para uma modalidade diferente seja confirmado automaticamente para a nova modalidade. Declaração atual explícita pode fornecer o nível do pedido.
- Contexto de planejamento fica com experiência desconhecida nesse caso. CrossFit acrescenta `EXPERIENCE` à necessidade de esclarecimento, em vez de liberar técnica avançada com base no nível da academia.
- B3 deve preservar a origem dos fatos atuais: não transformar nível citado sobre outra modalidade ou sobre terceiros em `CURRENT_EXPLICIT` para a modalidade solicitada. O estado e a evidência atuais continuam sendo consumidos pelas interfaces existentes; este patch não adiciona campos persistidos nem sobrescreve o perfil.
- A aquisição deve perguntar a experiência na modalidade solicitada e retomar o mesmo pedido com a resposta contextualizada. A certificação integrada deve verificar esse caminho, além das políticas isoladas.
- Limite concreto: se a aquisição sobrescrever primeiro a modalidade salva e conservar o nível antigo sem sua origem, o gerador recebe dois valores aparentemente compatíveis e não consegue detectar a mistura. B3 deve preservar a origem ou exigir a reconfirmação antes dessa atualização; o teste integrado deve cobrir essa ordem de gravação. A política nova é marcada `MODALITY_V1` e admitida apenas no caminho V15 autorizado; operações históricas continuam com seu contrato anterior.

## A3/B3: referência ao treino de ontem

- O reader de treino agora recebe “ontem” e resolve a data civil anterior no fuso do cliente, além de usar o mesmo cursor para “treino depois” e “próximo treino”.
- B3 deve mapear a referência `YESTERDAY` no contrato/interpretador de `DAY_REQUEST`, ou encaminhar a expressão equivalente ao reader, sem convertê-la em hoje ou no mesmo dia da semana seguinte. A leitura não deve criar registro de conclusão de treino.
- Codex não alterou os contratos de conversation/automation em paralelo. Os testes do reader estão em `a3-calendar-reading.spec.ts`; a integração semântica permanece como critério do conjunto B3/A5.

## A4/B4: consumir ativação depois de estorno ou cancelamento

- Ponto compartilhado: `event-bus/integration-event-handlers.service.ts:processSubscriptionActivated` chama a jornada e `subscriptionLifecycle.notifyActivated` com a data do evento original. O consumidor precisa revalidar o estado atual, o ciclo/fatura e a cobertura paga; a idade do evento não autoriza efeitos atuais.
- Achado ainda aberto: `activation/activation-journey.service.ts:processUser` verifica fim de período, mas não a janela paga atual. Uma assinatura com apenas um ciclo futuro pago pode passar por essa verificação. `subscriptions/subscription-lifecycle.service.ts:notifyActivated` também não revalida o ciclo antes de anunciar continuidade. O estorno já protege o acesso ao agente, mas isso não comprova a correção de avisos antigos ainda na fila.
- Contrato proposto para integração sequencial: revalidar assinatura, fatura/ciclo e pagamento confirmado ao consumir `SUBSCRIPTION_ACTIVATED`; estorno/cancelamento posterior impede anúncio de ativação e onboarding indevidos. Sem cobertura atual mas com cobertura futura, informar a data de início sem prometer acesso imediato. Não ressuscitar assinatura cancelada, nem perder deduplicação.
- Testes obrigatórios: evento admitido antes do estorno integral e consumido depois; renovação futura paga sem cobertura atual; evento de ciclo estornado com outro ciclo ainda válido; cancelamento entre liquidação e consumo; repetição após recuperação. Verificar mensagens e eventos de ativação, além do saldo e do acesso.
- Arquivos de B4 continuam sob edição do Claude; Codex não os sobrescreveu. A ligação na jornada de ativação fica reservada ao integrador após congelamento de B4. Este item é bloqueador da aceitação integrada para publicação, não uma conclusão validada pelos 29 testes financeiros.
