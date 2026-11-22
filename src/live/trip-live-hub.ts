import { DurableObject } from "cloudflare:workers";
import type { Env } from "../config/env";
import {
  BODY_LIMIT,
  MIN_SAMPLE_INTERVAL_MS,
  ROUTE_CACHE_MS,
  SAMPLE_FRESH_MS,
  WS_AUTH_PROTOCOL,
  WS_CLOSE,
  WS_IDLE_TIMEOUT_MS,
  WS_MAX_CONTRIBUTORS,
  WS_MAX_OFF_ROUTE,
  WS_MAX_STRIKES,
  WS_MAX_SUBSCRIBERS,
  WS_PING_MS,
  WS_SUBSCRIBER_IDLE_MS,
  WS_SWEEP_MS,
} from "../config/constants";
import { connect, type Db } from "../db/client";
import { ingestGpsSample } from "../services/gps-ingest.service";
import {
  loadTripRoute,
  routeCorridorM,
  type RoutePoint,
} from "../services/route-proximity.service";
import type { LiveSink } from "../services/live-hub.service";
import { revokePassengerSession } from "../services/passenger-session.service";

export type PublicLocation = {
  tripId: string;
  latitude: number;
  longitude: number;
  accuracyM: number | null;
  confidence: "low" | "medium" | "high";
  confidencePercentage: number;
  contributorBand: "1" | "2-3" | "4+";
  lastUpdatedAt: string;
};

/** Per-socket state for a GPS contributor; survives hibernation via serializeAttachment (<2 KB). */
type ContributorAttachment = {
  tripId: string;
  sessionId: string;
  /** Session expiry (epoch ms). The socket is released when it passes. */
  expiresAt: number;
  /** Last time a location sample arrived (epoch ms). Drives the idle timeout. */
  lastSeenAt: number;
  /** Consecutive rejected messages. */
  strikes: number;
  /** Consecutive samples that were not near the trip's route. */
  offRoute: number;
};

/** Per-socket state for a viewer. Idle time is measured from the runtime's last auto `pong`. */
type SubscriberAttachment = { connectedAt: number };

const SUBSCRIBER = "sub";
const CONTRIBUTOR = "contrib";
const sessionTag = (id: string) => `s:${id}`;

const sendJson = (ws: WebSocket, data: unknown) => {
  try {
    ws.send(JSON.stringify(data));
  } catch {
    /* socket already closing */
  }
};
const closeSocket = (ws: WebSocket, code: number, reason: string) => {
  try {
    ws.close(code, reason);
  } catch {
    /* already closed */
  }
};

/**
 * One Durable Object per trip.
 *
 * - Subscribers (`/ws`): read-only. Receive the public, aggregated bus position.
 * - Contributors (`/contribute`): authenticated passengers upload GPS samples over the socket.
 *   Every sample must be near the trip's route (see route-proximity.service).
 * - Idle release: contributors that stop sending samples and viewers that stop pinging are
 *   closed by the alarm sweep, so no connection outlives its usefulness.
 *
 * Uses the WebSocket Hibernation API: the object is evicted from memory while sockets idle,
 * `ping`/`pong` is answered by the runtime without waking it, and per-socket state lives in
 * the socket attachment.
 */
export class TripLiveHub extends DurableObject<Env> {
  private tripId = "";
  /** Serialises contributor messages so aggregation for a trip never interleaves. */
  private queue: Promise<unknown> = Promise.resolve();
  /** In-memory route geometry; dropped on hibernation and reloaded on the next sample. */
  private route: { points: RoutePoint[]; at: number } | null = null;

