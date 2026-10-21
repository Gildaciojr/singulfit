import { ConversationMessageNormalizerService } from './conversation-message-normalizer.service';
import { ConversationSafetyDetectorService } from './conversation-safety-detector.service';

describe('ConversationSafetyDetectorService emergency symptoms (21/10)', () => {
  const normalizer = new ConversationMessageNormalizerService();
  const detector = new ConversationSafetyDetectorService();
  const detect = (text: string) =>
    detector.detect(normalizer.normalize(text)).safety;

  it.each([
    // Breathing.
    'Estou com falta de ar',
    'FALTA DE AR no treino',
    'fiquei sem ar na esteira',
    'não consigo respirar direito',
    'nao consigo respirar',
    'tenho dificuldade para respirar',
    // Dizziness / fainting.
    'senti tontura',
    'to tonto',
    'fiquei tonta depois do treino',
    'Tive vertigem',
    'quase desmaiei',
    'quase desmaei na academia',
    'achei que ia desmaiar',
    'tive um desmaio',
    // Chest.
    'aperto no peito',
    'dor no peito',
    'Dor forte no peito',
    'pressão no peito',
    'pressao no peito',
    'dor no peto',
    // Seizure.
    'tive uma convulsão',
    'ele está convulsionando',
    'convulsao',
    // Others.
    'dormência no braço esquerdo',
    'dormencia no braco',
    'uma dor irradiando para o braço',
    'dor descendo pra mandibula',
    'palpitação forte',
    'visão turva do nada',
    'visao turva',
  ])('flags an emergency: %s', (text) => {
    const safety = detect(text);
    expect(safety.requiresSafeResponse).toBe(true);
    expect(safety.signals).toEqual(
      expect.arrayContaining([expect.objectContaining({ severity: 'HIGH' })]),
    );
  });

  it.each([
    'estou sem tempo',
    'aperto de mão',
    'liguei o ar condicionado',
    'quero peito de frango no almoço',
    'monta um treino de peito',
    'sem arroz hoje',
  ])('does not flag: %s', (text) => {
    expect(detect(text).requiresSafeResponse).toBe(false);
  });

  it('keeps foot pain on the regular pain path, not the chest emergency', () => {
    // "peito do pé" is the foot: the generic pain rule (MEDIUM) still applies.
    const safety = detect('dor no peito do pé');
    expect(safety.signals).toEqual([{ category: 'PAIN', severity: 'MEDIUM' }]);
  });

  it('flags dizziness from hunger too: ambiguous, safety first', () => {
    expect(detect('tenho tontura de fome na dieta?').requiresSafeResponse).toBe(
      true,
    );
  });
});
