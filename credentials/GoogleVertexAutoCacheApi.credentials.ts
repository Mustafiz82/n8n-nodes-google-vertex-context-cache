import type { Icon, ICredentialType, INodeProperties } from 'n8n-workflow';

export class GoogleVertexAutoCacheApi implements ICredentialType {
	name = 'googleVertexAutoCacheApi';

	displayName = 'Google Vertex Auto Cache API';

	documentationUrl = 'https://docs.cloud.google.com/iam/docs/service-account-creds';

	icon: Icon = {
		light: 'file:vertexAutoCache.svg',
		dark: 'file:vertexAutoCache.dark.svg',
	};

	properties: INodeProperties[] = [
		{
			displayName: 'Service Account Email',
			name: 'email',
			type: 'string',
			placeholder: 'my-service-account@my-project.iam.gserviceaccount.com',
			default: '',
			required: true,
			description: 'The client_email value from your Google Cloud Service Account JSON key',
		},
		{
			displayName: 'Private Key',
			name: 'privateKey',
			type: 'string',
			typeOptions: {
				password: true,
				rows: 5,
			},
			default: '',
			required: true,
			description: 'The private_key value from your Google Cloud Service Account JSON key',
		},
	];
}