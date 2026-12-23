import {
	NodeConnectionTypes,
	NodeOperationError,
	type ICredentialTestFunctions,
	type ICredentialsDecrypted,
	type ILoadOptionsFunctions,
	type INodeCredentialTestResult,
	type INodeListSearchResult,
	type INodePropertyOptions,
	type INodeType,
	type INodeTypeDescription,
	type ISupplyDataFunctions,
	type SupplyData,
} from 'n8n-workflow';
import { getVertexAccessToken } from './auth/googleServiceAccountAuth';
import { type CachingMode } from './cache/cacheLifecycle';
import {
	ALL_WEEKDAYS,
	parse12HourDateTimeInTimezone,
	parseTimeToMinutes,
	type Weekday,
} from './cache/scheduleWindow';
import { createVertexAutoCacheChatModel } from './langchain/VertexAutoCacheChatModel';
import { listAvailableModels } from './vertex/models';
import {
	type ThinkingLevel,
	type VertexSafetySetting,
} from './vertex/vertexRestClient';

interface GoogleServiceAccountCredentialData {
	email?: string;
	privateKey?: string;
}

function tryParseSafetySettings(raw: unknown): VertexSafetySetting[] | undefined {
	if (!raw || typeof raw !== 'object') {
		return undefined;
	}
	const collection = raw as { values?: Array<{ category?: string; threshold?: string }> };
	if (!Array.isArray(collection.values) || collection.values.length === 0) {
		return undefined;
	}
	const mapped = collection.values
		.filter((item) => Boolean(item.category && item.threshold))
		.map((item) => ({
			category: String(item.category),
			threshold: String(item.threshold),
		}));
	return mapped.length > 0 ? mapped : undefined;
}

function parseStopSequences(raw: unknown): string[] | undefined {
	if (Array.isArray(raw)) {
		const list = raw.map(String).map((s) => s.trim()).filter(Boolean);
		return list.length > 0 ? list : undefined;
	}
	if (typeof raw === 'string' && raw.trim()) {
		const list = raw
			.split(',')
			.map((s) => s.trim())
			.filter(Boolean);
		return list.length > 0 ? list : undefined;
	}
	return undefined;
}

