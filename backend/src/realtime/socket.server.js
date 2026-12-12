import { Server } from 'socket.io';
import { z } from 'zod';
import { parseAllowedOrigins } from '../app.js';
import { getEnv } from '../config/env.js';
import { logger as defaultLogger } from '../config/logger.js';
import { prisma as defaultPrisma } from '../config/prisma.js';
import { extractBearerToken } from '../middlewares/auth.middleware.js';
import { verifyAccessToken } from '../utils/jwt.js';
import { sanitizeRealtimePayload } from './realtime-emitter.js';

const CONVERSATION_ID_REGEX = /^[a-zA-Z0-9_-]+$/;

const roomPayloadSchema = z.object({
  conversationId: z
    .string({ message: 'conversationId is required' })
    .trim()
    .min(1, 'conversationId is required')
    .max(64, 'Invalid conversationId')
    .refine(
      (val) => CONVERSATION_ID_REGEX.test(val),
      'Invalid conversationId format'
    ),
});

export function getConversationRoomName(conversationId) {
  return `conversation:${conversationId}`;
}

export function getUserRoomName(userId) {
  return `user:${userId}`;
}

/**
 * Authoritative PostgreSQL authorization check for joining or staying in a
 * live `conversation:<conversationId>` room.
 *
 * Allowed ONLY if:
 * - The authenticated user created the conversation, OR
 * - The authenticated user owns an active, non-MANUAL participating agent with ACCEPTED consent.
 *
 * Explicitly rejects PENDING, DECLINED, REVOKED, inactive, MANUAL, and unrelated company users.
 */
export async function canUserJoinConversationRoom(prisma, conversationId, userId) {
  const conv = await prisma.conversation.findUnique({
    where: { id: conversationId },
    select: {
      id: true,
      createdByUserId: true,
      participants: {
        select: {
          id: true,
          agentId: true,
          invitationStatus: true,
          agent: {
            select: {
              id: true,
              isActive: true,
              autonomyMode: true,
              company: {
                select: { ownerId: true },
              },
            },
          },
        },
      },
    },
  });

  if (!conv) {
    return {
      allowed: false,
      code: 'NOT_FOUND',
      message: 'Conversation not found',
    };
  }

  if (conv.createdByUserId === userId) {
    return { allowed: true, role: 'CREATOR' };
  }

  const ownedParticipants = conv.participants.filter(
    (p) => p.agent?.company?.ownerId === userId
  );

  if (ownedParticipants.length === 0) {
    return {
      allowed: false,
      code: 'FORBIDDEN',
      message: 'You do not have permission to join this conversation room',
    };
  }

  const hasEligibleAccepted = ownedParticipants.some(
    (p) =>
      p.invitationStatus === 'ACCEPTED' &&
      Boolean(p.agent?.isActive) &&
      p.agent?.autonomyMode !== 'MANUAL'
  );

  if (hasEligibleAccepted) {
    return { allowed: true, role: 'PARTICIPANT' };
  }

  const statuses = new Set(ownedParticipants.map((p) => p.invitationStatus));
  if (statuses.has('REVOKED')) {
    return {
      allowed: false,
      code: 'CONSENT_REVOKED',
      message: 'Consent was revoked; live conversation room access is denied',
    };
  }
  if (statuses.has('DECLINED')) {
    return {
      allowed: false,
      code: 'INVITATION_DECLINED',
      message: 'Declined participants cannot join live conversation rooms',
    };
  }
  if (statuses.has('PENDING')) {
    return {
      allowed: false,
      code: 'CONSENT_PENDING',
      message: 'Accept the conversation invitation before joining the live room',
    };
  }

  return {
    allowed: false,
    code: 'FORBIDDEN',
    message: 'No active eligible participant found for live conversation access',
  };
}

function sendAckOrError(socket, ack, response) {
  if (typeof ack === 'function') {
    ack(response);
    return;
  }
  if (!response.ok) {
    socket.emit('conversation:error', response.error);
  }
}

