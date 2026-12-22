import { createHash, createSign } from 'crypto';

export interface GoogleServiceAccountCredentials {
    email: string;
    privateKey: string;
}

export type FetchLike = (
    input: string,
    init?: {
        method?: string;
        headers?: Record<string, string>;
        body?: string;
    },
) => Promise<{
    ok: boolean;
    status: number;
    statusText: string;
    text(): Promise<string>;
}>;

interface CachedTokenEntry {
    accessToken: string;
    expiresAtMs: number;
}

const GOOGLE_OAUTH_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const CLOUD_PLATFORM_SCOPE = 'https://www.googleapis.com/auth/cloud-platform';
const TOKEN_REFRESH_BUFFER_MS = 60_000;
const JWT_LIFETIME_SECONDS = 3600;

const tokenCache = new Map<string, CachedTokenEntry>();
const inFlightTokenRequests = new Map<string, Promise<string>>();

export function normalizePrivateKey(privateKey: string): string {
    const normalized = privateKey.replace(/\\n/g, '\n').trim();
    if (!normalized) {
        throw new Error('Google Service Account private key must not be empty.');
    }
    return normalized;
}

function base64UrlEncode(input: string | Buffer): string {
    return Buffer.from(input).toString('base64url');
}

export function createServiceAccountJwt(
    credentials: GoogleServiceAccountCredentials,
    nowSeconds: number = Math.floor(Date.now() / 1000),
): string {
    const email = credentials.email.trim();
    if (!email) {
        throw new Error('Google Service Account email must not be empty.');
    }
    const privateKey = normalizePrivateKey(credentials.privateKey);

    const header = {
        alg: 'RS256',
        typ: 'JWT',
    };

    const payload = {
        iss: email,
        scope: CLOUD_PLATFORM_SCOPE,
        aud: GOOGLE_OAUTH_TOKEN_URL,
        iat: nowSeconds,
        exp: nowSeconds + JWT_LIFETIME_SECONDS,
    };

    const encodedHeader = base64UrlEncode(JSON.stringify(header));
    const encodedPayload = base64UrlEncode(JSON.stringify(payload));
    const signingInput = `${encodedHeader}.${encodedPayload}`;

    const signer = createSign('RSA-SHA256');
    signer.update(signingInput, 'utf8');
    signer.end();
    const signature = signer.sign(privateKey, 'base64url');

    return `${signingInput}.${signature}`;
}

function buildCredentialCacheKey(credentials: GoogleServiceAccountCredentials): string {
    return createHash('sha256')
        .update(`${credentials.email.trim()}\n${normalizePrivateKey(credentials.privateKey)}`, 'utf8')
        .digest('hex');
}

export function clearAccessTokenCache(): void {
    tokenCache.clear();
    inFlightTokenRequests.clear();
}

function tryParseJson<T>(rawText: string): T | null {
    try {
        return JSON.parse(rawText) as T;
    } catch {
        return null;
    }
}

export async function getVertexAccessToken(
    credentials: GoogleServiceAccountCredentials,
    options?: {
        fetchFn?: FetchLike;
        nowMs?: number;
        forceRefresh?: boolean;
    },
): Promise<string> {
    const nowMs = options?.nowMs ?? Date.now();
    const cacheKey = buildCredentialCacheKey(credentials);

    if (!options?.forceRefresh) {
        const cached = tokenCache.get(cacheKey);
        if (cached && cached.expiresAtMs - TOKEN_REFRESH_BUFFER_MS > nowMs) {
            return cached.accessToken;
        }
    }

    const existingInFlight = inFlightTokenRequests.get(cacheKey);
    if (existingInFlight) {
        return existingInFlight;
    }

    const fetchFn: FetchLike = options?.fetchFn ?? fetch;

    const tokenPromise = (async (): Promise<string> => {
        const jwt = createServiceAccountJwt(credentials, Math.floor(nowMs / 1000));
        const body = new URLSearchParams({
            grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
            assertion: jwt,
        }).toString();

        const response = await fetchFn(GOOGLE_OAUTH_TOKEN_URL, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/x-www-form-urlencoded',
            },
            body,
        });

        const rawText = await response.text();
        if (!response.ok) {
            throw new Error(
                `Failed to obtain Google OAuth2 access token (${response.status} ${response.statusText}): ${rawText}`,
            );
        }

        const parsed = tryParseJson<{ access_token?: string; expires_in?: number }>(rawText);
        if (!parsed) {
            throw new Error(`Invalid JSON returned from Google OAuth2 token endpoint: ${rawText}`);
        }

        if (!parsed.access_token) {
            throw new Error('Google OAuth2 response did not contain an access_token.');
        }

        const expiresInSeconds = typeof parsed.expires_in === 'number' ? parsed.expires_in : 3600;
        tokenCache.set(cacheKey, {
            accessToken: parsed.access_token,
            expiresAtMs: nowMs + expiresInSeconds * 1000,
        });

        return parsed.access_token;
    })();

    inFlightTokenRequests.set(cacheKey, tokenPromise);
    try {
        return await tokenPromise;
    } finally {
        inFlightTokenRequests.delete(cacheKey);
    }
}