/** Waiting for a durable dependency is not a failed delivery attempt. */
export class DeliveryPendingError extends Error {
  constructor(readonly dependencyId: string) {
    super(`Entrega pendente: ${dependencyId}`);
    this.name = 'DeliveryPendingError';
  }
}

/**
 * B2 (22/10): the consumer deliberately postponed the effect until a known
 * time (wake window, daily cap, minimum gap). The same event must fire again
 * then; it is neither a failure nor a completed delivery.
 */
export class DeliveryDeferredError extends Error {
  constructor(
    readonly dependencyId: string,
    readonly until: Date,
  ) {
    super(`Entrega adiada até ${until.toISOString()}: ${dependencyId}`);
    this.name = 'DeliveryDeferredError';
  }
}
