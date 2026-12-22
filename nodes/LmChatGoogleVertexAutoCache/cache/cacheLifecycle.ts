import { type FetchLike } from '../auth/googleServiceAccountAuth';
import {
	type VertexContent,
	type VertexSystemInstruction,
} from '../langchain/messageMapper';
import {
	type VertexTool,
	type VertexToolConfig,
} from '../schemas/toolSchemaConverter';
import {
	buildCachedContentResourceUrl,
	buildCachedContentsUrl,
	buildVertexModelResource,
} from '../vertex/endpoint';
import {
	buildCacheDisplayName,
	computeCacheFingerprint,
	extractFingerprintFromDisplayName,
} from './cacheKey';
import { isWithinScheduleWindow, type ScheduleWindowConfig } from './scheduleWindow';

export type CachingMode = 'off' | 'always' | 'scheduled' | 'until';

export interface ExplicitCacheEntry {
	name: string;
	model: string;
	displayName: string;
	expireTimeMs: number;
	fingerprint: string;
}

export interface EnsureCacheInput {
	accessToken: string;
	projectId: string;
	region: string;
	modelName: string;
	cachingMode: CachingMode;
	ttlSeconds: number;
	minRemainingSeconds: number;
	schedule?: ScheduleWindowConfig;
	activeUntilMs?: number;
	cacheLabel?: string;
	cacheVersionKey?: string;
	fallbackToUncached: boolean;
	systemInstruction?: VertexSystemInstruction;
	tools?: VertexTool[];
	toolConfig?: VertexToolConfig;
	skipMemoryLookup?: boolean;
	nowMs?: number;
	fetchFn?: FetchLike;
	onWarning?: (message: string) => void;
}

export interface EnsureCacheResult {
	cacheName?: string;
	fingerprint: string;
	status:
		| 'mode_off'
		| 'outside_schedule'
		| 'until_expired'
		| 'memory_hit'
		| 'extended'
		| 'remote_hit'
		| 'created'
		| 'fallback_uncached';
	warning?: string;
}

interface VertexCachedContentResource {
	name?: string;
	model?: string;
	displayName?: string;
	expireTime?: string;
}

interface VertexListCachedContentsResponse {
	cachedContents?: VertexCachedContentResource[];
	nextPageToken?: string;
}

interface RemoteCacheLookupResult {
	entry: ExplicitCacheEntry | null;
	errorMessage?: string;
}

const DEFAULT_CACHE_PLACEHOLDER_CONTENTS: VertexContent[] = [
	{ role: 'user', parts: [{ text: 'Context initialized.' }] },
	{ role: 'model', parts: [{ text: 'Ready.' }] },
];

const memoryCacheMap = new Map<string, ExplicitCacheEntry>();
const inFlightCacheOps = new Map<string, Promise<EnsureCacheResult>>();

export function clearExplicitCacheMemory(): void {
	memoryCacheMap.clear();
	inFlightCacheOps.clear();
}

export function evictCachedEntry(fingerprint: string): void {
	memoryCacheMap.delete(fingerprint);
}

export function getCachedEntryFromMemory(fingerprint: string): ExplicitCacheEntry | undefined {
	return memoryCacheMap.get(fingerprint);
}

function tryParseJson<T>(raw: string): T | null {
	try {
		return JSON.parse(raw) as T;
	} catch {
		return null;
	}
}

function parseExpireTimeMs(expireTime: string | undefined, fallbackMs: number): number {
	if (!expireTime) {
		return fallbackMs;
	}
	const parsed = Date.parse(expireTime);
	return Number.isNaN(parsed) ? fallbackMs : parsed;
}

function modelMatches(
	remoteModel: string | undefined,
	expectedResource: string,
	modelName: string,
): boolean {
	if (!remoteModel) {
		return false;
	}
	return remoteModel === expectedResource || remoteModel.endsWith(`/models/${modelName}`);
}

function computeEffectiveTtlSeconds(
	requestedTtlSeconds: number,
	activeUntilMs: number | undefined,
	nowMs: number,
): number {
	const baseTtl = Math.max(60, Math.floor(requestedTtlSeconds));
	if (typeof activeUntilMs !== 'number') {
		return baseTtl;
	}
	const remainingUntilCutoff = Math.floor((activeUntilMs - nowMs) / 1000);
	return Math.max(60, Math.min(baseTtl, remainingUntilCutoff));
}

function shouldExtendCache(
	entry: ExplicitCacheEntry,
	minRemainingSeconds: number,
	activeUntilMs: number | undefined,
	nowMs: number,
): boolean {
	const remainingSeconds = (entry.expireTimeMs - nowMs) / 1000;
	if (remainingSeconds <= 0 || remainingSeconds >= minRemainingSeconds) {
		return false;
	}
	// In "until" mode, don't extend if the cache already lasts past activeUntilMs
	if (typeof activeUntilMs === 'number' && entry.expireTimeMs >= activeUntilMs - 5_000) {
		return false;
	}
	return true;
}

