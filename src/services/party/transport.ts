// The relay: which broker, and what to do when the one in use dies.
//
// WATCH-PARTY.md §3 measured two public brokers answering anonymous CONNECT for this app (`broker.emqx.io`,
// `broker.hivemq.com`) and named the rule that governs the rest: **treat the broker as a list with health, not a
// constant**, because `ntfy.sh` was found with an expired certificate on the same afternoon. That is the same rule
// `sources-policy.ts` already applies to video providers, deliberately: a list, a failure demotes a member, and a
// success restores it.
//
// A party is more tolerant than a download: a broker that answers but is slow is still usable, and losing one
// message is corrected by the next heartbeat two seconds later. So there is no request-level retry here — only
// reconnect, on the next healthy broker.

import { MqttClient, type MqttStatus } from './mqtt';

/**
 * The measured brokers, best first.
 *
 * All three speak MQTT over a WebSocket path with the `mqtt` subprotocol, which is what React Native's built-in
 * `WebSocket` can do without a native module or a dependency (`WATCH-PARTY.md` §3).
 */
export const BROKERS = [
  'wss://broker.emqx.io:8084/mqtt',
  'wss://broker.hivemq.com:8884/mqtt',
  'wss://test.mosquitto.org:8081/mqtt',
];

type BrokerHealth = { failures: number; badUntil: number };

/** Module-level so it survives a screen being closed and reopened: a broker that just failed stays demoted. */
const health = new Map<string, BrokerHealth>();

/** After this long a demoted broker is tried again; a public relay's bad minute should not exile it forever. */
const DEMOTE_MS = 10 * 60 * 1000;

function healthOf(url: string): BrokerHealth {
  return health.get(url) ?? { failures: 0, badUntil: 0 };
}

export function noteBrokerFailure(url: string): void {
  const h = healthOf(url);
  health.set(url, { failures: h.failures + 1, badUntil: Date.now() + DEMOTE_MS });
}

export function noteBrokerSuccess(url: string): void {
  health.set(url, { failures: 0, badUntil: 0 });
}

/** Healthy brokers in their original order, then demoted ones: the order is the tie-break, not a metric. */
export function orderBrokers(now = Date.now()): string[] {
  const healthy = BROKERS.filter((url) => healthOf(url).badUntil <= now);
  const demoted = BROKERS.filter((url) => healthOf(url).badUntil > now).sort(
    (a, b) => healthOf(a).badUntil - healthOf(b).badUntil,
  );
  return [...healthy, ...demoted];
}

/** For the UI: which relay the room is riding on, named the way a person would say it. */
export function brokerName(url: string): string {
  const match = /^wss:\/\/([^/:]+)/.exec(url);
  return match ? match[1] : url;
}

export type TransportStatus = 'connecting' | 'live' | 'down';

export type TransportHandlers = {
  onStatus?: (status: TransportStatus, detail: string) => void;
  onMessage?: (payload: string) => void;
};

/** Between attempts, so a phone with no signal does not spin the radio. Grows, then settles. */
const RETRY_MS = [800, 2000, 4000, 8000, 15000];

/**
 * One topic, one live connection, and the policy for keeping it live.
 *
 * `start()` is not awaited: the room subscribes to `onStatus` and begins working the moment it reads `live`,
 * because a party that blocks on the network is a party you cannot leave.
 */
export class PartyTransport {
  private topic: string;
  private participantId: string;
  private handlers: TransportHandlers;
  private client: MqttClient | null = null;
  private stopped = false;
  private attempt = 0;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private broker = '';

  constructor(topic: string, participantId: string, handlers: TransportHandlers) {
    this.topic = topic;
    this.participantId = participantId;
    this.handlers = handlers;
  }

  get brokerUrl(): string {
    return this.broker;
  }

  get isLive(): boolean {
    return !!this.client?.isLive;
  }

  start(): void {
    this.stopped = false;
    this.attemptBroker(orderBrokers(), 0);
  }

  /** Silently dropped when the link is down: state is re-sent by the next heartbeat, never queued. */
  publish(payload: string): void {
    this.client?.publish(payload);
  }

  stop(): void {
    this.stopped = true;
    if (this.retryTimer) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
    this.drop();
  }

  private drop() {
    const client = this.client;
    this.client = null;
    try {
      client?.close();
    } catch {
      // Already closed.
    }
  }

  /**
   * Try the brokers in health order, one at a time.
   *
   * Sequential rather than racing: a race would connect to two brokers at once and deliver every message twice,
   * and the whole point of the health list is to pick one.
   *
   * The list is taken **once** per cycle and then walked by index. Re-reading `orderBrokers()` on every step would
   * be worse than it looks: a failure demotes the broker that just failed, which reorders the list underneath the
   * index and makes the next step skip a broker that has never been tried.
   */
  private attemptBroker(list: string[], index: number) {
    if (this.stopped) return;
    if (index >= list.length) {
      // Every broker refused. Stay loud about it and come back; a phone regaining signal is the common fix.
      this.handlers.onStatus?.('down', 'No relay answered');
      this.scheduleRetry();
      return;
    }

    const url = list[index];
    this.broker = url;
    this.handlers.onStatus?.('connecting', brokerName(url));

    let settled = false;
    const client = new MqttClient(url, 'br-' + this.participantId, this.topic, {
      onStatus: (status: MqttStatus) => {
        if (this.client !== client) return;
        if (status === 'live') {
          settled = true;
          this.attempt = 0;
          noteBrokerSuccess(url);
          this.handlers.onStatus?.('live', brokerName(url));
        }
      },
      onMessage: (_topic, payload) => this.handlers.onMessage?.(payload),
      onFailure: (reason) => {
        if (this.client !== client) return;
        settled = true;
        noteBrokerFailure(url);
        console.log('[party] broker failed: ' + brokerName(url) + ' — ' + reason);
        this.drop();
        if (!this.stopped) this.attemptBroker(list, index + 1);
      },
    });

    this.client = client;
    client.connect();

    // A broker that neither answers nor errors (a captive portal does exactly this) is skipped rather than
    // waited on, so one dead host cannot hold the party up for the whole connect timeout.
    setTimeout(() => {
      if (settled || this.client !== client) return;
      settled = true;
      noteBrokerFailure(url);
      this.drop();
      if (!this.stopped) this.attemptBroker(list, index + 1);
    }, 10000);
  }

  private scheduleRetry() {
    if (this.retryTimer) clearTimeout(this.retryTimer);
    const wait = RETRY_MS[Math.min(this.attempt, RETRY_MS.length - 1)];
    this.attempt++;
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      if (!this.stopped) this.attemptBroker(orderBrokers(), 0);
    }, wait);
  }
}
