import { CommercialPlanType } from "@/lib/commercial-plans";

const ACCESS_TOKEN_KEY = "singulfit.checkout.accessToken";
const REFRESH_TOKEN_KEY = "singulfit.checkout.refreshToken";
const PLAN_TYPE_KEY = "singulfit.checkout.planType";
const PIX_ATTEMPT_KEY = "singulfit.checkout.pixAttempt";
const PIX_RETRY_SOURCE_KEY = "singulfit.checkout.pixRetrySource";

export function resumeCheckoutPixAttempt(key: string): void {
  window.localStorage.setItem(PIX_ATTEMPT_KEY, key);
}

export function checkoutPixAttempt(retrySource?: string): string {
  const previous = window.localStorage.getItem(PIX_ATTEMPT_KEY);
  if (
    previous &&
    (!retrySource ||
      window.localStorage.getItem(PIX_RETRY_SOURCE_KEY) === retrySource)
  )
    return previous;
  // B5/M3: older browsers (Safari < 15.4) lack crypto.randomUUID.
  const key =
    typeof window.crypto?.randomUUID === "function"
      ? `pix-${window.crypto.randomUUID()}`
      : `pix-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  window.localStorage.setItem(PIX_ATTEMPT_KEY, key);
  if (retrySource)
    window.localStorage.setItem(PIX_RETRY_SOURCE_KEY, retrySource);
  return key;
}

export type CheckoutTokens = {
  accessToken: string;
  refreshToken: string;
};

export function saveCheckoutSession(
  tokens: CheckoutTokens,
  planType: CommercialPlanType,
): void {
  window.localStorage.setItem(ACCESS_TOKEN_KEY, tokens.accessToken);
  window.localStorage.setItem(REFRESH_TOKEN_KEY, tokens.refreshToken);
  window.localStorage.setItem(PLAN_TYPE_KEY, planType);
}

export function readCheckoutAccessToken(): string | null {
  return window.localStorage.getItem(ACCESS_TOKEN_KEY);
}

export function readCheckoutRefreshToken(): string | null {
  return window.localStorage.getItem(REFRESH_TOKEN_KEY);
}

export function readCheckoutPlanType(): CommercialPlanType | null {
  const value = window.localStorage.getItem(PLAN_TYPE_KEY);

  return value === "BASIC" || value === "PREMIUM" ? value : null;
}

export function clearCheckoutSession(): void {
  window.localStorage.removeItem(ACCESS_TOKEN_KEY);
  window.localStorage.removeItem(REFRESH_TOKEN_KEY);
  window.localStorage.removeItem(PLAN_TYPE_KEY);
  window.localStorage.removeItem(PIX_ATTEMPT_KEY);
  window.localStorage.removeItem(PIX_RETRY_SOURCE_KEY);
}
