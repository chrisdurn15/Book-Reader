// MQTT 3.1.1 over `wss://`, written by hand.
//
// WATCH-PARTY.md §3 measured the round trip on `broker.emqx.io:8883` and `broker.hivemq.com:1883` with ~40 lines
// of packet code, and named the reason to have no library: React Native already ships a WebSocket, a `mqtt`
// library would be another dependency (and some of them reach for `net`, which a phone does not have), and the
// subprotocol is small. §8.1 flags what was never verified — *React Native's* WebSocket with the `mqtt`
// subprotocol on a device — so this file is written to fail loudly rather than mysteriously:
//
//   - every packet type actually needed is implemented (CONNECT, SUBSCRIBE, PUBLISH QoS 0, PINGREQ, DISCONNECT)
//     and nothing else, because a party carries a few hundred bytes a second;
//   - the decoder keeps its leftovers, so a packet split across two WebSocket frames is normal, not an error;
//   - a broker that never answers CONNACK is a failure with a timeout, not a socket that sits there.
//
// Deliberately self-contained (its own UTF-8 encoder) so the codec can be exercised by plain node, the same way
// `sync.ts` and `sha256.ts` can. `transport.ts` is the only importer.

// ---------------------------------------------------------------------------------------------
// Bytes

function utf8Bytes(input: string): number[] {
  const out: number[] = [];
  for (let i = 0; i < input.length; i++) {
    let c = input.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff && i + 1 < input.length) {
      const low = input.charCodeAt(i + 1);
      if (low >= 0xdc00 && low <= 0xdfff) {
        c = 0x10000 + ((c - 0xd800) << 10) + (low - 0xdc00);
        i++;
      }
    }
    if (c < 0x80) out.push(c);
    else if (c < 0x800) out.push(0xc0 | (c >> 6), 0x80 | (c & 63));
    else if (c < 0x10000) out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
    else out.push(0xf0 | (c >> 18), 0x80 | ((c >> 12) & 63), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
  }
  return out;
}

function utf8Decode(bytes: Uint8Array, from: number, to: number): string {
  let out = '';
  let i = from;
  while (i < to) {
    const b = bytes[i++];
    if (b < 0x80) out += String.fromCharCode(b);
    else if (b < 0xe0) out += String.fromCharCode(((b & 31) << 6) | (bytes[i++] & 63));
    else if (b < 0xf0) out += String.fromCharCode(((b & 15) << 12) | ((bytes[i++] & 63) << 6) | (bytes[i++] & 63));
    else {
      const cp = ((b & 7) << 18) | ((bytes[i++] & 63) << 12) | ((bytes[i++] & 63) << 6) | (bytes[i++] & 63);
      const v = cp - 0x10000;
      out += String.fromCharCode(0xd800 + (v >> 10), 0xdc00 + (v & 1023));
    }
  }
  return out;
}

function u16(n: number): number[] {
  return [(n >> 8) & 255, n & 255];
}

/** A length-prefixed UTF-8 string, which is how MQTT writes topics, client ids and protocol names. */
function str(s: string): number[] {
  const body = utf8Bytes(s);
  return [...u16(body.length), ...body];
}

function packet(type: number, flags: number, body: number[]): Uint8Array {
  const header = [(type << 4) | flags];
  // Remaining length: seven bits per byte, high bit means "another byte follows" (up to 4 bytes, 256 MB).
  let n = body.length;
  do {
    let byte = n % 128;
    n = Math.floor(n / 128);
    if (n > 0) byte |= 128;
    header.push(byte);
  } while (n > 0);
  return Uint8Array.from([...header, ...body]);
}

// ---------------------------------------------------------------------------------------------
// The packets this app sends

export const PACKET_CONNECT = 1;
export const PACKET_CONNACK = 2;
export const PACKET_PUBLISH = 3;
export const PACKET_SUBSCRIBE = 8;
export const PACKET_SUBACK = 9;
export const PACKET_PINGREQ = 12;
export const PACKET_PINGRESP = 13;
export const PACKET_DISCONNECT = 14;

/**
 * CONNECT, version 3.1.1, clean session, anonymous.
 *
 * There is no username, password or will: a public broker hands those out to nobody, and a will would announce a
 * departure the room already infers from 18 s of silence (`sync.ts`).
 */
export function connectPacket(clientId: string, keepaliveSec = 60): Uint8Array {
  const body = [
    0x00, 0x04, 0x4d, 0x51, 0x54, 0x54, // protocol name: "MQTT"
    0x04, // protocol level 4 = 3.1.1
    0x02, // connect flags: clean session
    ...u16(keepaliveSec),
    ...str(clientId),
  ];
  return packet(PACKET_CONNECT, 0, body);
}

