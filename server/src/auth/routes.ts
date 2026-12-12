import type { AuthStatus, PasswordRequest } from '@layerloft/shared';
import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH } from '@layerloft/shared';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Db } from '../db/database.js';
import {
  LoginLimiter,
  clearedSessionCookie,
  createSession,
  deleteSession,
  findSession,
  hashPassword,
  isLocalAddress,
  readCookie,
  saveOwnerPassword,
  SESSION_COOKIE,
  sessionCookie,
  storedPassword,
  verifyPassword,
} from './owner.js';

const passwordBody = {
  type: 'object',
  required: ['password'],
  additionalProperties: false,
  properties: {
    password: { type: 'string', minLength: 1, maxLength: PASSWORD_MAX_LENGTH },
  },
};

/**
 * Anyone can look at the library. Changing anything needs the owner's login.
 * Until a password is set nothing can be changed, not even from the computer
 * that runs the server. That computer can only set the first password.
 *
 * The folder picker (`GET /api/browse`) also needs the login, because it lists
 * folders on the server's disk.
 */
export function registerAuth(
  app: FastifyInstance,
  db: Db,
  now: () => Date = () => new Date(),
  /** Only for tests of other features: lets every request change things. */
  openForTests = false,
) {
  const limiter = new LoginLimiter();

  function statusOf(request: FastifyRequest): AuthStatus {
    const configured = storedPassword(db) !== null;
    const signedIn = request.ownerSignedIn === true;
    const local = isLocalAddress(request.ip);
    return {
      configured,
      signedIn,
      canChange: signedIn || openForTests,
      canSetUp: !configured && local,
    };
  }

  function startSession(reply: FastifyReply): void {
    reply.header('Set-Cookie', sessionCookie(createSession(db, now())));
  }

  // Finds out who is asking, and turns away changes from anyone who may not make them.
  app.addHook('onRequest', async (request, reply) => {
    const url = request.url.split('?')[0] ?? '';
    const token = readCookie(request.headers.cookie, SESSION_COOKIE);
    if (token !== null) {
      const found = findSession(db, token, now());
      request.ownerSignedIn = found !== null;
      if (found?.renewed === true && url !== '/api/events') {
        reply.header('Set-Cookie', sessionCookie(token));
      }
    }
    if (!url.startsWith('/api/') || url.startsWith('/api/auth')) {
      return;
    }
    const changes = !['GET', 'HEAD', 'OPTIONS'].includes(request.method) || url === '/api/browse';
    if (!changes || statusOf(request).canChange) {
      return;
    }
    const status = statusOf(request);
    return reply.code(status.configured ? 401 : 403).send({
      error: status.configured
        ? 'Sign in to make changes.'
        : 'Set a password before making changes.',
    });
  });

  app.get('/api/auth', async (request): Promise<AuthStatus> => statusOf(request));

  app.post<{ Body: PasswordRequest }>(
    '/api/auth/setup',
    { schema: { body: passwordBody } },
    async (request, reply): Promise<AuthStatus | void> => {
      const status = statusOf(request);
      if (status.configured) {
        return reply.code(409).send({ error: 'A password is already set.' });
      }
      if (!status.canSetUp) {
        return reply.code(403).send({
          error: 'Set the password on the computer that runs Layerloft.',
        });
      }
      const { password } = request.body;
      if (password.length < PASSWORD_MIN_LENGTH) {
        return reply
          .code(400)
          .send({ error: `The password needs at least ${PASSWORD_MIN_LENGTH} characters.` });
      }
      saveOwnerPassword(db, await hashPassword(password));
      startSession(reply);
      return { configured: true, signedIn: true, canChange: true, canSetUp: false };
    },
  );

  app.post<{ Body: PasswordRequest }>(
    '/api/auth/login',
    { schema: { body: passwordBody } },
    async (request, reply): Promise<AuthStatus | void> => {
      const hash = storedPassword(db);
      if (hash === null) {
        return reply.code(409).send({ error: 'No password is set yet.' });
      }
      const time = now().getTime();
      const wait = limiter.wait(request.ip, time);
      if (wait > 0) {
        return reply
          .code(429)
          .header('Retry-After', String(Math.ceil(wait / 1000)))
          .send({
            error: `Too many wrong passwords. Try again in ${Math.ceil(wait / 60_000)} minutes.`,
          });
      }
      if (!(await verifyPassword(request.body.password, hash))) {
        limiter.failed(request.ip, time);
        return reply.code(401).send({ error: 'Wrong password.' });
      }
      limiter.succeeded(request.ip);
      startSession(reply);
      return { configured: true, signedIn: true, canChange: true, canSetUp: false };
    },
  );

  app.post('/api/auth/logout', async (request, reply): Promise<AuthStatus> => {
    const token = readCookie(request.headers.cookie, SESSION_COOKIE);
    if (token !== null) {
      deleteSession(db, token);
    }
    reply.header('Set-Cookie', clearedSessionCookie());
    const configured = storedPassword(db) !== null;
    return {
      configured,
      signedIn: false,
      canChange: false,
      canSetUp: !configured && isLocalAddress(request.ip),
    };
  });
}

declare module 'fastify' {
  interface FastifyRequest {
    /** Set by the login check: true when the cookie holds a valid owner login. */
    ownerSignedIn?: boolean;
  }
}
