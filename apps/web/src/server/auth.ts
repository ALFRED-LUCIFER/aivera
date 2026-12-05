import { IdentityError, type IdentityContract } from '@credalent/identity';
import { createIdentity } from '@credalent/identity/composition';
import { log } from '@credalent/observability';
import NextAuth, { customFetch, type AuthError, type NextAuthConfig } from 'next-auth';
import { encode } from 'next-auth/jwt';
import Google from 'next-auth/providers/google';
import { cookies } from 'next/headers';
import { NextResponse, type NextFetchEvent, type NextRequest } from 'next/server';
import { z } from 'zod';
import { consoleOpenedCookie } from '@/features/ops/domain/ops.ts';
import { REMEMBER_COOKIE, signInPath } from '@/features/sign-in/domain/signIn.ts';
import { getDb } from './db';
import { env, type WebEnv } from './env';

// Recruiter sign-in (AIV-P0-009, ADR-009): the Entra External ID tenant's recruiter app registration for email with
// password (entered on the tenant's page, so the app never sees a password), and Google directly when configured
// (AIV-P0-928): the tenant cannot create Google users. The session is an encrypted JWT in an HTTP-only cookie holding
// only the identity user id.

// shortcut: platform session lengths; read sessionIdleHours and sessionMaxDays from the workspace settings when
// AIV-P1-051 (#201) ships.
const EIGHT_HOURS = 8 * 60 * 60;
const THIRTY_DAYS = 30 * 24 * 60 * 60;
// ADR-012: an operator session also ends after one hour with no request, whatever the sign-in choice.
const ONE_HOUR = 60 * 60;

/**
 * The token's lifetime in seconds at each (re-)issue: 30 days from sign-in with "Keep me signed in", 8 hours from
 * sign-in without, however often it is used; an operator's also restarts a one-hour idle limit on each request (never
 * past that end). Exported for its test.
 */
export function tokenMaxAge(token: Record<string, unknown> | undefined, nowSeconds: number): number {
  const signedInAt = typeof token?.signedInAt === 'number' ? token.signedInAt : nowSeconds;
  const left = signedInAt + (token?.remember ? THIRTY_DAYS : EIGHT_HOURS) - nowSeconds;
  return token?.operator ? Math.min(left, ONE_HOUR) : left;
}

const nowSeconds = () => Math.floor(Date.now() / 1000);

// The ID token's claims, validated at the trust boundary (AGENTS.md 3.7). `email_verified` stays undefined when absent;
// identity decides what counts as verified (ADR-009 point 4).
const idTokenClaims = z.object({
  iss: z.string().min(1),
  sub: z.string().min(1),
  email: z.email(),
  // `.optional()` keeps the key optional: under zod 4 a transform alone makes it required, and External ID omits it.
  email_verified: z
    .unknown()
    .optional()
    .transform((v) => (v === undefined ? undefined : v === true)),
  name: z.string().min(1).optional(),
});

const isDiscovery = (input: string | URL | Request) =>
  (input instanceof Request ? input.url : String(input)).endsWith('/.well-known/openid-configuration');

let identity: IdentityContract | undefined;
/**
 * The app's one identity module instance (also used by the workspace context, AIV-P0-010). Our own tenant's issuer is
 * trusted without `email_verified`; with no tenant, none is.
 */
export const getIdentity = (): IdentityContract =>
  (identity ??= createIdentity(getDb(), { trustedIssuer: env().auth?.issuer ?? '' }));

export const authConfigured = (): boolean => env().auth !== null;

/** "Continue with Google" goes straight to Google; otherwise it opens the tenant's page. */
export const googleConfigured = (): boolean => Boolean(env().auth?.google);

// Auth.js's stable `type` codes (the class name is minified in production); anything else is never echoed.
const AUTH_ERROR_TYPES: ReadonlySet<string> = new Set<AuthError['type'] | 'Configuration'>([
  'AccessDenied',
  'AccountNotLinked',
  'AdapterError',
  'CallbackRouteError',
  'Configuration',
  'CredentialsSignin',
  'DuplicateConditionalUI',
  'EmailSignInError',
  'ErrorPageLoop',
  'EventError',
  'ExperimentalFeatureNotEnabled',
  'InvalidCallbackUrl',
  'InvalidCheck',
  'InvalidEndpoints',
  'InvalidProvider',
  'JWTSessionError',
  'MissingAdapter',
  'MissingAdapterMethods',
  'MissingAuthorize',
  'MissingCSRF',
  'MissingSecret',
  'MissingWebAuthnAutocomplete',
  'OAuthAccountNotLinked',
  'OAuthCallbackError',
  'OAuthProfileParseError',
  'OAuthSignInError',
  'SessionTokenError',
  'SignOutError',
  'UnknownAction',
  'UnsupportedStrategy',
  'UntrustedHost',
  'Verification',
  'WebAuthnVerificationError',
]);

