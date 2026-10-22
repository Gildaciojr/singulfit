import type { CoachProfileAcquisitionField } from '@prisma/client';
import type { RecognizedProfileValue } from '../../context/profile-acquisition/profile-acquisition.contract';

/**
 * Contextual interpretation of one customer turn (B1, rodada 1, 22/10).
 * The model proposes; the backend validates evidence, ownership and effect.
 * Declared confidence never replaces evidence or authorization.
 */
export const TURN_INTERPRETATION_VERSION = 'turn-interpretation:v1' as const;

export type InterpretationPolarity = 'AFFIRMED' | 'NEGATED' | 'UNCERTAIN';
export type InterpretationSubject =
  | 'SELF'
  | 'THIRD_PARTY'
  | 'QUOTED'
  | 'HYPOTHETICAL';

/** Literal span of the source message; a quote that is not a substring is refused. */
export interface InterpretationEvidence {
  readonly messageId: string;
  readonly quote: string;
}

export type InterpretedEffectKind =
  | 'GENERATE_WORKOUT'
  | 'UPDATE_WORKOUT'
  | 'READ_WORKOUT'
  | 'GENERATE_DIET'
  | 'UPDATE_DIET'
  | 'READ_DIET'
  | 'NONE';

export interface InterpretedEffect {
  readonly kind: InterpretedEffectKind;
  /** UNSPECIFIED means the coach must ask (owner rule 22/10). */
  readonly modality: string | 'UNSPECIFIED';
  readonly polarity: InterpretationPolarity;
  readonly subject: InterpretationSubject;
  readonly evidence: InterpretationEvidence;
}

export interface InterpretedFact {
  readonly field: CoachProfileAcquisitionField;
  /** null = explicit absence/negative without a value ("não tenho alergia"). */
  readonly value: RecognizedProfileValue | null;
  readonly polarity: InterpretationPolarity;
  readonly subject: InterpretationSubject;
  readonly kind: 'STATED' | 'CORRECTION' | 'ANSWER_TO_PENDING';
  readonly evidence: InterpretationEvidence;
}

export interface TurnInterpretation {
  readonly version: typeof TURN_INTERPRETATION_VERSION;
  readonly messageId: string;
  readonly source: 'MODEL' | 'DETERMINISTIC';
  readonly effect: InterpretedEffect | null;
  readonly facts: readonly InterpretedFact[];
  /** Only the active acquisition cycle of this conversation. */
  readonly pendingQuestion: { readonly cycleId: string } | null;
  readonly ambiguity: {
    readonly field: CoachProfileAcquisitionField | null;
    readonly question: string;
  } | null;
}
