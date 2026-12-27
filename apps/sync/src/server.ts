import http from 'node:http';
import type { MirroDb } from '@mirro/db';
import {
  BoardObjectSchema,
  CreateObjectInputSchema,
  PatchObjectInputSchema,
  type BatchMutationOp,
} from '@mirro/shared';
import { WebSocketServer, type WebSocket } from 'ws';
import { z } from 'zod';
import { authenticateWsUpgrade } from './auth.js';
import type { SyncConfig } from './config.js';
import { RoomManager, type ClientConnection } from './room.js';

const BatchRequestSchema = z.object({
  actorId: z.string().uuid().nullable().optional(),
  originTag: z.string().min(1).default('api'),
  ops: z.array(
    z.discriminatedUnion('op', [
      z.object({ op: z.literal('create'), object: BoardObjectSchema }),
      z.object({ op: z.literal('patch'), id: z.string().min(1), patch: PatchObjectInputSchema }),
      z.object({ op: z.literal('delete'), id: z.string().min(1) }),
    ]),
  ),
});

const CreateVersionBodySchema = z.object({
  label: z.string().trim().min(1).max(160),
  actorId: z.string().uuid().nullable().optional(),
});

const RestoreVersionBodySchema = z.object({
  actorId: z.string().uuid().nullable().optional(),
});

async function readJsonBody(req: http.IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  if (chunks.length === 0) return {};
  const text = Buffer.concat(chunks).toString('utf8');
  return text.trim().length > 0 ? JSON.parse(text) : {};
}

function sendJson(res: http.ServerResponse, statusCode: number, body: unknown): void {
  const json = JSON.stringify(body);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json',
    'Content-Length': Buffer.byteLength(json),
  });
  res.end(json);
}

export interface SyncServerHandle {
  server: http.Server;
  wss: WebSocketServer;
  roomManager: RoomManager;
  listen(port?: number, host?: string): Promise<{ port: number; url: string; wsUrl: string }>;
  close(): Promise<void>;
}