const authErrorCode = (error: Error): string => {
  const type: unknown = (error as { type?: unknown }).type;
  return typeof type === 'string' && AUTH_ERROR_TYPES.has(type) ? type : 'UnknownAuthError';
};

// Auth.js keeps the original error in `cause.err`. Only its class name and a code-shaped `code` are logged, so a
// failed sign-in can be told apart (PKCE, token endpoint, identity refusal) without its message or details.
const CAUSE_NAME = /^(?:[A-Z][A-Za-z]{0,60})?Error$/;
const CAUSE_CODE = /^(?=[A-Za-z0-9_]*[_\d]|[A-Z0-9_]+$)[A-Za-z0-9_]{3,64}$/;
const authErrorCause = (error: Error): Record<string, string> => {
  const err: unknown = (error.cause as { err?: unknown } | undefined)?.err;
  if (!(err instanceof Error)) return {};
  const code: unknown = (err as { code?: unknown }).code;
  return {
    ...(CAUSE_NAME.test(err.name) && { 'credalent.auth.cause': err.name }),
    ...(typeof code === 'string' && CAUSE_CODE.test(code) && { 'credalent.auth.cause_code': code }),
  };
};

/**
 * One side of the sign-in: recruiters, or candidates (candidateAuth.ts, AIV-P0-011). Each side has its own session
 * cookie, its own Auth.js endpoints and its own sign-in page; Auth.js also salts the session encryption with the cookie
 * name, so one side's cookie never decodes on the other.
 */
export type SignInSide = {
  cookie: string;
  basePath: string;
  signInPage: string;
};

const RECRUITER: SignInSide = {
  cookie: '__Host-credalent-session',
  basePath: '/api/auth',
  signInPage: '/sign-in',
};

/**
 * Exported for its test (auth.test.ts): the logger and the refusal path must never print personal data, and the
 * session length follows "Keep me signed in". `remember` is that choice, read from the sign-in request.
 */