export function isRecoverableCacheError(status: number, bodyText: string): boolean {
	const lower = bodyText.toLowerCase();
	if (status === 400) {
		return (
			lower.includes('minimum') ||
			lower.includes('too small') ||
			lower.includes('min_total_token_count') ||
			lower.includes('total_token_count') ||
			lower.includes('at least') ||
			lower.includes('not supported') ||
			lower.includes('does not support caching') ||
			lower.includes('context caching')
		);
	}
	if (status === 403 || status === 404 || status === 429 || status >= 500) {
		return true;
	}
	return false;
}

async function extendCacheTtl(
	entry: ExplicitCacheEntry,
	region: string,
	ttlSeconds: number,
	accessToken: string,
	nowMs: number,
	fetchFn: FetchLike,
): Promise<ExplicitCacheEntry | null> {
	const patchUrl = `${buildCachedContentResourceUrl(region, entry.name)}?updateMask=ttl`;
	const response = await fetchFn(patchUrl, {
		method: 'PATCH',
		headers: {
			Authorization: `Bearer ${accessToken}`,
			'Content-Type': 'application/json',
		},
		body: JSON.stringify({
			ttl: `${ttlSeconds}s`,
		}),
	});

	if (!response.ok) {
		return null;
	}

	const rawText = await response.text();
	const parsed = tryParseJson<VertexCachedContentResource>(rawText);
	const updated: ExplicitCacheEntry = {
		...entry,
		expireTimeMs: parseExpireTimeMs(parsed?.expireTime, nowMs + ttlSeconds * 1000),
	};
	memoryCacheMap.set(entry.fingerprint, updated);
	return updated;
}

async function findLiveRemoteCache(
	projectId: string,
	region: string,
	modelName: string,
	fingerprint: string,
	accessToken: string,
	nowMs: number,
	fetchFn: FetchLike,
): Promise<RemoteCacheLookupResult> {
	const baseListUrl = buildCachedContentsUrl(projectId, region);
	const expectedModelResource = buildVertexModelResource(projectId, region, modelName);

	let pageToken: string | undefined;
	let pageGuard = 0;

	while (pageGuard < 20) {
		pageGuard += 1;
		const url = pageToken
			? `${baseListUrl}?pageSize=100&pageToken=${encodeURIComponent(pageToken)}`
			: `${baseListUrl}?pageSize=100`;

		const response = await fetchFn(url, {
			method: 'GET',
			headers: {
				Authorization: `Bearer ${accessToken}`,
			},
		});

		if (!response.ok) {
			const errorBody = await response.text();
			return {
				entry: null,
				errorMessage: `Failed to list Vertex cachedContents (${response.status} ${response.statusText}): ${errorBody}`,
			};
		}

		const rawText = await response.text();
		const parsed = tryParseJson<VertexListCachedContentsResponse>(rawText);
		const items = parsed?.cachedContents ?? [];

		for (const item of items) {
			if (!item.name) continue;
			if (!modelMatches(item.model, expectedModelResource, modelName)) continue;

			const itemFp = extractFingerprintFromDisplayName(item.displayName);
			if (itemFp !== fingerprint) continue;

			const expireTimeMs = parseExpireTimeMs(item.expireTime, 0);
			if (expireTimeMs <= nowMs) continue;

			return {
				entry: {
					name: item.name,
					model: item.model || expectedModelResource,
					displayName: item.displayName || '',
					expireTimeMs,
					fingerprint,
				},
			};
		}

		if (!parsed?.nextPageToken) {
			break;
		}
		pageToken = parsed.nextPageToken;
	}

	return { entry: null };
}

