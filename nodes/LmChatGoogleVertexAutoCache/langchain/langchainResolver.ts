import type { BaseChatModel } from '@langchain/core/language_models/chat_models';
import type { AIMessage } from '@langchain/core/messages';

export interface ResolvedLangChainCore {
	BaseChatModel: typeof BaseChatModel;
	AIMessage: typeof AIMessage;
}

let cachedLangChainCore: ResolvedLangChainCore | null = null;

function getParentDir(filePath: string): string | null {
	const clean = filePath.replace(/[\\/]+$/, '');
	const slashIdx = Math.max(clean.lastIndexOf('/'), clean.lastIndexOf('\\'));
	if (slashIdx <= 0) {
		return null;
	}
	return clean.slice(0, slashIdx);
}

function joinPath(...segments: string[]): string {
	const sep = segments[0]?.includes('\\') ? '\\' : '/';
	return segments
		.map((s, idx) => (idx === 0 ? s.replace(/[\\/]+$/, '') : s.replace(/^[\\/]+|[\\/]+$/g, '')))
		.filter(Boolean)
		.join(sep);
}

function safeResolve(
	resolveFn: ((id: string, options?: { paths?: string[] }) => string) | null,
	specifier: string,
	paths?: string[],
): string | null {
	if (!resolveFn) {
		return null;
	}
	try {
		return paths ? resolveFn(specifier, { paths }) : resolveFn(specifier);
	} catch {
		return null;
	}
}

function buildCandidateSearchRoots(
	resolveFn: ((id: string, options?: { paths?: string[] }) => string) | null,
): string[] {
	const roots = new Set<string>();

	const n8nWorkflowPath = safeResolve(resolveFn, 'n8n-workflow');
	if (n8nWorkflowPath) {
		let dir = getParentDir(n8nWorkflowPath);
		for (let i = 0; i < 8 && dir; i += 1) {
			roots.add(dir);
			roots.add(joinPath(dir, 'node_modules'));
			roots.add(joinPath(dir, '@n8n', 'n8n-nodes-langchain'));
			roots.add(joinPath(dir, 'node_modules', '@n8n', 'n8n-nodes-langchain'));
			dir = getParentDir(dir);
		}
	}

	if (typeof module !== 'undefined' && Array.isArray(module.paths)) {
		for (const p of module.paths) {
			roots.add(p);
			roots.add(joinPath(p, '@n8n', 'n8n-nodes-langchain'));
		}
	}

	return Array.from(roots);
}

async function tryDynamicImport<T>(specifier: string): Promise<T | null> {
	try {
		return (await import(specifier)) as T;
	} catch {
		return null;
	}
}

export async function resolveLangChainCoreAsync(): Promise<ResolvedLangChainCore> {
	if (cachedLangChainCore) {
		return cachedLangChainCore;
	}

	const resolveFn =
		typeof require === 'function' && typeof require.resolve === 'function'
			? (id: string, options?: { paths?: string[] }) => require.resolve(id, options)
			: null;

	// 1. Try bare specifier first (matches Vitest ESM and hoisted n8n installs)
	let chatModelsMod = await tryDynamicImport<{ BaseChatModel: typeof BaseChatModel }>(
		'@langchain/core/language_models/chat_models',
	);
	let messagesMod = await tryDynamicImport<{ AIMessage: typeof AIMessage }>(
		'@langchain/core/messages',
	);

	// 2. Fallback: walk upward from n8n-workflow in n8n's runtime module graph
	if (!chatModelsMod || !messagesMod) {
		const searchPaths = buildCandidateSearchRoots(resolveFn);
		const chatModelsId = safeResolve(
			resolveFn,
			'@langchain/core/language_models/chat_models',
			searchPaths,
		);
		const messagesId = safeResolve(resolveFn, '@langchain/core/messages', searchPaths);

		if (chatModelsId && !chatModelsMod) {
			chatModelsMod = await tryDynamicImport<{ BaseChatModel: typeof BaseChatModel }>(chatModelsId);
		}
		if (messagesId && !messagesMod) {
			messagesMod = await tryDynamicImport<{ AIMessage: typeof AIMessage }>(messagesId);
		}
	}

	if (!chatModelsMod?.BaseChatModel || !messagesMod?.AIMessage) {
		throw new Error(
			'Unable to resolve @langchain/core from n8n runtime module graph or local node_modules.',
		);
	}

	cachedLangChainCore = {
		BaseChatModel: chatModelsMod.BaseChatModel,
		AIMessage: messagesMod.AIMessage,
	};

	return cachedLangChainCore;
}

export function resolveLangChainCore(): ResolvedLangChainCore {
	if (cachedLangChainCore) {
		return cachedLangChainCore;
	}

	const resolveFn =
		typeof require === 'function' && typeof require.resolve === 'function'
			? (id: string, options?: { paths?: string[] }) => require.resolve(id, options)
			: null;

	const loadFn =
		typeof module !== 'undefined' && typeof module.require === 'function'
			? (id: string) => module.require(id)
			: null;

	if (!loadFn) {
		throw new Error('CommonJS module.require is unavailable to resolve @langchain/core.');
	}

	const searchPaths = buildCandidateSearchRoots(resolveFn);

	const chatModelsId =
		safeResolve(resolveFn, '@langchain/core/language_models/chat_models', searchPaths) ??
		safeResolve(resolveFn, '@langchain/core/language_models/chat_models') ??
		'@langchain/core/language_models/chat_models';

	const messagesId =
		safeResolve(resolveFn, '@langchain/core/messages', searchPaths) ??
		safeResolve(resolveFn, '@langchain/core/messages') ??
		'@langchain/core/messages';

	const chatModelsMod = loadFn(chatModelsId) as {
		BaseChatModel: typeof BaseChatModel;
	};
	const messagesMod = loadFn(messagesId) as {
		AIMessage: typeof AIMessage;
	};

	cachedLangChainCore = {
		BaseChatModel: chatModelsMod.BaseChatModel,
		AIMessage: messagesMod.AIMessage,
	};

	return cachedLangChainCore;
}