export function authConfig(
  auth: NonNullable<WebEnv['auth']>,
  remember = false,
  side: SignInSide = RECRUITER,
): NextAuthConfig {
  return {
    secret: auth.secret,
    basePath: side.basePath,
    // AUTH_URL sets the public origin on Azure (infra/modules/web.bicep); locally and in e2e the request host is trusted.
    trustHost: true,
    providers: [
      {
        id: 'entra',
        name: 'Credalent',
        type: 'oidc',
        issuer: auth.issuer,
        clientId: auth.clientId,
        clientSecret: auth.clientSecret,
        authorization: { params: { scope: 'openid profile email' } },
        checks: ['pkce', 'state', 'nonce'],
        // Auth.js fetches metadata from `${issuer}/.well-known/...`; External ID serves it on the subdomain host.
        [customFetch]: (input: string | URL | Request, init?: RequestInit) =>
          fetch(isDiscovery(input) ? auth.discovery : input, init),
      },
      ...(auth.google
        ? [
            Google({
              clientId: auth.google.clientId,
              clientSecret: auth.google.clientSecret,
              // The mocked provider of the end-to-end tests; Google's own issuer otherwise.
              ...(auth.google.issuer && { issuer: auth.google.issuer }),
              // `select_account`: Google always asks which account, so the next person at a shared computer does not
              // land in the previous recruiter's account (Sign out ends only our session).
              authorization: { params: { scope: 'openid profile email', prompt: 'select_account' } },
              checks: ['pkce', 'state', 'nonce'],
            }),
          ]
        : []),
    ],
    // Auth.js's default logger prints causes and details, which can carry an email (AGENTS.md 1.2): codes only.
    logger: {
      error: (error) => log.error({ area: 'auth', code: authErrorCode(error), ...authErrorCause(error) }, 'auth error'),
      warn: (code) => log.warn({ area: 'auth', code }, 'auth warning'),
    },
    pages: { signIn: side.signInPage, error: side.signInPage },
    // The cookie lives as long as the longest session; the token inside expires on its own clock (jwt.encode below).
    session: { strategy: 'jwt', maxAge: THIRTY_DAYS },
    // Each token expires on its own clock (tokenMaxAge); an expired token fails decode and Auth.js drops the cookie.
    jwt: {
      encode: (params) => encode({ ...params, maxAge: tokenMaxAge(params.token, nowSeconds()) }),
    },
    cookies: {
      sessionToken: {
        name: side.cookie,
        options: { httpOnly: true, secure: true, sameSite: 'lax', path: '/' },
      },
    },
    callbacks: {
      // The proxy's check (sessionProxy): no session goes to this side's sign-in, remembering where it was going.
      authorized: ({ request, auth: session }) =>
        Boolean(session?.user?.id) ||
        NextResponse.redirect(
          new URL(signInPath(request.nextUrl.pathname, request.nextUrl.search, side.signInPage), request.url),
        ),
      async signIn({ user, profile }) {
        const claims = idTokenClaims.safeParse(profile);
        if (!claims.success) return false;
        try {
          const found = await getIdentity().upsertUserFromIdToken({
            issuer: claims.data.iss,
            subject: claims.data.sub,
            email: claims.data.email,
            emailVerified: claims.data.email_verified,
            displayName: claims.data.name ?? null,
          });
          // Auth.js passes this same `user` object to the jwt callback below (no adapter), so the id travels on, and
          // the stored email (verified, lower-case) is what the operator list is compared with (operator.ts).
          user.id = found.id;
          user.email = found.email;
          return true;
        } catch (error) {
          if (error instanceof IdentityError) return `${side.signInPage}?error=${error.code}`;
          throw error;
        }
      },
      // Only the identity user id, the "Keep me signed in" choice, the sign-in time and whether an operator signed in
      // go into the cookie: no name, email or token. A token from before signedInAt existed is dropped (sign in again),
      // or it would slide forever. The operator flag sets the session length only; operator.ts checks the list per request.
      // A person added to PLATFORM_OPERATOR_EMAILS after signing in has no flag: platformOperator() sends them to sign in.
      jwt: ({ token, user }) =>
        user?.id
          ? {
              sub: user.id,
              remember,
              signedInAt: nowSeconds(),
              operator: env().platformOperators.has(user.email ?? ''),
            }
          : typeof token.signedInAt === 'number'
            ? token
            : null,
      session: ({ session, token }) => ({
        expires: session.expires,
        user: { id: token.sub ?? '' },
        operator: token['operator'] === true,
      }),
    },
  };
}

export const { handlers, auth, signIn, signOut } = NextAuth((request) => {
  const settings = env().auth;
  // Callers check authConfigured() first; reaching here without settings is a bug, not a user error.
  if (!settings) throw new Error('Recruiter sign-in is not configured.');
  // Only the sign-in callback request uses it (startSignIn sets it); everywhere else the token already holds the choice.
  return authConfig(settings, request?.cookies.get(REMEMBER_COOKIE)?.value === '1');
});

/**
 * Ends only the caller's own session (clears `__Host-credalent-session`), then redirects. Also clears the console's
 * once-per-session marker, so the next operator session records "ops.console_opened" again (ADR-012). Sign out and
 * the consent page's "Use another account" (AIV-P1-262) both end a session this way.
 */
export async function endOwnSession(redirectTo: string): Promise<void> {
  // Expired with the same attributes: a __Host- cookie is only replaced by a Secure, path=/ one.
  (await cookies()).set({ ...consoleOpenedCookie(''), maxAge: 0 });
  await signOut({ redirectTo });
}

/**
 * The proxy form of `auth`: runs the `authorized` callback above and re-issues the session cookie, which ends 8 hours
 * (or 30 days with "Keep me signed in") after sign-in, and an operator's after one idle hour (tokenMaxAge).
 */
// next-auth's overloads do not type the (request, event) middleware call it supports at runtime.
export const sessionProxy = auth as unknown as (request: NextRequest, event: NextFetchEvent) => Promise<Response>;

/** Whether the session was signed in as a platform operator (its length, tokenMaxAge); the list is checked apart. */
export async function sessionSignedInAsOperator(): Promise<boolean> {
  if (!authConfigured()) return false;
  return ((await auth()) as { operator?: unknown } | null)?.operator === true;
}

/** The signed-in user's identity id, or null. The one way server code learns who is signed in (AIV-P0-010 builds on it). */
export async function getSessionUserId(): Promise<string | null> {
  if (!authConfigured()) return null;
  return (await auth())?.user?.id || null;
}