/** SUBSCRIBE at QoS 0: state messages are replaced, never queued, so a lost one is corrected by the next. */
export function subscribePacket(packetId: number, topic: string): Uint8Array {
  return packet(PACKET_SUBSCRIBE, 0x02, [...u16(packetId), ...str(topic), 0x00]);
}

/** PUBLISH at QoS 0: no packet id, no acknowledgement, no retry. A party is small enough to be stateless. */
export function publishPacket(topic: string, payload: string): Uint8Array {
  return packet(PACKET_PUBLISH, 0, [...str(topic), ...utf8Bytes(payload)]);
}

export const PINGREQ = Uint8Array.from([(PACKET_PINGREQ << 4) | 0, 0]);
export const DISCONNECT = Uint8Array.from([(PACKET_DISCONNECT << 4) | 0, 0]);

// ---------------------------------------------------------------------------------------------
// The packets this app receives

export type MqttPacket = { type: number; flags: number; body: Uint8Array };

/**
 * Split one or more complete packets off the front of `buffer`.
 *
 * Returns what it could not finish, because a WebSocket frame boundary has nothing to do with a packet boundary:
 * a 300-byte state message can arrive as two frames, and three small ones can arrive as one.
 */
export function readPackets(buffer: Uint8Array): { packets: MqttPacket[]; rest: Uint8Array } {
  const packets: MqttPacket[] = [];
  let i = 0;

  while (i < buffer.length) {
    if (i + 1 >= buffer.length) break;
    const header = buffer[i];
    // Remaining length, one to four bytes.
    let remaining = 0;
    let multiplier = 1;
    let at = i + 1;
    let complete = false;
    for (let b = 0; b < 4; b++) {
      if (at >= buffer.length) break;
      const byte = buffer[at++];
      remaining += (byte & 127) * multiplier;
      multiplier *= 128;
      if ((byte & 128) === 0) {
        complete = true;
        break;
      }
    }
    if (!complete) break;
    if (at + remaining > buffer.length) break;

    packets.push({
      type: (header >> 4) & 15,
      flags: header & 15,
      body: buffer.subarray(at, at + remaining),
    });
    i = at + remaining;
  }

  return { packets, rest: buffer.subarray(i) };
}

export type PublishMessage = { topic: string; payload: string };

export function parsePublish(p: MqttPacket): PublishMessage | null {
  const body = p.body;
  if (body.length < 2) return null;
  const topicLen = (body[0] << 8) | body[1];
  if (body.length < 2 + topicLen) return null;
  const topic = utf8Decode(body, 2, 2 + topicLen);
  // QoS 1/2 PUBLISH carries a packet id before the payload. We only ever subscribe at QoS 0, but a broker that
  // upgrades the subscription would otherwise hand us a leading 0x00 0x01 inside the JSON.
  const qos = (p.flags >> 1) & 3;
  const start = 2 + topicLen + (qos > 0 ? 2 : 0);
  return { topic, payload: utf8Decode(body, start, body.length) };
}

/** CONNACK's return code: 0 accepted, 1–5 refused (bad version, id rejected, unavailable, bad credentials, not authorised). */
export function connackAccepted(p: MqttPacket): boolean {
  return p.type === PACKET_CONNACK && p.body.length >= 2 && p.body[1] === 0;
}

export function connackReason(p: MqttPacket): string {
  const code = p.body.length >= 2 ? p.body[1] : -1;
  const reasons: Record<number, string> = {
    0: 'accepted',
    1: 'unacceptable protocol version',
    2: 'client identifier rejected',
    3: 'server unavailable',
    4: 'bad user name or password',
    5: 'not authorised',
    [-1]: 'malformed CONNACK',
  };
  return reasons[code] ?? 'refused (' + code + ')';
}

// ---------------------------------------------------------------------------------------------
// The client

export type MqttStatus = 'connecting' | 'live' | 'closed';

export type MqttHandlers = {
  onStatus?: (status: MqttStatus) => void;
  onMessage?: (topic: string, payload: string) => void;
  /** A broker-side or socket-side reason the connection ended. Always followed by `closed`. */
  onFailure?: (reason: string) => void;
};

/** CONNACK has to arrive within this long, or the broker is treated as unreachable and the next one is tried. */
const CONNECT_TIMEOUT_MS = 9000;

/**
 * One connection to one broker.
 *
 * A `MqttClient` is disposable: when it fails, `transport.ts` builds another against the next broker rather than
 * trying to heal this one. Reconnect policy belongs a level up, where the broker list is known.
 */
export class MqttClient {
  private url: string;
  private clientId: string;
  private topic: string;
  private handlers: MqttHandlers;
  private socket: WebSocket | null = null;
  private buffer = new Uint8Array(0);
  private keepalive: ReturnType<typeof setInterval> | null = null;
  private connectTimer: ReturnType<typeof setTimeout> | null = null;
  private subscribed = false;
  private closed = false;

