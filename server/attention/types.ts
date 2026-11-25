/**
 * Shared primitives for the attention core. The whole module is
 * Paseo-independent: no I/O, no timers, no ambient time — every time
 * source is an injected clock so behavior is deterministic in tests.
 */
export type Clock = () => number;
