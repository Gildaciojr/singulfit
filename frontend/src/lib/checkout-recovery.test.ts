import assert from "node:assert/strict";
import { test } from "node:test";
import {
  checkoutPixAttempt,
  clearCheckoutSession,
  saveCheckoutSession,
  resumeCheckoutPixAttempt,
} from "./checkout-storage";
import { loginCheckout, refreshCheckoutSession } from "./api";

test("PIX attempt survives network retry and session refresh, but account changes clear it", () => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, "window");
  const values = new Map<string, string>();
  let sequence = 0;
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: {
      localStorage: {
        getItem: (key: string) => values.get(key) ?? null,
        setItem: (key: string, value: string) => values.set(key, value),
        removeItem: (key: string) => values.delete(key),
      },
      crypto: { randomUUID: () => `synthetic-${++sequence}` },
    },
  });
  try {
    const first = checkoutPixAttempt();
    assert.equal(checkoutPixAttempt(), first);
    saveCheckoutSession(
      {
        accessToken: "synthetic-next-access",
        refreshToken: "synthetic-next-refresh",
      },
      "BASIC",
    );
    assert.equal(checkoutPixAttempt(), first);
    const replacement = checkoutPixAttempt("expired-payment-1");
    assert.notEqual(replacement, first);
    assert.equal(checkoutPixAttempt(), replacement);
    assert.equal(checkoutPixAttempt("expired-payment-1"), replacement);
    assert.notEqual(checkoutPixAttempt("expired-payment-2"), replacement);
    clearCheckoutSession();
    assert.notEqual(checkoutPixAttempt(), replacement);
    resumeCheckoutPixAttempt("original-created-key-from-own-account");
    assert.equal(checkoutPixAttempt(), "original-created-key-from-own-account");
  } finally {
    if (previous) Object.defineProperty(globalThis, "window", previous);
    else Reflect.deleteProperty(globalThis, "window");
  }
});

test("polling and payment share one refresh rotation instead of revoking each other", async () => {
  const original = globalThis.fetch;
  let calls = 0;
  let finish: (value: Response) => void = () => {
    throw new Error("Missing pending request");
  };
  globalThis.fetch = async (_url, init) => {
    calls++;
    assert.equal(
      init?.body,
      JSON.stringify({ refreshToken: "synthetic-only-refresh" }),
    );
    return new Promise<Response>((resolve) => {
      finish = resolve;
    });
  };
  try {
    const first = refreshCheckoutSession("synthetic-only-refresh");
    const second = refreshCheckoutSession("synthetic-only-refresh");
    assert.equal(first, second);
    assert.equal(calls, 1);
    finish(
      new Response(
        JSON.stringify({
          tokens: {
            accessToken: "synthetic-access",
            refreshToken: "synthetic-next",
          },
        }),
        { status: 200 },
      ),
    );
    assert.deepEqual(await first, await second);
  } finally {
    globalThis.fetch = original;
  }
});

test("existing account resumes by login and never invokes registration", async () => {
  const original = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async (url, init) => {
    calls++;
    assert.ok(String(url).endsWith("/auth/login"));
    assert.deepEqual(JSON.parse(String(init?.body)), {
      email: "synthetic@example.invalid",
      password: "synthetic-password",
    });
    return new Response(
      JSON.stringify({
        tokens: {
          accessToken: "synthetic-access",
          refreshToken: "synthetic-refresh",
        },
      }),
      { status: 200 },
    );
  };
  try {
    assert.equal(
      (await loginCheckout("synthetic@example.invalid", "synthetic-password"))
        .tokens.accessToken,
      "synthetic-access",
    );
    assert.equal(calls, 1);
  } finally {
    globalThis.fetch = original;
  }
});
