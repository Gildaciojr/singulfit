import { HttpException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { AITextOperationError } from '../ai/ai.service';

export interface PlanningFailureDescriptor {
  readonly errorClass: string;
  readonly code: string | null;
  /** Redacted and truncated; null when the error can carry user data. */
  readonly message: string | null;
  readonly causeClass: string | null;
  readonly causeCode: string | null;
}

const MAX_MESSAGE = 200;
const CODE = /^[A-Za-z0-9_.:-]{1,64}$/u;

function errorClass(error: unknown): string {
  if (error instanceof Error) return error.constructor.name || error.name;
  return error === null ? 'null' : typeof error;
}

function errorCode(error: unknown): string | null {
  if (error instanceof Prisma.PrismaClientKnownRequestError) return error.code;
  if (error instanceof Prisma.PrismaClientInitializationError)
    return error.errorCode ?? null;
  if (error instanceof HttpException) return `HTTP_${error.getStatus()}`;
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const code = (error as { code: unknown }).code;
    if (typeof code === 'string' && CODE.test(code)) return code;
    if (typeof code === 'number' && Number.isInteger(code)) return String(code);
  }
  return null;
}

/** Masks e-mails and long digit runs (phones, documents) and bounds the size. */
export function redactFailureText(text: string): string {
  const redacted = text
    .replace(/[^\s@]+@[^\s@]+\.[^\s@]+/gu, '[email]')
    .replace(/\+?\d[\d\s().-]{4,}\d/gu, (match) =>
      match.replace(/\D/gu, '').length >= 6 ? '[digits]' : match,
    )
    .replace(/\s+/gu, ' ')
    .trim();
  return redacted.length > MAX_MESSAGE
    ? `${redacted.slice(0, MAX_MESSAGE)}...`
    : redacted;
}

function safeMessage(error: unknown): string | null {
  // Prisma validation messages echo the query arguments (user data).
  if (error instanceof Prisma.PrismaClientValidationError) return null;
  if (!(error instanceof Error) || !error.message.trim()) return null;
  return redactFailureText(error.message);
}

/**
 * Technical description of a planning failure that is safe to log: class, code,
 * redacted message and one level of cause. Never includes stack or user text.
 */
export function describePlanningFailure(
  error: unknown,
): PlanningFailureDescriptor {
  const cause =
    error instanceof AITextOperationError
      ? error.operationCause
      : error instanceof Error
        ? error.cause
        : undefined;
  return Object.freeze({
    errorClass: errorClass(error),
    code: errorCode(error),
    message: safeMessage(error),
    causeClass: cause === undefined ? null : errorClass(cause),
    causeCode: cause === undefined ? null : errorCode(cause),
  });
}

/** Stack for debug-level logs only, with the message line redacted. */
export function redactedStack(error: unknown): string | null {
  if (!(error instanceof Error) || !error.stack) return null;
  const frames = error.stack
    .split('\n')
    .filter((line) => /^\s+at\s/u.test(line));
  return [errorClass(error), ...frames.slice(0, 15)].join('\n');
}
