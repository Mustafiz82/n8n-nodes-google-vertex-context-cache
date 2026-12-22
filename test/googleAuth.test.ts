import { generateKeyPairSync } from 'crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
	clearAccessTokenCache,
	getVertexAccessToken,
	normalizePrivateKey,
} from '../nodes/LmChatGoogleVertexAutoCache/auth/googleServiceAccountAuth';

describe('Google Service Account RS256 OAuth2 auth', () => {
	const { privateKey } = generateKeyPairSync('rsa', {
		modulusLength: 2048,
		privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
		publicKeyEncoding: { type: 'spki', format: 'pem' },
	});

	beforeEach(() => {
		clearAccessTokenCache();
	});

	it('normalizes literal \\n escapes in private keys', () => {
		const escaped = privateKey.replace(/\n/g, '\\n');
		expect(normalizePrivateKey(escaped)).toBe(privateKey.trim());
	});

	it('caches access tokens and refreshes 60 seconds before expiry', async () => {
		let callCount = 0;
		const mockFetch = vi.fn(async () => {
			callCount += 1;
			return {
				ok: true,
				status: 200,
				statusText: 'OK',
				text: async () =>
					JSON.stringify({
						access_token: `token-${callCount}`,
						expires_in: 3600,
					}),
			};
		});

		const creds = { email: 'bot@proj.iam.gserviceaccount.com', privateKey };
		const t0 = 1_700_000_000_000;

		// Parallel initial calls deduplicate to 1 OAuth2 HTTP call
		const [a, b] = await Promise.all([
			getVertexAccessToken(creds, { fetchFn: mockFetch, nowMs: t0 }),
			getVertexAccessToken(creds, { fetchFn: mockFetch, nowMs: t0 }),
		]);
		expect(a).toBe('token-1');
		expect(b).toBe('token-1');
		expect(mockFetch).toHaveBeenCalledTimes(1);

		// Still valid 120s before expiry
		const c = await getVertexAccessToken(creds, {
			fetchFn: mockFetch,
			nowMs: t0 + (3600 - 120) * 1000,
		});
		expect(c).toBe('token-1');
		expect(mockFetch).toHaveBeenCalledTimes(1);

		// Within 60s buffer -> refreshes
		const d = await getVertexAccessToken(creds, {
			fetchFn: mockFetch,
			nowMs: t0 + (3600 - 59) * 1000,
		});
		expect(d).toBe('token-2');
		expect(mockFetch).toHaveBeenCalledTimes(2);
	});
});