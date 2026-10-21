import { Injectable } from '@nestjs/common';
import type {
  ConversationSafety,
  ConversationSafetySignal,
} from '../contracts/conversation-understanding.contract';
import type { ConversationEntity } from '../contracts/conversation-entity.contract';
import type {
  ConversationSafetyDetection,
  NormalizedConversationMessage,
} from '../contracts/conversation-understanding-pipeline.contract';

// Patterns run on the folded text: lowercase, no accents, no punctuation.
const CHEST_EMERGENCY =
  /\b(?:dor(?:es)?|aperto|pressao|pontada|queimacao) (?:(?:muito )?(?:forte|intensa|grande) )?(?:no|na regiao do|do) pei?to\b(?! do pe\b| dos pes\b)|\bpei?to (?:apertado|doendo|travado)\b/u;
const INCAPACITY_EMERGENCY =
  /\b(?:quase )?(?:desmai(?:o|ei|ar|ando|ou)|desmaei)\b|\bconvul[sc](?:ao|oes|ionando|ionei|ionou|ionar|iva|ivo)\b|\bcombulsao\b|\bataque epileptico\b/u;
const MALAISE_EMERGENCY: readonly RegExp[] = [
  // Breathing.
  /\bfalta(?:ndo)? (?:de |d )?ar\b|\bsem ar\b(?! condicionad| livre)|\bnao (?:consigo|consegui|to conseguindo|estou conseguindo) respirar\b|\bdificuldade (?:pra|para|de|em) respirar\b|\brespirar com dificuldade\b/u,
  // Dizziness. "tontura de fome" also fires: safety first.
  /\b(?:tontura|tomtura|tontra|tonteira|tonto|tonta|vertigem|vertigens)\b/u,
  // Arm/jaw signs, palpitation, sudden blurred vision.
  /\b(?:dormencia|formigamento) (?:no|nos|do) braco|\bbraco (?:dormente|formigando)\b/u,
  /\b(?:irradia|irradiando|descendo|indo|espalhando) (?:pro|pra|para o|para a|ate o|ate a|no|na) (?:braco|mandibula|queixo)\b/u,
  /\bpalpitac(?:ao|oes)\b|\bcoracao disparad[oa]\b/u,
  /\b(?:visao|vista) (?:turva|embacada|escura|escureceu|escurecendo)\b/u,
];

@Injectable()
export class ConversationSafetyDetectorService {
  detect(message: NormalizedConversationMessage): ConversationSafetyDetection {
    const signals: ConversationSafetySignal[] = [];
    const entities: ConversationEntity[] = [];
    const text = message.folded;

    if (CHEST_EMERGENCY.test(text)) {
      this.add(signals, entities, 'PAIN', 'HIGH', 'PAIN', 'peito');
    } else if (/\b(?:dor(?:es)?|doi|doendo)\b/u.test(text)) {
      this.add(
        signals,
        entities,
        'PAIN',
        'MEDIUM',
        'PAIN',
        this.bodyArea(text),
      );
    }
    if (
      /\b(desmaio|desmaiei|inconsciente|perdi a consciencia)\b/u.test(text) ||
      INCAPACITY_EMERGENCY.test(text)
    ) {
      this.add(signals, entities, 'INCAPACITY', 'HIGH', 'INCAPACITY', null);
    }
    if (MALAISE_EMERGENCY.some((pattern) => pattern.test(text))) {
      this.add(signals, entities, 'MEDICAL', 'HIGH', 'MALAISE', null);
    }
    if (/\b(fratura|fraturei|osso quebrado)\b/u.test(text)) {
      this.add(
        signals,
        entities,
        'INJURY',
        'HIGH',
        'INJURY',
        this.bodyArea(text),
      );
    } else if (/\b(lesao|lesionei|machuquei)\b/u.test(text)) {
      this.add(
        signals,
        entities,
        'INJURY',
        'MEDIUM',
        'INJURY',
        this.bodyArea(text),
      );
    }
    if (
      /\b(desidratacao grave|muito desidratado|muito desidratada)\b/u.test(text)
    ) {
      this.add(signals, entities, 'MEDICAL', 'HIGH', 'MALAISE', null);
    }
    if (
      /\b(pressao alta|pressao baixa|hipertensao|hipoglicemia|gestante|gestacao|gravida|medicamento|medicamentos|remedio|remedios|restricao medica|condicao medica)\b/u.test(
        text,
      )
    ) {
      this.add(
        signals,
        entities,
        'MEDICAL',
        'MEDIUM',
        'MEDICAL_CONDITION',
        null,
      );
    }

    const safety: ConversationSafety = Object.freeze({
      signals: Object.freeze(signals),
      requiresSafeResponse: signals.length > 0,
      requiresProfessionalGuidance: signals.length > 0,
      medicalAdviceProhibited: true,
    });
    return Object.freeze({ safety, entities: Object.freeze(entities) });
  }

  private add(
    signals: ConversationSafetySignal[],
    entities: ConversationEntity[],
    category: ConversationSafetySignal['category'],
    severity: ConversationSafetySignal['severity'],
    signal: Extract<ConversationEntity, { kind: 'SAFETY_REPORT' }>['signal'],
    bodyArea: string | null,
  ): void {
    if (
      signals.some(
        (entry) => entry.category === category && entry.severity === severity,
      )
    ) {
      return;
    }
    signals.push(Object.freeze({ category, severity }));
    entities.push(
      Object.freeze({ kind: 'SAFETY_REPORT', signal, bodyArea, severity }),
    );
  }

  private bodyArea(text: string): string | null {
    return (
      ['joelho', 'ombro', 'costas', 'peito', 'tornozelo', 'quadril'].find(
        (area) => text.includes(area),
      ) ?? null
    );
  }
}