export function createSyncServer(options: { db: MirroDb; config: SyncConfig }): SyncServerHandle {
  const { db, config } = options;
  const roomManager = new RoomManager(db, config);
  const wss = new WebSocketServer({ noServer: true, maxPayload: 32 * 1024 * 1024 });

  const server = http.createServer((req, res) => {
    void handleHttpRequest(req, res);
  });

  async function handleHttpRequest(
    req: http.IncomingMessage,
    res: http.ServerResponse,
  ): Promise<void> {
    try {
      const url = new URL(req.url ?? '/', 'http://localhost');
      const method = req.method ?? 'GET';

      if (method === 'GET' && url.pathname === '/health') {
        sendJson(res, 200, {
          status: 'ok',
          service: 'mirro-sync',
          activeRooms: roomManager.getActiveRoomCount(),
        });
        return;
      }

      // All /internal/* RPC endpoints require X-Internal-Secret
      if (url.pathname.startsWith('/internal/')) {
        const secret = req.headers['x-internal-secret'];
        if (secret !== config.internalApiSecret) {
          sendJson(res, 401, { error: 'Unauthorized internal request' });
          return;
        }

        const actorHeader = req.headers['x-actor-id'];
        const actorId = typeof actorHeader === 'string' && actorHeader.length > 0 ? actorHeader : null;

        // GET/POST /internal/boards/:boardId/objects
        const objectsMatch = url.pathname.match(/^\/internal\/boards\/([^/]+)\/objects\/?$/);
        if (objectsMatch) {
          const boardId = objectsMatch[1]!;
          const room = await roomManager.getOrLoadRoom(boardId);
          if (!room) {
            sendJson(res, 404, { error: 'Board not found' });
            return;
          }

          if (method === 'GET') {
            sendJson(res, 200, { objects: room.listObjects() });
            return;
          }

          if (method === 'POST') {
            const raw = await readJsonBody(req);
            const parsed = CreateObjectInputSchema.parse(raw);
            const created = await room.createObject(parsed, actorId);
            sendJson(res, 201, { id: created.id, object: created });
            return;
          }
        }

        // PATCH/DELETE /internal/boards/:boardId/objects/:objectId
        const objectItemMatch = url.pathname.match(
          /^\/internal\/boards\/([^/]+)\/objects\/([^/]+)\/?$/,
        );
        if (objectItemMatch) {
          const boardId = objectItemMatch[1]!;
          const objectId = decodeURIComponent(objectItemMatch[2]!);
          const room = await roomManager.getOrLoadRoom(boardId);
          if (!room) {
            sendJson(res, 404, { error: 'Board not found' });
            return;
          }

          if (method === 'PATCH') {
            const raw = await readJsonBody(req);
            const parsed = PatchObjectInputSchema.parse(raw);
            const updated = await room.patchObject(objectId, parsed, actorId);
            if (!updated) {
              sendJson(res, 404, { error: 'Object not found' });
              return;
            }
            sendJson(res, 200, { object: updated });
            return;
          }

          if (method === 'DELETE') {
            const existed = await room.deleteObject(objectId, actorId);
            if (!existed) {
              sendJson(res, 404, { error: 'Object not found' });
              return;
            }
            res.writeHead(204);
            res.end();
            return;
          }
        }

        // POST /internal/boards/:boardId/batch (AI worker, templates, bulk ops)
        const batchMatch = url.pathname.match(/^\/internal\/boards\/([^/]+)\/batch\/?$/);
        if (batchMatch && method === 'POST') {
          const boardId = batchMatch[1]!;
          const room = await roomManager.getOrLoadRoom(boardId);
          if (!room) {
            sendJson(res, 404, { error: 'Board not found' });
            return;
          }
          const raw = await readJsonBody(req);
          const parsed = BatchRequestSchema.parse(raw);
          const result = await room.applyBatch(parsed.ops as BatchMutationOp[], {
            actorId: parsed.actorId ?? actorId,
            originTag: parsed.originTag,
          });
          sendJson(res, 200, result);
          return;
        }

        // GET/POST /internal/boards/:boardId/versions
        const versionsMatch = url.pathname.match(/^\/internal\/boards\/([^/]+)\/versions\/?$/);
        if (versionsMatch) {
          const boardId = versionsMatch[1]!;
          const room = await roomManager.getOrLoadRoom(boardId);
          if (!room) {
            sendJson(res, 404, { error: 'Board not found' });
            return;
          }

          if (method === 'GET') {
            const versions = await room.listVersions();
            sendJson(res, 200, { versions });
            return;
          }

          if (method === 'POST') {
            const raw = await readJsonBody(req);
            const parsed = CreateVersionBodySchema.parse(raw);
            const version = await room.createVersion(parsed.label, parsed.actorId ?? actorId);
            sendJson(res, 201, { version });
            return;
          }
        }

        // POST /internal/boards/:boardId/versions/:versionId/restore
        const restoreMatch = url.pathname.match(
          /^\/internal\/boards\/([^/]+)\/versions\/([^/]+)\/restore\/?$/,
        );
        if (restoreMatch && method === 'POST') {
          const boardId = restoreMatch[1]!;
          const versionId = restoreMatch[2]!;
          const room = await roomManager.getOrLoadRoom(boardId);
          if (!room) {
            sendJson(res, 404, { error: 'Board not found' });
            return;
          }
          const raw = await readJsonBody(req);
          const parsed = RestoreVersionBodySchema.parse(raw);
          const restored = await room.restoreVersion(versionId, parsed.actorId ?? actorId);
          if (!restored) {
            sendJson(res, 404, { error: 'Version not found' });
            return;
          }
          sendJson(res, 200, restored);
          return;
        }

        // POST /internal/boards/:boardId/compact
        const compactMatch = url.pathname.match(/^\/internal\/boards\/([^/]+)\/compact\/?$/);
        if (compactMatch && method === 'POST') {
          const boardId = compactMatch[1]!;
          const room = await roomManager.getOrLoadRoom(boardId);
          if (!room) {
            sendJson(res, 404, { error: 'Board not found' });
            return;
          }
          const stats = await room.compactNow();
          sendJson(res, 200, stats);
          return;
        }

        // POST /internal/boards/:boardId/events (push realtime AI progress / comment events)
        // Only broadcast if the room is already active in memory — avoids cold DB load for 0 sockets.
        const eventsMatch = url.pathname.match(/^\/internal\/boards\/([^/]+)\/events\/?$/);
        if (eventsMatch && method === 'POST') {
          const boardId = eventsMatch[1]!;
          const room = roomManager.getLoadedRoom(boardId);
          if (room) {
            const raw = await readJsonBody(req);
            room.broadcastEvent(raw);
          }
          sendJson(res, 200, { ok: true });
          return;
        }

        // DELETE /internal/boards/:boardId (evict room cleanly when board is deleted)
        const boardEvictMatch = url.pathname.match(/^\/internal\/boards\/([^/]+)\/?$/);
        if (boardEvictMatch && method === 'DELETE') {
          const boardId = boardEvictMatch[1]!;
          await roomManager.evictRoom(boardId, false, true);
          res.writeHead(204);
          res.end();
          return;
        }
      }

      sendJson(res, 404, { error: 'Not Found' });
    } catch (err) {
      if (err instanceof z.ZodError) {
        sendJson(res, 400, { error: 'Validation error', details: err.flatten() });
        return;
      }
      console.error('[sync] HTTP handler error:', err);
      sendJson(res, 500, { error: 'Internal server error' });
    }
  }

  server.on('upgrade', (req, socket, head) => {
    void (async () => {
      const authResult = await authenticateWsUpgrade(req, db, config.jwtSecret);
      if (!authResult.ok) {
        socket.write(
          `HTTP/1.1 ${authResult.statusCode} ${authResult.reason}\r\nConnection: close\r\n\r\n`,
        );
        socket.destroy();
        return;
      }

      const room = await roomManager.getOrLoadRoom(authResult.ctx.boardId);
      if (!room) {
        socket.write('HTTP/1.1 404 Board not found\r\nConnection: close\r\n\r\n');
        socket.destroy();
        return;
      }

      wss.handleUpgrade(req, socket, head, (ws: WebSocket) => {
        const client: ClientConnection = {
          ws,
          userId: authResult.ctx.user.sub,
          userName: authResult.ctx.user.name,
          avatarColor: authResult.ctx.user.avatarColor ?? '#4F46E5',
          role: authResult.ctx.role,
          awarenessClientIds: new Set<number>(),
        };

        room.addClient(client);

        ws.on('message', (rawData) => {
          const bytes =
            rawData instanceof Uint8Array
              ? rawData
              : Array.isArray(rawData)
                ? Buffer.concat(rawData)
                : new Uint8Array(rawData as ArrayBuffer);
          room.handleWsMessage(client, bytes);
        });

        ws.on('close', () => {
          room.removeClient(client);
        });

        ws.on('error', () => {
          room.removeClient(client);
        });
      });
    })();
  });

  return {
    server,
    wss,
    roomManager,
    listen(port = config.port, host = '0.0.0.0') {
      return new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, host, () => {
          server.off('error', reject);
          const addr = server.address();
          const boundPort = typeof addr === 'object' && addr ? addr.port : port;
          const displayHost = host === '0.0.0.0' ? '127.0.0.1' : host;
          resolve({
            port: boundPort,
            url: `http://${displayHost}:${boundPort}`,
            wsUrl: `ws://${displayHost}:${boundPort}`,
          });
        });
      });
    },
    async close() {
      await roomManager.closeAll();
      await new Promise<void>((resolve) => wss.close(() => resolve()));
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
