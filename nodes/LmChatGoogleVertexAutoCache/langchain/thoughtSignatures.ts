export const THOUGHT_SIGNATURES_KWARG = '__gemini_function_call_thought_signatures__';

const SIGNATURE_TTL_MS = 15 * 60 * 1000;
const MAX_STORE_ENTRIES = 2000;

interface StoredSignatureEntry {
	signature: string;
	expiresAtMs: number;
}

const thoughtSignatureStore = new Map<string, StoredSignatureEntry>();

function pruneExpiredEntries(nowMs: number): void {
	for (const [key, entry] of thoughtSignatureStore.entries()) {
		if (entry.expiresAtMs <= nowMs) {
			thoughtSignatureStore.delete(key);
		}
	}

	if (thoughtSignatureStore.size > MAX_STORE_ENTRIES) {
		const overflow = thoughtSignatureStore.size - MAX_STORE_ENTRIES;
		let removed = 0;
		for (const key of thoughtSignatureStore.keys()) {
			thoughtSignatureStore.delete(key);
			removed += 1;
			if (removed >= overflow) {
				break;
			}
		}
	}
}

export function saveThoughtSignatures(
	signaturesByToolCallId: Record<string, string>,
	nowMs: number = Date.now(),
): void {
	pruneExpiredEntries(nowMs);
	for (const [toolCallId, signature] of Object.entries(signaturesByToolCallId)) {
		if (toolCallId && signature) {
			thoughtSignatureStore.set(toolCallId, {
				signature,
				expiresAtMs: nowMs + SIGNATURE_TTL_MS,
			});
		}
	}
}

export function getThoughtSignature(
	toolCallId: string | undefined,
	additionalKwargs?: Record<string, unknown>,
	nowMs: number = Date.now(),
): string | undefined {
	if (!toolCallId) {
		return undefined;
	}

	// 1. Primary source: AIMessage.additional_kwargs
	const fromKwargs = additionalKwargs?.[THOUGHT_SIGNATURES_KWARG];
	if (fromKwargs && typeof fromKwargs === 'object') {
		const signatureMap = fromKwargs as Record<string, unknown>;
		const direct = signatureMap[toolCallId];
		if (typeof direct === 'string' && direct.length > 0) {
			return direct;
		}
	}

	// 2. Backup source: short-TTL in-memory store
	const stored = thoughtSignatureStore.get(toolCallId);
	if (!stored) {
		return undefined;
	}
	if (stored.expiresAtMs <= nowMs) {
		thoughtSignatureStore.delete(toolCallId);
		return undefined;
	}
	return stored.signature;
}

export function clearThoughtSignatureStore(): void {
	thoughtSignatureStore.clear();
}