/**
 * Attaches an authenticated Socket.IO server onto the existing HTTP server,
 * reuses CORS and JWT verification, enforces room authorization & revocation eviction,
 * and binds the decoupled realtimeEmitter sink.
 *
 * @param {import('node:http').Server} httpServer
 * @param {{
 *   env?: ReturnType<typeof getEnv>,
 *   prisma?: typeof defaultPrisma,
 *   realtimeEmitter?: ReturnType<import('./realtime-emitter.js').createRealtimeEmitter>,
 *   logger?: typeof defaultLogger,
 * }} [options]
 */
export function attachSocketServer(httpServer, options = {}) {
  const env = options.env ?? getEnv();
  const prisma = options.prisma ?? defaultPrisma;
  const realtimeEmitter = options.realtimeEmitter ?? null;
  const logger = options.logger ?? defaultLogger;
  const allowedOrigins = parseAllowedOrigins(env.CORS_ORIGIN);

  const io = new Server(httpServer, {
    transports: ['websocket', 'polling'],
    cors: {
      origin(origin, callback) {
        if (!origin || allowedOrigins.includes(origin)) {
          callback(null, true);
          return;
        }
        callback(new Error('Origin not allowed by CORS policy'));
      },
      credentials: true,
      methods: ['GET', 'POST'],
      allowedHeaders: ['Content-Type', 'Authorization'],
    },
  });

  // Authenticate every Socket.IO handshake using existing JWT verification
  io.use(async (socket, next) => {
    try {
      const authToken =
        typeof socket.handshake.auth?.token === 'string'
          ? socket.handshake.auth.token.trim()
          : null;
      const headerToken = extractBearerToken(socket.handshake.headers?.authorization);
      const token = authToken || headerToken;

      if (!token) {
        const err = new Error('Missing authentication token');
        err.data = { code: 'AUTH_UNAUTHORIZED' };
        next(err);
        return;
      }

      let payload;
      try {
        payload = verifyAccessToken(token, env);
      } catch (verifyErr) {
        const isExpired = String(verifyErr?.message ?? '')
          .toLowerCase()
          .includes('expired');
        const err = new Error(
          isExpired ? 'Access token has expired' : 'Invalid access token'
        );
        err.data = {
          code: isExpired ? 'AUTH_TOKEN_EXPIRED' : 'AUTH_UNAUTHORIZED',
        };
        next(err);
        return;
      }

      const user = await prisma.user.findUnique({
        where: { id: payload.sub },
        select: {
          id: true,
          email: true,
          fullName: true,
        },
      });

      if (!user) {
        const err = new Error('Authenticated user no longer exists');
        err.data = { code: 'AUTH_UNAUTHORIZED' };
        next(err);
        return;
      }

      // If refresh-session tracking is present and all sessions for this user were revoked/expired, reject handshake
      if (typeof prisma.refreshToken?.count === 'function') {
        const [totalSessions, activeSessions] = await Promise.all([
          prisma.refreshToken.count({ where: { userId: user.id } }),
          prisma.refreshToken.count({
            where: {
              userId: user.id,
              revokedAt: null,
              expiresAt: { gt: new Date() },
            },
          }),
        ]);
        if (totalSessions > 0 && activeSessions === 0) {
          const err = new Error('Session has been revoked');
          err.data = { code: 'AUTH_SESSION_REVOKED' };
          next(err);
          return;
        }
      }

      socket.data.user = {
        userId: user.id,
        email: user.email,
        fullName: user.fullName,
      };
      next();
    } catch (err) {
      logger.error('Socket.IO authentication middleware failure', { error: err });
      const authErr = new Error('Authentication failed');
      authErr.data = { code: 'AUTH_UNAUTHORIZED' };
      next(authErr);
    }
  });

  io.on('connection', (socket) => {
    const userId = socket.data.user.userId;

    // Server-assigned personal room for authorized lifecycle notices (e.g., conversation:created)
    void socket.join(getUserRoomName(userId));

    socket.on('conversation:join', async (rawPayload, ack) => {
      const parsed = roomPayloadSchema.safeParse(rawPayload);
      if (!parsed.success) {
        sendAckOrError(socket, ack, {
          ok: false,
          error: {
            code: 'VALIDATION_ERROR',
            message: parsed.error.issues[0]?.message ?? 'Invalid conversation join payload',
          },
        });
        return;
      }

      const { conversationId } = parsed.data;
      try {
        const authz = await canUserJoinConversationRoom(prisma, conversationId, userId);
        if (!authz.allowed) {
          sendAckOrError(socket, ack, {
            ok: false,
            error: {
              code: authz.code,
              message: authz.message,
            },
          });
          return;
        }

        const room = getConversationRoomName(conversationId);
        await socket.join(room);
        sendAckOrError(socket, ack, {
          ok: true,
          conversationId,
          room,
        });
      } catch (err) {
        logger.error('Socket.IO conversation:join authorization error', {
          conversationId,
          error: err,
        });
        sendAckOrError(socket, ack, {
          ok: false,
          error: {
            code: 'INTERNAL_ERROR',
            message: 'Unable to join conversation room',
          },
        });
      }
    });

    socket.on('conversation:leave', async (rawPayload, ack) => {
      const parsed = roomPayloadSchema.safeParse(rawPayload);
      if (!parsed.success) {
        sendAckOrError(socket, ack, {
          ok: false,
          error: {
            code: 'VALIDATION_ERROR',
            message: parsed.error.issues[0]?.message ?? 'Invalid conversation leave payload',
          },
        });
        return;
      }

      const { conversationId } = parsed.data;
      const room = getConversationRoomName(conversationId);
      await socket.leave(room);
      sendAckOrError(socket, ack, {
        ok: true,
        conversationId,
        room,
      });
    });
  });

  /**
   * Immediately evicts sockets belonging to `userId` from `conversation:<id>` when they
   * no longer hold authoritative access (e.g., after consent revocation).
   */
  async function evictUserFromConversation(
    conversationId,
    userId,
    reason = 'CONSENT_REVOKED'
  ) {
    const authz = await canUserJoinConversationRoom(prisma, conversationId, userId);
    if (authz.allowed) {
      return 0;
    }

    const room = getConversationRoomName(conversationId);
    const socketsInRoom = await io.in(room).fetchSockets();
    let evictedCount = 0;

    for (const sock of socketsInRoom) {
      if (sock.data?.user?.userId === userId) {
        sock.emit(
          'conversation:revoked',
          sanitizeRealtimePayload({
            conversationId,
            reason,
          })
        );
        sock.leave(room);
        evictedCount += 1;
      }
    }

    return evictedCount;
  }

  async function disconnectUserSockets(userId, reason = 'SESSION_REVOKED') {
    const userSockets = await io.in(getUserRoomName(userId)).fetchSockets();
    let count = 0;
    for (const sock of userSockets) {
      sock.emit('conversation:error', {
        code: reason,
        message: 'Your session was revoked. Please sign in again.',
      });
      sock.disconnect(true);
      count += 1;
    }
    return count;
  }

  const sink = {
    emitToConversation(conversationId, event, payload) {
      io.to(getConversationRoomName(conversationId)).emit(
        event,
        sanitizeRealtimePayload(payload)
      );
    },
    emitToUsers(userIds, event, payload) {
      const safePayload = sanitizeRealtimePayload(payload);
      let emitter = io;
      for (const uid of userIds) {
        emitter = emitter.to(getUserRoomName(uid));
      }
      emitter.emit(event, safePayload);
    },
    evictUserFromConversation,
    disconnectUserSockets,
  };

  if (realtimeEmitter) {
    realtimeEmitter.attachSink(sink);
  }

  async function close() {
    if (realtimeEmitter) {
      realtimeEmitter.attachSink(null);
    }
    io.disconnectSockets(true);
    await new Promise((resolve) => {
      io.close(() => resolve());
    });
  }

  return {
    io,
    evictUserFromConversation,
    disconnectUserSockets,
    close,
  };
}