async function resolveCacheInternal(
	input: EnsureCacheInput,
	fingerprint: string,
	nowMs: number,
): Promise<EnsureCacheResult> {
	const fetchFn: FetchLike = input.fetchFn ?? fetch;
	const activeUntilMs = input.cachingMode === 'until' ? input.activeUntilMs : undefined;
	const ttlSeconds = computeEffectiveTtlSeconds(input.ttlSeconds, activeUntilMs, nowMs);
	const minRemainingSeconds = Math.max(0, Math.floor(input.minRemainingSeconds));

	// 1. Check in-memory cache first
	if (!input.skipMemoryLookup) {
		const memEntry = memoryCacheMap.get(fingerprint);
		if (memEntry) {
			const remainingSeconds = (memEntry.expireTimeMs - nowMs) / 1000;
			if (remainingSeconds <= 0) {
				memoryCacheMap.delete(fingerprint);
			} else if (shouldExtendCache(memEntry, minRemainingSeconds, activeUntilMs, nowMs)) {
				const extended = await extendCacheTtl(
					memEntry,
					input.region,
					ttlSeconds,
					input.accessToken,
					nowMs,
					fetchFn,
				);
				if (extended) {
					return {
						cacheName: extended.name,
						fingerprint,
						status: 'extended',
					};
				}
				memoryCacheMap.delete(fingerprint);
			} else {
				return {
					cacheName: memEntry.name,
					fingerprint,
					status: 'memory_hit',
				};
			}
		}
	}

	// 2. Cold-start / RAM miss -> scan remote /cachedContents
	const lookup = await findLiveRemoteCache(
		input.projectId,
		input.region,
		input.modelName,
		fingerprint,
		input.accessToken,
		nowMs,
		fetchFn,
	);

	if (lookup.errorMessage) {
		if (input.fallbackToUncached) {
			input.onWarning?.(
				`Vertex explicit cache lookup failed; falling back to uncached: ${lookup.errorMessage}`,
			);
			return {
				fingerprint,
				status: 'fallback_uncached',
				warning: lookup.errorMessage,
			};
		}
		throw new Error(lookup.errorMessage);
	}

	const remoteMatch = lookup.entry;

	if (remoteMatch) {
		memoryCacheMap.set(fingerprint, remoteMatch);
		if (shouldExtendCache(remoteMatch, minRemainingSeconds, activeUntilMs, nowMs)) {
			const extended = await extendCacheTtl(
				remoteMatch,
				input.region,
				ttlSeconds,
				input.accessToken,
				nowMs,
				fetchFn,
			);
			if (extended) {
				return {
					cacheName: extended.name,
					fingerprint,
					status: 'extended',
				};
			}
		} else {
			return {
				cacheName: remoteMatch.name,
				fingerprint,
				status: 'remote_hit',
			};
		}
	}

	// 3. Create new explicit cache on miss
	const createUrl = buildCachedContentsUrl(input.projectId, input.region);
	const modelResource = buildVertexModelResource(input.projectId, input.region, input.modelName);
	const displayName = buildCacheDisplayName(input.cacheLabel, fingerprint);

	const createPayload: Record<string, unknown> = {
		model: modelResource,
		displayName,
		ttl: `${ttlSeconds}s`,
		contents: DEFAULT_CACHE_PLACEHOLDER_CONTENTS,
	};

	if (input.systemInstruction) {
		createPayload.systemInstruction = input.systemInstruction;
	}
	if (input.tools && input.tools.length > 0) {
		createPayload.tools = input.tools;
	}
	if (input.toolConfig) {
		createPayload.toolConfig = input.toolConfig;
	}

	const createResponse = await fetchFn(createUrl, {
		method: 'POST',
		headers: {
			Authorization: `Bearer ${input.accessToken}`,
			'Content-Type': 'application/json',
		},
		body: JSON.stringify(createPayload),
	});

	const rawCreateText = await createResponse.text();
	if (!createResponse.ok) {
		const errorMsg = `Vertex cache creation failed (${createResponse.status} ${createResponse.statusText}): ${rawCreateText}`;
		if (input.fallbackToUncached && isRecoverableCacheError(createResponse.status, rawCreateText)) {
			input.onWarning?.(`Falling back to uncached call: ${errorMsg}`);
			return {
				fingerprint,
				status: 'fallback_uncached',
				warning: errorMsg,
			};
		}
		throw new Error(errorMsg);
	}

	const created = tryParseJson<VertexCachedContentResource>(rawCreateText);
	if (!created?.name) {
		const errorMsg = `Vertex cache creation response missing "name": ${rawCreateText}`;
		if (input.fallbackToUncached) {
			input.onWarning?.(errorMsg);
			return {
				fingerprint,
				status: 'fallback_uncached',
				warning: errorMsg,
			};
		}
		throw new Error(errorMsg);
	}

	const entry: ExplicitCacheEntry = {
		name: created.name,
		model: created.model || modelResource,
		displayName: created.displayName || displayName,
		expireTimeMs: parseExpireTimeMs(created.expireTime, nowMs + ttlSeconds * 1000),
		fingerprint,
	};

	memoryCacheMap.set(fingerprint, entry);

	return {
		cacheName: entry.name,
		fingerprint,
		status: 'created',
	};
}

export async function ensureExplicitCache(input: EnsureCacheInput): Promise<EnsureCacheResult> {
	const nowMs = input.nowMs ?? Date.now();
	const fingerprint = computeCacheFingerprint({
		projectId: input.projectId,
		region: input.region,
		modelName: input.modelName,
		cacheVersionKey: input.cacheVersionKey,
		systemInstruction: input.systemInstruction,
		normalizedTools: input.tools,
		toolConfig: input.toolConfig,
	});

	if (input.cachingMode === 'off') {
		return { fingerprint, status: 'mode_off' };
	}

	if (input.cachingMode === 'scheduled') {
		if (!input.schedule || !isWithinScheduleWindow(input.schedule, new Date(nowMs))) {
			return { fingerprint, status: 'outside_schedule' };
		}
	}

	if (input.cachingMode === 'until') {
		if (typeof input.activeUntilMs !== 'number' || nowMs >= input.activeUntilMs) {
			return { fingerprint, status: 'until_expired' };
		}
	}

	// Deduplicate concurrent requests targeting the same cache fingerprint
	const existingPromise = inFlightCacheOps.get(fingerprint);
	if (existingPromise) {
		return existingPromise;
	}

	const opPromise = resolveCacheInternal(input, fingerprint, nowMs);
	inFlightCacheOps.set(fingerprint, opPromise);
	try {
		return await opPromise;
	} finally {
		inFlightCacheOps.delete(fingerprint);
	}
}