  constructor(url: string, clientId: string, topic: string, handlers: MqttHandlers) {
    this.url = url;
    this.clientId = clientId;
    this.topic = topic;
    this.handlers = handlers;
  }

  /** True once CONNACK has been accepted: the only moment publishing is safe. */
  get isLive(): boolean {
    return this.subscribed;
  }

  connect(): void {
    this.handlers.onStatus?.('connecting');

    let socket: WebSocket;
    try {
      // The subprotocol is not optional: brokers speaking WebSocket MQTT require it in the upgrade request, and a
      // browser refuses the connection without it (WATCH-PARTY.md §3).
      socket = new WebSocket(this.url, ['mqtt']);
    } catch (e) {
      this.fail('could not open a socket: ' + (e instanceof Error ? e.message : String(e)));
      return;
    }
    this.socket = socket;
    socket.binaryType = 'arraybuffer';

    this.connectTimer = setTimeout(() => this.fail('no answer from ' + this.url), CONNECT_TIMEOUT_MS);

    socket.onopen = () => {
      this.send(connectPacket(this.clientId));
    };

    socket.onmessage = (event: WebSocketMessageEvent) => {
      const data = event.data;
      if (typeof data === 'string') {
        // A broker answering in text is not speaking MQTT; ignore it rather than feeding it to the decoder.
        return;
      }
      if (data instanceof ArrayBuffer) {
        this.consume(new Uint8Array(data));
        return;
      }
      // React Native hands back a Blob for a binary frame on some platforms even with binaryType set.
      const blob = data as Blob;
      if (blob && typeof blob.arrayBuffer === 'function') {
        void blob.arrayBuffer().then((b) => this.consume(new Uint8Array(b)));
      }
    };

    socket.onerror = () => {
      // The WebSocket API gives an error with no detail; the close event that follows names the reason.
    };

    socket.onclose = () => {
      if (!this.closed) this.fail(this.subscribed ? 'connection lost' : 'could not connect to ' + this.url);
    };
  }

  publish(payload: string): void {
    if (!this.isLive) return;
    this.send(publishPacket(this.topic, payload));
  }

  close(): void {
    this.closed = true;
    this.clearTimers();
    try {
      this.socket?.close();
    } catch {
      // Already gone.
    }
    this.socket = null;
    this.subscribed = false;
    this.handlers.onStatus?.('closed');
  }

  private consume(bytes: Uint8Array) {
    // Concatenate: WebSocket frames split packets, and a packet is never larger than a few hundred bytes here.
    const merged = new Uint8Array(this.buffer.length + bytes.length);
    merged.set(this.buffer, 0);
    merged.set(bytes, this.buffer.length);

    const { packets, rest } = readPackets(merged);
    this.buffer = Uint8Array.from(rest);

    for (const p of packets) {
      if (p.type === PACKET_CONNACK) {
        if (this.connectTimer) {
          clearTimeout(this.connectTimer);
          this.connectTimer = null;
        }
        if (!connackAccepted(p)) {
          this.fail('broker refused the connection: ' + connackReason(p));
          return;
        }
        this.send(subscribePacket(1, this.topic));
        this.keepalive = setInterval(() => this.send(PINGREQ), 25 * 1000);
        continue;
      }
      if (p.type === PACKET_SUBACK) {
        this.subscribed = true;
        this.handlers.onStatus?.('live');
        continue;
      }
      if (p.type === PACKET_PUBLISH) {
        const message = parsePublish(p);
        // Anything not on our topic is not our business; a shared public broker will deliver plenty of it.
        if (message && message.topic === this.topic) this.handlers.onMessage?.(message.topic, message.payload);
      }
      // PINGRESP needs no handling: the socket being open is the whole answer.
    }
  }

  private send(bytes: Uint8Array) {
    try {
      const copy = new ArrayBuffer(bytes.length);
      new Uint8Array(copy).set(bytes);
      this.socket?.send(copy);
    } catch (e) {
      this.fail('could not send: ' + (e instanceof Error ? e.message : String(e)));
    }
  }

  private clearTimers() {
    if (this.keepalive) {
      clearInterval(this.keepalive);
      this.keepalive = null;
    }
    if (this.connectTimer) {
      clearTimeout(this.connectTimer);
      this.connectTimer = null;
    }
  }

  private fail(reason: string) {
    if (this.closed) return;
    this.closed = true;
    this.clearTimers();
    try {
      this.socket?.close();
    } catch {
      // Already gone.
    }
    this.socket = null;
    this.subscribed = false;
    this.handlers.onFailure?.(reason);
    this.handlers.onStatus?.('closed');
  }
}