export class LmChatGoogleVertexAutoCache implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'Google Vertex Chat Model (Auto Cache)',
		name: 'lmChatGoogleVertexAutoCache',
		icon: {
			light: 'file:vertexAutoCache.svg',
			dark: 'file:vertexAutoCache.dark.svg',
		},
		group: ['transform'],
		version: 1,
		subtitle: '={{$parameter["modelName"]}} · Cache: {{$parameter["cachingMode"]}}',
		description:
			'Chat with Google Vertex AI Gemini models with automatic explicit context caching and full tool calling',
		defaults: {
			name: 'Google Vertex Chat Model (Auto Cache)',
		},
		codex: {
			categories: ['AI'],
			subcategories: {
				AI: ['Language Models', 'Root Nodes'],
				'Language Models': ['Chat Models (Recommended)'],
			},
			resources: {
				primaryDocumentation: [
					{
						url: 'https://docs.cloud.google.com/gemini/platform/models/capabilities/context-caching',
					},
				],
			},
		},
		inputs: [],
		outputs: [NodeConnectionTypes.AiLanguageModel],
		outputNames: ['Model'],
		credentials: [
			{
				name: 'googleVertexAutoCacheApi',
				required: true,
				testedBy: 'googleVertexAutoCacheApiTest',
			},
		],
		properties: [
			{
				displayName: 'Project ID',
				name: 'projectId',
				type: 'resourceLocator',
				default: { mode: 'list', value: '' },
				required: true,
				description: 'Select or enter your Google Cloud Project ID',
				modes: [
					{
						displayName: 'From List',
						name: 'list',
						type: 'list',
						typeOptions: {
							searchListMethod: 'searchProjects',
							searchable: true,
						},
					},
					{
						displayName: 'By ID',
						name: 'id',
						type: 'string',
						placeholder: 'my-gcp-project-id',
					},
				],
			},
			{
				displayName: 'Region',
				name: 'region',
				type: 'options',
				default: 'global',
				required: true,
				description: 'Vertex AI endpoint location (supports expressions for any GCP region)',
				options: [
					{ name: 'Asia Northeast 1 (Tokyo)', value: 'asia-northeast1' },
					{ name: 'Asia South 1 (Mumbai)', value: 'asia-south1' },
					{ name: 'Asia Southeast 1 (Singapore)', value: 'asia-southeast1' },
					{ name: 'Europe West 1 (Belgium)', value: 'europe-west1' },
					{ name: 'Europe West 4 (Netherlands)', value: 'europe-west4' },
					{ name: 'Global', value: 'global' },
					{ name: 'US Central 1 (Iowa)', value: 'us-central1' },
					{ name: 'US East 4 (Virginia)', value: 'us-east4' },
					{ name: 'US West 1 (Oregon)', value: 'us-west1' },
				],
			},
			{
				displayName: 'Model Name or ID',
				name: 'modelName',
				type: 'options',
				default: 'gemini-3.5-flash-lite',
				required: true,
				description:
					'Choose from the list, or specify an ID using an <a href="https://docs.n8n.io/code/expressions/">expression</a>',
				typeOptions: {
					loadOptionsMethod: 'getModels',
					loadOptionsDependsOn: ['projectId.value', 'region', 'cachingMode'],
				},
			},
			{
				displayName: 'Custom Model ID',
				name: 'customModelName',
				type: 'string',
				default: '',
				required: true,
				placeholder: 'gemini-3.8-flash',
				description: 'Custom Vertex AI Gemini model ID to use',
				displayOptions: {
					show: {
						modelName: ['__custom__'],
					},
				},
			},
			{
				displayName: 'Caching Mode',
				name: 'cachingMode',
				type: 'options',
				default: 'off',
				required: true,
				description: 'Controls whether explicit Vertex AI context caching is used',
				options: [
					{
						name: 'Off (Uncached / Implicit Only)',
						value: 'off',
						description: 'Normal uncached REST calls; Google implicit caching still applies',
					},
					{
						name: 'Always (24/7 Explicit Cache)',
						value: 'always',
						description: 'Automatically create, reuse, and extend explicit caches 24/7',
					},
					{
						name: 'Scheduled Window',
						value: 'scheduled',
						description:
							'Use explicit caching only inside the configured day/time window; normal uncached calls outside',
					},
					{
						name: 'One-Time (Until Date & Time)',
						value: 'until',
						description:
							'Cache once until a specific date and time, then stop permanently without repeating',
					},
				],
			},
			{
				displayName: 'Cache TTL (Seconds)',
				name: 'ttlSeconds',
				type: 'number',
				default: 3600,
				required: true,
				typeOptions: {
					minValue: 60,
				},
				description: 'Lifetime in seconds for newly created or extended explicit caches',
				displayOptions: {
					show: {
						cachingMode: ['always', 'scheduled', 'until'],
					},
				},
			},
			{
				displayName: 'Min Remaining TTL (Seconds)',
				name: 'minRemainingSeconds',
				type: 'number',
				default: 300,
				required: true,
				typeOptions: {
					minValue: 0,
				},
				description:
					'Extend an active cache via PATCH when its remaining lifetime drops below this threshold',
				displayOptions: {
					show: {
						cachingMode: ['always', 'scheduled', 'until'],
					},
				},
			},
			{
				displayName: 'Timezone',
				name: 'timezone',
				type: 'options',
				default: 'UTC',
				required: true,
				description: 'IANA timezone used to evaluate the caching window or expiration timestamp',
				displayOptions: {
					show: {
						cachingMode: ['scheduled', 'until'],
					},
				},
				options: [
					{ name: 'Africa/Cairo (UTC+02:00)', value: 'Africa/Cairo' },
					{ name: 'Africa/Johannesburg (UTC+02:00)', value: 'Africa/Johannesburg' },
					{ name: 'America/Chicago (US Central)', value: 'America/Chicago' },
					{ name: 'America/Los_Angeles (US Pacific)', value: 'America/Los_Angeles' },
					{ name: 'America/New_York (US Eastern)', value: 'America/New_York' },
					{ name: 'America/Sao_Paulo (Brazil)', value: 'America/Sao_Paulo' },
					{ name: 'America/Toronto (Canada Eastern)', value: 'America/Toronto' },
					{ name: 'Asia/Bangkok (UTC+07:00)', value: 'Asia/Bangkok' },
					{ name: 'Asia/Dhaka (Bangladesh, UTC+06:00)', value: 'Asia/Dhaka' },
					{ name: 'Asia/Dubai (UAE, UTC+04:00)', value: 'Asia/Dubai' },
					{ name: 'Asia/Hong_Kong (UTC+08:00)', value: 'Asia/Hong_Kong' },
					{ name: 'Asia/Jakarta (UTC+07:00)', value: 'Asia/Jakarta' },
					{ name: 'Asia/Karachi (Pakistan, UTC+05:00)', value: 'Asia/Karachi' },
					{ name: 'Asia/Kolkata (India, UTC+05:30)', value: 'Asia/Kolkata' },
					{ name: 'Asia/Riyadh (Saudi Arabia, UTC+03:00)', value: 'Asia/Riyadh' },
					{ name: 'Asia/Seoul (Korea, UTC+09:00)', value: 'Asia/Seoul' },
					{ name: 'Asia/Shanghai (China, UTC+08:00)', value: 'Asia/Shanghai' },
					{ name: 'Asia/Singapore (UTC+08:00)', value: 'Asia/Singapore' },
					{ name: 'Asia/Tokyo (Japan, UTC+09:00)', value: 'Asia/Tokyo' },
					{ name: 'Australia/Sydney (Australia Eastern)', value: 'Australia/Sydney' },
					{ name: 'Custom IANA Timezone...', value: '__custom__' },
					{ name: 'Europe/Amsterdam (CET/CEST)', value: 'Europe/Amsterdam' },
					{ name: 'Europe/Berlin (CET/CEST)', value: 'Europe/Berlin' },
					{ name: 'Europe/London (UK, GMT/BST)', value: 'Europe/London' },
					{ name: 'Europe/Paris (CET/CEST)', value: 'Europe/Paris' },
					{ name: 'Pacific/Auckland (New Zealand)', value: 'Pacific/Auckland' },
					{ name: 'UTC', value: 'UTC' },
				],
			},
			{
				displayName: 'Custom IANA Timezone',
				name: 'customTimezone',
				type: 'string',
				default: '',
				required: true,
				placeholder: 'America/Argentina/Buenos_Aires',
				description: 'Enter any valid IANA timezone identifier',
				displayOptions: {
					show: {
						cachingMode: ['scheduled', 'until'],
						timezone: ['__custom__'],
					},
				},
			},
			{
				displayName: 'End Date (YYYY-MM-DD)',
				name: 'untilDate',
				type: 'string',
				default: '',
				required: true,
				placeholder: '2026-12-23',
				description: 'Date in the configured timezone when caching stops permanently (YYYY-MM-DD)',
				displayOptions: {
					show: {
						cachingMode: ['until'],
					},
				},
			},
			{
				displayName: 'End Hour (1–12)',
				name: 'untilHour',
				type: 'number',
				default: 6,
				required: true,
				typeOptions: {
					minValue: 1,
					maxValue: 12,
				},
				description: '12-hour clock hour (1 to 12) when caching stops',
				displayOptions: {
					show: {
						cachingMode: ['until'],
					},
				},
			},
			{
				displayName: 'End Minute (0–59)',
				name: 'untilMinute',
				type: 'number',
				default: 0,
				required: true,
				typeOptions: {
					minValue: 0,
					maxValue: 59,
				},
				description: 'Minute of the hour (0 to 59) when caching stops',
				displayOptions: {
					show: {
						cachingMode: ['until'],
					},
				},
			},
			{
				displayName: 'AM / PM',
				name: 'untilAmPm',
				type: 'options',
				default: 'PM',
				required: true,
				description: 'Select AM or PM for the cutoff time',
				displayOptions: {
					show: {
						cachingMode: ['until'],
					},
				},
				options: [
					{ name: 'AM', value: 'AM' },
					{ name: 'PM', value: 'PM' },
				],
			},
			{
				displayName: 'Start Time',
				name: 'startTime',
				type: 'string',
				default: '09:00 AM',
				required: true,
				placeholder: '09:00 AM',
				description:
					'Window start time in the configured timezone (supports 12h AM/PM like 09:00 AM or 24h like 09:00)',
				displayOptions: {
					show: {
						cachingMode: ['scheduled'],
					},
				},
			},
			{
				displayName: 'End Time',
				name: 'endTime',
				type: 'string',
				default: '11:00 PM',
				required: true,
				placeholder: '11:00 PM',
				description:
					'Window end time (supports 12h AM/PM or 24h); if earlier than Start Time, wraps overnight until this time',
				displayOptions: {
					show: {
						cachingMode: ['scheduled'],
					},
				},
			},
			{
				displayName: 'Active Days',
				name: 'activeDays',
				type: 'multiOptions',
				default: [...ALL_WEEKDAYS],
				required: true,
				description: 'Days of the week when explicit caching is active',
				displayOptions: {
					show: {
						cachingMode: ['scheduled'],
					},
				},
				options: [
					{ name: 'Friday', value: 'Fri' },
					{ name: 'Monday', value: 'Mon' },
					{ name: 'Saturday', value: 'Sat' },
					{ name: 'Sunday', value: 'Sun' },
					{ name: 'Thursday', value: 'Thu' },
					{ name: 'Tuesday', value: 'Tue' },
					{ name: 'Wednesday', value: 'Wed' },
				],
			},
			{
				displayName: 'Options',
				name: 'options',
				type: 'collection',
				placeholder: 'Add Option',
				default: {},
				options: [
					{
						displayName: 'Cache Label',
						name: 'cacheLabel',
						type: 'string',
						default: '',
						placeholder: 'support-agent',
						description: 'Optional prefix for displayName in Google Cloud Console',
					},
					{
						displayName: 'Cache Version Key',
						name: 'cacheVersionKey',
						type: 'string',
						default: '',
						placeholder: 'v1',
						description:
							'Optional version string included in the fingerprint to force cache rotation',
					},
					{
						displayName: 'Fallback to Uncached on Error',
						name: 'fallbackToUncached',
						type: 'boolean',
						default: true,
						description:
							'Whether to complete the request uncached if explicit cache creation or lookup fails',
					},
					{
						displayName: 'Maximum Output Tokens',
						name: 'maxOutputTokens',
						type: 'number',
						default: 2048,
						typeOptions: {
							minValue: 1,
						},
						description: 'Maximum number of tokens to generate in the response',
					},
					{
						displayName: 'Safety Settings',
						name: 'safetySettings',
						type: 'fixedCollection',
						typeOptions: {
							multipleValues: true,
						},
						default: {},
						description: 'Vertex AI content safety filter thresholds',
						options: [
							{
								displayName: 'Setting',
								name: 'values',
								values: [
									{
										displayName: 'Safety Category',
										name: 'category',
										type: 'options',
										default: 'HARM_CATEGORY_DANGEROUS_CONTENT',
										options: [
											{ name: 'Civic Integrity', value: 'HARM_CATEGORY_CIVIC_INTEGRITY' },
											{
												name: 'Dangerous Content',
												value: 'HARM_CATEGORY_DANGEROUS_CONTENT',
											},
											{ name: 'Harassment', value: 'HARM_CATEGORY_HARASSMENT' },
											{ name: 'Hate Speech', value: 'HARM_CATEGORY_HATE_SPEECH' },
											{
												name: 'Sexually Explicit',
												value: 'HARM_CATEGORY_SEXUALLY_EXPLICIT',
											},
										],
									},
									{
										displayName: 'Safety Threshold',
										name: 'threshold',
										type: 'options',
										default: 'BLOCK_MEDIUM_AND_ABOVE',
										options: [
											{ name: 'Block Low and Above', value: 'BLOCK_LOW_AND_ABOVE' },
											{ name: 'Block Medium and Above', value: 'BLOCK_MEDIUM_AND_ABOVE' },
											{ name: 'Block None', value: 'BLOCK_NONE' },
											{ name: 'Block Only High', value: 'BLOCK_ONLY_HIGH' },
											{ name: 'Off', value: 'OFF' },
										],
									},
								],
							},
						],
					},
					{
						displayName: 'Stop Sequences',
						name: 'stopSequences',
						type: 'string',
						default: '',
						placeholder: 'END, STOP',
						description: 'Comma-separated list of stop sequences',
					},
					{
						displayName: 'Temperature',
						name: 'temperature',
						type: 'number',
						default: 0.4,
						typeOptions: {
							minValue: 0,
							maxValue: 2,
							numberPrecision: 2,
						},
						description: 'Controls randomness in the output (0 to 2)',
					},
					{
						displayName: 'Thinking Level (Gemini 3+)',
						name: 'thinkingLevel',
						type: 'options',
						default: '',
						description: 'Optional reasoning budget for Gemini 3+ models',
						options: [
							{ name: 'Default (Unset)', value: '' },
							{ name: 'High', value: 'HIGH' },
							{ name: 'Low', value: 'LOW' },
							{ name: 'Medium', value: 'MEDIUM' },
							{ name: 'Minimal', value: 'MINIMAL' },
						],
					},
					{
						displayName: 'Top K',
						name: 'topK',
						type: 'number',
						default: 32,
						typeOptions: {
							minValue: 1,
						},
						description: 'Limits token sampling to the top K candidates',
					},
					{
						displayName: 'Top P',
						name: 'topP',
						type: 'number',
						default: 1,
						typeOptions: {
							minValue: 0,
							maxValue: 1,
							numberPrecision: 2,
						},
						description: 'Nucleus sampling probability threshold (0 to 1)',
					},
				],
			},
		],
	};

	methods = {
		credentialTest: {
			async googleVertexAutoCacheApiTest(
				this: ICredentialTestFunctions,
				credential: ICredentialsDecrypted,
			): Promise<INodeCredentialTestResult> {
				const creds = (credential.data ?? {}) as GoogleServiceAccountCredentialData;
				const email = creds.email?.trim() || '';
				const privateKey = creds.privateKey || '';

				if (!email || !privateKey) {
					return {
						status: 'Error',
						message: 'Service Account Email and Private Key are both required.',
					};
				}

				try {
					await getVertexAccessToken({ email, privateKey }, { forceRefresh: true });
					return {
						status: 'OK',
						message: 'Connection tested successfully',
					};
				} catch (err) {
					const message = err instanceof Error ? err.message : String(err);
					return {
						status: 'Error',
						message: `Authentication failed: ${message}`,
					};
				}
			},
		},
		listSearch: {
			async searchProjects(
				this: ILoadOptionsFunctions,
				filter?: string,
			): Promise<INodeListSearchResult> {
				const creds = (await this.getCredentials(
					'googleVertexAutoCacheApi',
				)) as GoogleServiceAccountCredentialData;
				if (!creds.email || !creds.privateKey) {
					return { results: [] };
				}

				const accessToken = await getVertexAccessToken({
					email: creds.email,
					privateKey: creds.privateKey,
				});

				const response = await fetch(
					'https://cloudresourcemanager.googleapis.com/v1/projects?filter=lifecycleState:ACTIVE',
					{
						method: 'GET',
						headers: {
							Authorization: `Bearer ${accessToken}`,
						},
					},
				);

				if (!response.ok) {
					return { results: [] };
				}

				const data = (await response.json()) as {
					projects?: Array<{ projectId?: string; name?: string }>;
				};

				const lowerFilter = filter?.trim().toLowerCase() || '';
				const results = (data.projects ?? [])
					.filter((p) => Boolean(p.projectId))
					.filter((p) => {
						if (!lowerFilter) return true;
						return (
							p.projectId!.toLowerCase().includes(lowerFilter) ||
							(p.name?.toLowerCase().includes(lowerFilter) ?? false)
						);
					})
					.map((p) => ({
						name: p.name ? `${p.name} (${p.projectId})` : p.projectId!,
						value: p.projectId!,
					}));

				return { results };
			},
		},
		loadOptions: {
			async getModels(this: ILoadOptionsFunctions): Promise<INodePropertyOptions[]> {
				let creds: GoogleServiceAccountCredentialData = {};
				try {
					creds = (await this.getCredentials(
						'googleVertexAutoCacheApi',
					)) as GoogleServiceAccountCredentialData;
				} catch {
					creds = {};
				}

				let projectId = '';
				try {
					projectId =
						(this.getNodeParameter('projectId', '', {
							extractValue: true,
						}) as string) || '';
				} catch {
					projectId = '';
				}

				const region = (this.getNodeParameter('region', 'global') as string) || 'global';
				const cachingMode = (this.getNodeParameter('cachingMode', 'off') as string) || 'off';

				let accessToken: string | undefined;
				if (creds.email && creds.privateKey && projectId.trim()) {
					try {
						accessToken = await getVertexAccessToken({
							email: creds.email,
							privateKey: creds.privateKey,
						});
					} catch {
						accessToken = undefined;
					}
				}

				return listAvailableModels({
					accessToken,
					projectId,
					region,
					cachingMode,
				});
			},
		},
	};

	async supplyData(this: ISupplyDataFunctions, itemIndex: number): Promise<SupplyData> {
		const rawCredentials = (await this.getCredentials(
			'googleVertexAutoCacheApi',
		)) as GoogleServiceAccountCredentialData;
		const email = rawCredentials.email?.trim() || '';
		const privateKey = rawCredentials.privateKey || '';

		const selectedTimezone =
			(this.getNodeParameter('timezone', itemIndex, 'UTC') as string).trim() || 'UTC';
		const timezone =
			selectedTimezone === '__custom__'
				? (this.getNodeParameter('customTimezone', itemIndex, 'UTC') as string).trim() || 'UTC'
				: selectedTimezone;



		if (!email || !privateKey) {
			throw new NodeOperationError(
				this.getNode(),
				'Google Vertex Auto Cache API credential must include both Service Account Email and Private Key.',
			);
		}

		const projectId = (
			this.getNodeParameter('projectId', itemIndex, '', { extractValue: true }) as string
		).trim();
		if (!projectId) {
			throw new NodeOperationError(this.getNode(), 'Project ID must not be empty.');
		}



		const region =
			(this.getNodeParameter('region', itemIndex, 'global') as string).trim() || 'global';

		const selectedModel = (
			this.getNodeParameter('modelName', itemIndex, 'gemini-3.5-flash-lite') as string
		).trim();
		const modelName =
			selectedModel === '__custom__'
				? (this.getNodeParameter('customModelName', itemIndex, '') as string).trim()
				: selectedModel;

		if (!modelName) {
			throw new NodeOperationError(this.getNode(), 'Model Name or ID must not be empty.');
		}

		const cachingMode = this.getNodeParameter('cachingMode', itemIndex, 'off') as CachingMode;
		const ttlSeconds = Number(this.getNodeParameter('ttlSeconds', itemIndex, 3600));
		const minRemainingSeconds = Number(
			this.getNodeParameter('minRemainingSeconds', itemIndex, 300),
		);

		let schedule:
			| {
				timezone: string;
				startTime: string;
				endTime: string;
				activeDays: Weekday[];
			}
			| undefined;
		let activeUntilMs: number | undefined;

		if (cachingMode === 'scheduled') {
			// const timezone =
			// 	(this.getNodeParameter('timezone', itemIndex, 'UTC') as string).trim() || 'UTC';
			const startTime = (this.getNodeParameter('startTime', itemIndex, '09:00') as string).trim();
			const endTime = (this.getNodeParameter('endTime', itemIndex, '23:00') as string).trim();
			const activeDays = this.getNodeParameter('activeDays', itemIndex, [
				...ALL_WEEKDAYS,
			]) as Weekday[];

			try {
				parseTimeToMinutes(startTime, 'startTime');
				parseTimeToMinutes(endTime, 'endTime');
			} catch (err) {
				throw new NodeOperationError(this.getNode(), err as Error);
			}

			schedule = { timezone, startTime, endTime, activeDays };
		}
		if (cachingMode === 'until') {
			const untilDate = (this.getNodeParameter('untilDate', itemIndex, '') as string).trim();
			const untilHour = Number(this.getNodeParameter('untilHour', itemIndex, 6));
			const untilMinute = Number(this.getNodeParameter('untilMinute', itemIndex, 0));
			const untilAmPm = this.getNodeParameter('untilAmPm', itemIndex, 'PM') as 'AM' | 'PM';

			try {
				activeUntilMs = parse12HourDateTimeInTimezone(
					untilDate,
					untilHour,
					untilMinute,
					untilAmPm,
					timezone,
				);
			} catch (err) {
				throw new NodeOperationError(this.getNode(), err as Error);
			}
		}

		const options = (this.getNodeParameter('options', itemIndex, {}) ?? {}) as Record<
			string,
			unknown
		>;

		const thinkingLevelRaw =
			typeof options.thinkingLevel === 'string' && options.thinkingLevel.trim()
				? (options.thinkingLevel.trim() as ThinkingLevel)
				: undefined;

		const model = await createVertexAutoCacheChatModel({
			credentials: { email, privateKey },
			projectId,
			region,
			modelName,
			cachingMode,
			ttlSeconds: Number.isFinite(ttlSeconds) ? Math.max(60, ttlSeconds) : 3600,
			minRemainingSeconds: Number.isFinite(minRemainingSeconds)
				? Math.max(0, minRemainingSeconds)
				: 300,
			schedule,
			activeUntilMs,
			cacheLabel: typeof options.cacheLabel === 'string' ? options.cacheLabel : undefined,
			cacheVersionKey:
				typeof options.cacheVersionKey === 'string' ? options.cacheVersionKey : undefined,
			fallbackToUncached:
				typeof options.fallbackToUncached === 'boolean' ? options.fallbackToUncached : true,
			temperature: typeof options.temperature === 'number' ? options.temperature : undefined,
			maxOutputTokens:
				typeof options.maxOutputTokens === 'number' ? options.maxOutputTokens : undefined,
			topP: typeof options.topP === 'number' ? options.topP : undefined,
			topK: typeof options.topK === 'number' ? options.topK : undefined,
			stopSequences: parseStopSequences(options.stopSequences),
			thinkingLevel: thinkingLevelRaw,
			safetySettings: tryParseSafetySettings(options.safetySettings),
			onWarning: (msg) => this.logger.warn(msg),
		});

		return {
			response: model,
		};
	}
}