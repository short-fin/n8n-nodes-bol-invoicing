import type { ICredentialType, Icon, IAuthenticate, INodeProperties } from 'n8n-workflow';

export class BolRetailerOAuth2Api implements ICredentialType {
	name = 'bolRetailerOAuth2Api';
	displayName = 'Bol.com Retailer OAuth2 API';
	icon: Icon = {
		light: 'file:bolRetailerOAuth2Api.svg',
		dark: 'file:bolRetailerOAuth2Api.dark.svg',
	};
	extends = ['oAuth2Api'];
	documentationUrl =
		'https://api.bol.com/retailer/public/redoc/v10/retailer.html#operation/getInvoiceRequests';

	properties: INodeProperties[] = [
		{
			displayName: 'Grant Type',
			name: 'grantType',
			type: 'hidden',
			default: 'clientCredentials',
		},
		{
			displayName: 'Access Token URL',
			name: 'accessTokenUrl',
			type: 'hidden',
			default: 'https://login.bol.com/token',
		},
		{
			displayName: 'Authentication',
			name: 'authentication',
			type: 'hidden',
			default: 'header',
		},
	];

	authenticate: IAuthenticate = {
		type: 'generic',
		properties: {
			auth: {
				username: '={{$credentials.clientId}}',
				password: '={{$credentials.clientSecret}}',
				sendImmediately: true,
			},
		},
	};

	test = {
		request: {
			baseURL: 'https://api.bol.com',
			url: '/retailer/shipments/invoices/requests',
			method: 'GET' as const,
			headers: {
				Accept: 'application/vnd.retailer.v10+json',
			},
			qs: {
				state: 'OPEN',
			},
		},
	};
}