  /** Sink used by the aggregation service when running inside this object (no stub self-call). */
  private readonly sink: LiveSink = {
    publish: (location) => this.applyPublish(location),
    unavailable: (tripId) => this.applyUnavailable(tripId),
  };

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    // Keepalive without waking the object: client sends text "ping", runtime replies "pong".
    this.ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
  }

  /** Internal publish/unavailable/disconnect calls plus subscriber and contributor upgrades. */
  async fetch(req: Request): Promise<Response> {
    const url = new URL(req.url);
    if (url.searchParams.has("tripId"))
      this.tripId = url.searchParams.get("tripId")!.slice(0, 128);

    if (req.method === "POST" && url.pathname === "/unavailable") {
      await this.applyUnavailable(this.tripId);
      return Response.json({ published: true });
    }

    if (req.method === "POST" && url.pathname === "/publish") {
      let payload: PublicLocation;
      try {
        payload = await req.json<PublicLocation>();
      } catch {
        return Response.json({ error: "Invalid JSON" }, { status: 400 });
      }
      if (
        !payload ||
        typeof payload.tripId !== "string" ||
        !Number.isFinite(payload.latitude) ||
        !Number.isFinite(payload.longitude)
      )
        return Response.json({ error: "Invalid location" }, { status: 400 });
      await this.applyPublish(payload);
      return Response.json({ published: true });
    }

    if (req.method === "POST" && url.pathname === "/disconnect") {
      const sessionId = url.searchParams.get("sessionId") ?? "";
      for (const ws of this.ctx.getWebSockets(sessionTag(sessionId))) {
        sendJson(ws, { type: "closing", reason: "session_stopped" });
        closeSocket(ws, WS_CLOSE.normal, "session stopped");
      }
      return Response.json({ closed: true });
    }

    if (
      req.method !== "GET" ||
      req.headers.get("upgrade")?.toLowerCase() !== "websocket"
    )
      return new Response("Expected WebSocket upgrade", { status: 426 });

    if (url.pathname === "/ws") return this.acceptSubscriber();
    if (url.pathname === "/contribute") return this.acceptContributor(req);
    return new Response("Not found", { status: 404 });
  }

  // ---- Subscribers ------------------------------------------------------------------

  private async acceptSubscriber(): Promise<Response> {
    if (this.ctx.getWebSockets(SUBSCRIBER).length >= WS_MAX_SUBSCRIBERS)
      return Response.json({ error: "Too many viewers for this trip" }, { status: 503 });
    const { 0: client, 1: server } = new WebSocketPair();
    this.ctx.acceptWebSocket(server, [SUBSCRIBER]);
    server.serializeAttachment({ connectedAt: Date.now() } satisfies SubscriberAttachment);
    const latest = await this.ctx.storage.get<PublicLocation>("latest");
    sendJson(server, {
      type: "hello",
      tripId: this.tripId || latest?.tripId || null,
      pingMs: WS_PING_MS,
      idleTimeoutMs: WS_SUBSCRIBER_IDLE_MS,
    });
    if (latest && Date.now() - Date.parse(latest.lastUpdatedAt) <= SAMPLE_FRESH_MS)
      sendJson(server, { type: "snapshot", data: latest });
    await this.reschedule(); // make sure the idle sweep is armed for this viewer
    return new Response(null, { status: 101, webSocket: client });
  }

  private broadcast(message: unknown) {
    const text = JSON.stringify(message);
    for (const ws of this.ctx.getWebSockets(SUBSCRIBER)) {
      try {
        ws.send(text);
      } catch {
        /* the runtime drops closed sockets */
      }
    }
  }

  private async applyPublish(payload: PublicLocation) {
    this.tripId = payload.tripId;
    await this.ctx.storage.put("latest", payload);
    this.broadcast({ type: "location", data: payload });
    await this.reschedule();
  }

  private async applyUnavailable(tripId: string) {
    const latest = await this.ctx.storage.get<PublicLocation>("latest");
    await this.ctx.storage.delete("latest");
    this.broadcast({
      type: "unavailable",
      tripId: latest?.tripId ?? tripId,
      lastUpdatedAt: latest?.lastUpdatedAt ?? null,
    });
    await this.reschedule();
  }

  // ---- Contributors -----------------------------------------------------------------

  /**
   * The Worker has already verified the trip-session token; identity arrives in headers
   * that only the Worker (through the stub) can set.
   */
  private async acceptContributor(req: Request): Promise<Response> {
    const sessionId = req.headers.get("x-session-id") ?? "";
    const expiresAt = Number(req.headers.get("x-session-exp"));
    if (!sessionId || !Number.isFinite(expiresAt) || !this.tripId)
      return Response.json({ error: "Missing session" }, { status: 400 });

    // One live socket per session: a reconnect replaces a (possibly half-open) old connection.
    const mine = sessionTag(sessionId);
    for (const old of this.ctx.getWebSockets(mine)) {
      sendJson(old, { type: "closing", reason: "replaced" });
      closeSocket(old, WS_CLOSE.replaced, "replaced by a newer connection");
    }
    const others = this.ctx
      .getWebSockets(CONTRIBUTOR)
      .filter((ws) => !this.ctx.getTags(ws).includes(mine));
    if (others.length >= WS_MAX_CONTRIBUTORS)
      return Response.json({ error: "Too many live contributors for this trip" }, { status: 503 });

    const { 0: client, 1: server } = new WebSocketPair();
    this.ctx.acceptWebSocket(server, [CONTRIBUTOR, mine]);
    const attachment: ContributorAttachment = {
      tripId: this.tripId,
      sessionId,
      expiresAt,
      lastSeenAt: Date.now(),
      strikes: 0,
      offRoute: 0,
    };
    server.serializeAttachment(attachment);
    sendJson(server, {
      type: "ready",
      sessionId,
      minIntervalMs: MIN_SAMPLE_INTERVAL_MS,
      idleTimeoutMs: WS_IDLE_TIMEOUT_MS,
      pingMs: WS_PING_MS,
      expiresAt: new Date(expiresAt).toISOString(),
    });
    await this.reschedule();

    // Echo the auth subprotocol if the client used it to carry the token.
    const offered = (req.headers.get("sec-websocket-protocol") ?? "")
      .split(",")
      .map((p) => p.trim());
    const headers = new Headers();
    if (offered.includes(WS_AUTH_PROTOCOL)) headers.set("sec-websocket-protocol", WS_AUTH_PROTOCOL);
    return new Response(null, { status: 101, webSocket: client, headers });
  }

  /** Reject a message; close the socket after too many consecutive rejections. */
  private reject(
    ws: WebSocket,
    att: ContributorAttachment,
    id: unknown,
    status: number,
    error: string,
  ) {
    att.strikes += 1;
    ws.serializeAttachment(att);
    sendJson(ws, { type: "error", id, status, error });
    if (att.strikes >= WS_MAX_STRIKES) {
      sendJson(ws, { type: "closing", reason: "too_many_errors" });
      closeSocket(ws, WS_CLOSE.tooManyErrors, "too many invalid messages");
    }
  }

  /** Route geometry for this trip, cached for ROUTE_CACHE_MS. */
  private async routeGuard(db: Db, tripId: string) {
    const now = Date.now();
    if (!this.route || now - this.route.at > ROUTE_CACHE_MS)
      this.route = { points: await loadTripRoute(db, tripId), at: now };
    return { points: this.route.points, corridorM: routeCorridorM(this.env) };
  }

  /** A sample from outside the route corridor: tell the client, and release the socket if it persists. */
  private rejectOffRoute(
    ws: WebSocket,
    att: ContributorAttachment,
    id: unknown,
    error: string,
    distanceToRouteM?: number,
  ) {
    att.offRoute += 1;
    ws.serializeAttachment(att);
    sendJson(ws, { type: "error", id, status: 403, code: "outside_route", error, distanceToRouteM });
    if (att.offRoute >= WS_MAX_OFF_ROUTE) {
      sendJson(ws, { type: "closing", reason: "outside_route" });
      closeSocket(ws, WS_CLOSE.outsideRoute, "not near this trip's route");
    }
  }

  private async handleContributorMessage(ws: WebSocket, message: string | ArrayBuffer) {
    const att = ws.deserializeAttachment() as ContributorAttachment | null;
    if (!att) return closeSocket(ws, WS_CLOSE.unauthorized, "no session");
    if (att.expiresAt <= Date.now()) {
      sendJson(ws, { type: "closing", reason: "session_expired" });
      return closeSocket(ws, WS_CLOSE.unauthorized, "session expired");
    }
    if (typeof message !== "string")
      return this.reject(ws, att, undefined, 400, "Send JSON text frames only");
    if (message.length > BODY_LIMIT.tracking) {
      sendJson(ws, { type: "closing", reason: "message_too_large" });
      return closeSocket(ws, WS_CLOSE.tooLarge, "message too large");
    }

    let msg: Record<string, any>;
    try {
      msg = JSON.parse(message);
      if (!msg || typeof msg !== "object" || Array.isArray(msg)) throw new Error();
    } catch {
      return this.reject(ws, att, undefined, 400, "Invalid JSON");
    }
    const id = msg.id;

    if (msg.type === "stop") {
      const conn = connect(this.env);
      try {
        await revokePassengerSession(conn.db, this.sink, {
          id: att.sessionId,
          tripId: att.tripId,
        });
      } catch {
        return sendJson(ws, { type: "error", id, status: 500, error: "Temporary error, retry" });
      } finally {
        await conn.close();
      }
      sendJson(ws, { type: "stopped", id });
      return closeSocket(ws, WS_CLOSE.normal, "stopped");
    }

    if (msg.type !== "location")
      return this.reject(ws, att, id, 400, 'Unknown message type (expected "location" or "stop")');

    att.lastSeenAt = Date.now();
    const conn = connect(this.env);
    try {
      const result = await ingestGpsSample(
        conn.db,
        this.sink,
        { id: att.sessionId, tripId: att.tripId },
        msg,
        await this.routeGuard(conn.db, att.tripId),
      );
      if (!result.ok) {
        if (result.code === "outside_route")
          return this.rejectOffRoute(ws, att, id, result.error, result.distanceToRouteM);
        if (result.code === "route_unavailable") {
          sendJson(ws, { type: "error", id, status: result.status, code: result.code, error: result.error });
          sendJson(ws, { type: "closing", reason: "route_unavailable" });
          return closeSocket(ws, WS_CLOSE.outsideRoute, "route unavailable");
        }
        return this.reject(ws, att, id, result.status, result.error);
      }
      att.strikes = 0;
      att.offRoute = 0;
      ws.serializeAttachment(att);
      const loc = result.location;
      sendJson(ws, {
        type: "ack",
        id,
        accepted: true,
        aggregated: !!loc,
        confidence: loc?.confidence ?? "unavailable",
        confidencePercentage: loc?.confidencePercentage ?? 0,
        contributorBand: loc?.contributorBand ?? "0",
      });
    } catch (err) {
      console.error("contributor message failed", err);
      sendJson(ws, { type: "error", id, status: 500, error: "Temporary error, retry" });
    } finally {
      await conn.close();
    }
  }

  // ---- Hibernation handlers ---------------------------------------------------------

  /** Subscribers are read-only (their `ping` is auto-answered); contributors upload samples. */
  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer) {
    if (!this.ctx.getTags(ws).includes(CONTRIBUTOR)) return;
    this.queue = this.queue
      .then(() => this.handleContributorMessage(ws, message))
      .catch((err) => console.error("contributor queue error", err));
    await this.queue;
  }

  /** Complete the close handshake so the socket is released promptly. */
  webSocketClose(ws: WebSocket, code: number, _reason: string, _wasClean: boolean) {
    closeSocket(ws, code >= 3000 && code <= 4999 ? code : WS_CLOSE.normal, "closed");
    void this.reschedule();
  }

  /** On a transport error, drop the socket instead of leaving it half-open. */
  webSocketError(ws: WebSocket, error: unknown) {
    console.error("websocket error", error);
    closeSocket(ws, WS_CLOSE.normal, "error");
    void this.reschedule();
  }

  // ---- Housekeeping -----------------------------------------------------------------

  /** Schedule the next alarm: stale-position expiry and/or the contributor sweep. */
  private async reschedule() {
    const latest = await this.ctx.storage.get<PublicLocation>("latest");
    let next: number | null = latest
      ? Date.parse(latest.lastUpdatedAt) + SAMPLE_FRESH_MS
      : null;
    // Any open socket (contributor or viewer) needs the idle sweep.
    if (this.ctx.getWebSockets().length)
      next = Math.min(next ?? Infinity, Date.now() + WS_SWEEP_MS);
    if (next === null) await this.ctx.storage.deleteAlarm();
    else await this.ctx.storage.setAlarm(Math.max(next, Date.now() + 1000));
  }

  /** Expire a stale aggregate and release idle or expired contributor and viewer sockets. */
  async alarm() {
    const now = Date.now();
    const latest = await this.ctx.storage.get<PublicLocation>("latest");
    if (latest && now - Date.parse(latest.lastUpdatedAt) >= SAMPLE_FRESH_MS)
      await this.applyUnavailable(latest.tripId);

    for (const ws of this.ctx.getWebSockets(CONTRIBUTOR)) {
      const att = ws.deserializeAttachment() as ContributorAttachment | null;
      if (!att || att.expiresAt <= now) {
        sendJson(ws, { type: "closing", reason: "session_expired" });
        closeSocket(ws, WS_CLOSE.unauthorized, "session expired");
      } else if (now - att.lastSeenAt > WS_IDLE_TIMEOUT_MS) {
        sendJson(ws, { type: "closing", reason: "idle" });
        closeSocket(ws, WS_CLOSE.idle, "idle timeout");
      }
    }

    // Viewers prove liveness with `ping`; the runtime auto-answers without waking this object and
    // records when. No ping for WS_SUBSCRIBER_IDLE_MS means a dead or abandoned client.
    for (const ws of this.ctx.getWebSockets(SUBSCRIBER)) {
      const att = ws.deserializeAttachment() as SubscriberAttachment | null;
      const lastPing = this.ctx.getWebSocketAutoResponseTimestamp(ws)?.getTime() ?? 0;
      const lastActive = Math.max(att?.connectedAt ?? 0, lastPing);
      if (now - lastActive > WS_SUBSCRIBER_IDLE_MS) {
        sendJson(ws, { type: "closing", reason: "idle" });
        closeSocket(ws, WS_CLOSE.idle, "idle timeout");
      }
    }
    await this.reschedule();
  }
}
