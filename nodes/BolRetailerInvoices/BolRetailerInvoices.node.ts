import type {
	IExecuteFunctions,
	INodeExecutionData,
	INodeType,
	INodeTypeDescription,
	IHttpRequestOptions,
	IDataObject,
	JsonObject,
} from 'n8n-workflow';
import { NodeConnectionTypes, NodeApiError, NodeOperationError, sleep } from 'n8n-workflow';
import { randomBytes } from 'crypto';

const BOL_CREDENTIAL = 'bolRetailerOAuth2Api';
const BASE_URL = 'https://api.bol.com';
const ACCEPT_JSON = 'application/vnd.retailer.v10+json';
const ACCEPT_PDF = 'application/vnd.retailer.v10+pdf';
const ACCEPT_XLSX =
	'application/vnd.retailer.v10+openxmlformats-officedocument.spreadsheetml.sheet';

/**
 * Perform an authenticated request against the Bol.com Retailer API.
 */
async function bolRequest(
	ctx: IExecuteFunctions,
	options: IHttpRequestOptions,
): Promise<IDataObject> {
	return (await ctx.helpers.httpRequestWithAuthentication.call(
		ctx,
		BOL_CREDENTIAL,
		{ ...options, baseURL: BASE_URL },
	)) as IDataObject;
}

/**
 * Download a file from the Bol.com Retailer API. The invoicing endpoints return
 * raw bytes (per the OpenAPI `type: string, format: byte` schemas), so the
 * response is stored as n8n binary data.
 */
async function downloadFile(
	ctx: IExecuteFunctions,
	options: { url: string; accept: string; qs?: IDataObject; fileName: string },
): Promise<INodeExecutionData> {
	const response = await ctx.helpers.httpRequestWithAuthentication.call(ctx, BOL_CREDENTIAL, {
		method: 'GET',
		baseURL: BASE_URL,
		url: options.url,
		headers: { Accept: options.accept },
		qs: options.qs,
		encoding: 'arraybuffer',
		returnFullResponse: true,
	});

	const buffer = Buffer.from(response.body as ArrayBuffer);
	const contentType =
		(response.headers?.['content-type'] as string | undefined) ?? options.accept;

	const binary = await ctx.helpers.prepareBinaryData(buffer, options.fileName, contentType);

	return {
		json: {
			fileName: binary.fileName,
			mimeType: binary.mimeType,
			fileSize: binary.fileSize,
		},
		binary: { data: binary },
	};
}

async function getOpenInvoiceRequests(
	ctx: IExecuteFunctions,
	itemIndex: number,
): Promise<INodeExecutionData[]> {
	const state = ctx.getNodeParameter('state', itemIndex, 'OPEN') as string;
	const shipmentId = ctx.getNodeParameter('shipmentId', itemIndex, '') as string;
	const page = ctx.getNodeParameter('page', itemIndex, 1) as number;

	const qs: IDataObject = { state, page };
	if (shipmentId) {
		qs['shipment-id'] = shipmentId;
	}

	const response = await bolRequest(ctx, {
		method: 'GET',
		url: '/retailer/shipments/invoices/requests',
		headers: { Accept: ACCEPT_JSON },
		qs,
	});

	return ctx.helpers.returnJsonArray((response.invoiceRequests as IDataObject[]) ?? response);
}

async function uploadInvoice(
	ctx: IExecuteFunctions,
	itemIndex: number,
): Promise<INodeExecutionData[]> {
	const shipmentId = ctx.getNodeParameter('shipmentId', itemIndex) as string;
	const binaryPropertyName = ctx.getNodeParameter('binaryPropertyName', itemIndex) as string;
	const waitForProcessing = ctx.getNodeParameter('waitForProcessing', itemIndex, false) as boolean;
	const pollIntervalSeconds = ctx.getNodeParameter('pollIntervalSeconds', itemIndex, 5) as number;
	const maxAttempts = ctx.getNodeParameter('maxAttempts', itemIndex, 6) as number;

	const binaryData = ctx.helpers.assertBinaryData(itemIndex, binaryPropertyName);
	const binaryBuffer = await ctx.helpers.getBinaryDataBuffer(itemIndex, binaryPropertyName);

	// Build a multipart/form-data body manually. Community nodes on n8n Cloud
	// may not declare runtime dependencies (e.g. `form-data`), so we construct
	// the payload with Buffers and let the API helper pass it through untouched.
	const boundary = `----n8nBoundary${randomBytes(16).toString('hex')}`;
	const filename = binaryData.fileName || 'invoice.pdf';
	const contentType = binaryData.mimeType || 'application/pdf';

	const preamble = Buffer.from(
		`--${boundary}\r\n` +
			`Content-Disposition: form-data; name="invoice"; filename="${filename}"\r\n` +
			`Content-Type: ${contentType}\r\n\r\n`,
	);
	const epilogue = Buffer.from(`\r\n--${boundary}--\r\n`);
	const body = Buffer.concat([preamble, binaryBuffer, epilogue]);

	const response = await bolRequest(ctx, {
		method: 'POST',
		url: `/retailer/shipments/invoices/${shipmentId}`,
		headers: {
			Accept: ACCEPT_JSON,
			'Content-Type': `multipart/form-data; boundary=${boundary}`,
		},
		body,
	});

	if (waitForProcessing && response.processStatusId) {
		const finalStatus = await pollProcessStatus(
			ctx,
			response.processStatusId as string,
			pollIntervalSeconds,
			maxAttempts,
		);
		return ctx.helpers.returnJsonArray(finalStatus);
	}

	return ctx.helpers.returnJsonArray(response);
}

async function pollProcessStatus(
	ctx: IExecuteFunctions,
	processStatusId: string,
	pollIntervalSeconds: number,
	maxAttempts: number,
): Promise<IDataObject> {
	let response: IDataObject = {};

	for (let attempt = 0; attempt < maxAttempts; attempt++) {
		response = await bolRequest(ctx, {
			method: 'GET',
			url: `/shared/process-status/${processStatusId}`,
			headers: { Accept: ACCEPT_JSON },
		});

		if (response.status !== 'PENDING') {
			return response;
		}

		if (attempt < maxAttempts - 1) {
			await sleep(pollIntervalSeconds * 1000);
		}
	}

	return response;
}

async function getManyInvoices(
	ctx: IExecuteFunctions,
	itemIndex: number,
): Promise<INodeExecutionData[]> {
	const periodStartDate = ctx.getNodeParameter('periodStartDate', itemIndex, '') as string;
	const periodEndDate = ctx.getNodeParameter('periodEndDate', itemIndex, '') as string;

	const qs: IDataObject = {};
	if (periodStartDate) {
		qs['period-start-date'] = periodStartDate;
	}
	if (periodEndDate) {
		qs['period-end-date'] = periodEndDate;
	}

	const item = await downloadFile(ctx, {
		url: '/retailer/invoices',
		accept: ACCEPT_JSON,
		qs,
		fileName: 'invoices.json',
	});

	return [item];
}

async function getInvoice(ctx: IExecuteFunctions, itemIndex: number): Promise<INodeExecutionData[]> {
	const invoiceId = ctx.getNodeParameter('invoiceId', itemIndex) as string;
	const format = ctx.getNodeParameter('invoiceFormat', itemIndex, 'json') as string;

	const isPdf = format === 'pdf';
	const item = await downloadFile(ctx, {
		url: `/retailer/invoices/${invoiceId}`,
		accept: isPdf ? ACCEPT_PDF : ACCEPT_JSON,
		fileName: `invoice-${invoiceId}.${isPdf ? 'pdf' : 'json'}`,
	});

	return [item];
}

async function getInvoiceSpecification(
	ctx: IExecuteFunctions,
	itemIndex: number,
): Promise<INodeExecutionData[]> {
	const invoiceId = ctx.getNodeParameter('invoiceId', itemIndex) as string;
	const format = ctx.getNodeParameter('specificationFormat', itemIndex, 'json') as string;
	const page = ctx.getNodeParameter('specificationPage', itemIndex, 0) as number;

	const isExcel = format === 'excel';
	const qs: IDataObject = {};
	if (page > 0) {
		qs.page = page;
	}

	const item = await downloadFile(ctx, {
		url: `/retailer/invoices/${invoiceId}/specification`,
		accept: isExcel ? ACCEPT_XLSX : ACCEPT_JSON,
		qs,
		fileName: `invoice-${invoiceId}-specification.${isExcel ? 'xlsx' : 'json'}`,
	});

	return [item];
}

async function getProcessStatus(
	ctx: IExecuteFunctions,
	itemIndex: number,
): Promise<INodeExecutionData[]> {
	const processStatusId = ctx.getNodeParameter('processStatusId', itemIndex) as string;

	const response = await bolRequest(ctx, {
		method: 'GET',
		url: `/shared/process-status/${processStatusId}`,
		headers: { Accept: ACCEPT_JSON },
	});

	return ctx.helpers.returnJsonArray(response);
}

export class BolRetailerInvoices implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'Bol.com Retailer Invoices',
		name: 'bolRetailerInvoices',
		icon: { light: 'file:bolRetailerInvoices.svg', dark: 'file:bolRetailerInvoices.dark.svg' },
		group: ['transform'],
		version: [1],
		subtitle: '={{$parameter["resource"] + ": " + $parameter["operation"]}}',
		description: 'Interact with Bol.com Retailer API v10 Invoicing and Process Status endpoints',
		defaults: {
			name: 'Bol.com Retailer Invoices',
		},
		inputs: [NodeConnectionTypes.Main],
		outputs: [NodeConnectionTypes.Main],
		usableAsTool: true,
		credentials: [
			{
				name: BOL_CREDENTIAL,
				required: true,
			},
		],
		properties: [
			{
				displayName: 'Resource',
				name: 'resource',
				type: 'options',
				noDataExpression: true,
				options: [
					{
						name: 'Shipment Invoice Upload',
						value: 'invoiceRequest',
						description:
							'List invoice requests from Bol.com and upload invoice PDFs for shipments',
					},
					{
						name: 'Bol.com Invoice',
						value: 'invoice',
						description: 'Download invoices and specifications issued by Bol.com',
					},
					{
						name: 'Process Status',
						value: 'processStatus',
						description: 'Check the status of asynchronous operations',
					},
				],
				default: 'invoiceRequest',
			},

			// ===================================================================
			// Invoice Request Operations
			// ===================================================================
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				displayOptions: {
					show: {
						resource: ['invoiceRequest'],
					},
				},
				options: [
					{
						name: 'Get Open',
						value: 'getOpen',
						description: 'Get open invoice requests',
						action: 'Get open invoice requests',
					},
					{
						name: 'Upload',
						value: 'upload',
						description: 'Upload an invoice PDF for a shipment',
						action: 'Upload invoice for shipment',
					},
				],
				default: 'getOpen',
			},

			// Get Open - State parameter
			{
				displayName: 'State',
				name: 'state',
				type: 'options',
				displayOptions: {
					show: {
						resource: ['invoiceRequest'],
						operation: ['getOpen'],
					},
				},
				options: [
					{ name: 'Open', value: 'OPEN' },
					{ name: 'Upload Error', value: 'UPLOAD_ERROR' },
					{ name: 'All', value: 'ALL' },
				],
				default: 'OPEN',
				description: 'Filter invoice requests by state',
			},

			// Get Open - Shipment ID (optional)
			{
				displayName: 'Shipment ID',
				name: 'shipmentId',
				type: 'string',
				displayOptions: {
					show: {
						resource: ['invoiceRequest'],
						operation: ['getOpen'],
					},
				},
				default: '',
				description: 'Filter invoice requests by shipment ID',
			},

			// Get Open - Page (optional)
			{
				displayName: 'Page',
				name: 'page',
				type: 'number',
				typeOptions: { minValue: 1 },
				displayOptions: {
					show: {
						resource: ['invoiceRequest'],
						operation: ['getOpen'],
					},
				},
				default: 1,
				description: 'The page number to retrieve',
			},

			// Upload - Shipment ID
			{
				displayName: 'Shipment ID',
				name: 'shipmentId',
				type: 'string',
				required: true,
				displayOptions: {
					show: {
						resource: ['invoiceRequest'],
						operation: ['upload'],
					},
				},
				default: '',
				description: 'The shipment ID to upload the invoice for',
			},

			// Upload - Binary Property Name
			{
				displayName: 'Binary Property Name',
				name: 'binaryPropertyName',
				type: 'string',
				displayOptions: {
					show: {
						resource: ['invoiceRequest'],
						operation: ['upload'],
					},
				},
				default: 'data',
				description: 'Name of the binary property containing the invoice PDF',
			},

			// Upload - Wait For Processing
			{
				displayName: 'Wait For Processing',
				name: 'waitForProcessing',
				type: 'boolean',
				displayOptions: {
					show: {
						resource: ['invoiceRequest'],
						operation: ['upload'],
					},
				},
				default: false,
				description: 'Whether to poll the process status until completion',
			},

			// Upload - Poll Interval
			{
				displayName: 'Poll Interval (Seconds)',
				name: 'pollIntervalSeconds',
				type: 'number',
				displayOptions: {
					show: {
						resource: ['invoiceRequest'],
						operation: ['upload'],
						waitForProcessing: [true],
					},
				},
				default: 5,
				description: 'Interval between status checks in seconds',
			},

			// Upload - Max Attempts
			{
				displayName: 'Max Attempts',
				name: 'maxAttempts',
				type: 'number',
				displayOptions: {
					show: {
						resource: ['invoiceRequest'],
						operation: ['upload'],
						waitForProcessing: [true],
					},
				},
				default: 6,
				description: 'Maximum number of polling attempts',
			},

			// ===================================================================
			// Invoice Operations
			// ===================================================================
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				displayOptions: {
					show: {
						resource: ['invoice'],
					},
				},
				options: [
					{
						name: 'Get Many',
						value: 'getMany',
						description: 'Download the list of invoices for a period',
						action: 'Download many invoices',
					},
					{
						name: 'Get',
						value: 'get',
						description: 'Download an invoice by ID',
						action: 'Download an invoice',
					},
					{
						name: 'Get Specification',
						value: 'getSpecification',
						description: 'Download an invoice specification by ID',
						action: 'Download an invoice specification',
					},
				],
				default: 'getMany',
			},

			// Get Many - Period Start Date
			{
				displayName: 'Period Start Date',
				name: 'periodStartDate',
				type: 'string',
				displayOptions: {
					show: {
						resource: ['invoice'],
						operation: ['getMany'],
					},
				},
				default: '',
				placeholder: 'YYYY-MM-DD',
				description: 'Start date for invoice period (YYYY-MM-DD). Defaults to 4 weeks ago.',
			},

			// Get Many - Period End Date
			{
				displayName: 'Period End Date',
				name: 'periodEndDate',
				type: 'string',
				displayOptions: {
					show: {
						resource: ['invoice'],
						operation: ['getMany'],
					},
				},
				default: '',
				placeholder: 'YYYY-MM-DD',
				description: 'End date for invoice period (YYYY-MM-DD). Defaults to today.',
			},

			// Get - Invoice ID
			{
				displayName: 'Invoice ID',
				name: 'invoiceId',
				type: 'string',
				required: true,
				displayOptions: {
					show: {
						resource: ['invoice'],
						operation: ['get'],
					},
				},
				default: '',
				description: 'The invoice ID to download',
			},

			// Get - Format
			{
				displayName: 'Format',
				name: 'invoiceFormat',
				type: 'options',
				displayOptions: {
					show: {
						resource: ['invoice'],
						operation: ['get'],
					},
				},
				options: [
					{ name: 'JSON', value: 'json' },
					{ name: 'PDF', value: 'pdf' },
				],
				default: 'json',
				description: 'The media format to download the invoice in',
			},

			// Get Specification - Invoice ID
			{
				displayName: 'Invoice ID',
				name: 'invoiceId',
				type: 'string',
				required: true,
				displayOptions: {
					show: {
						resource: ['invoice'],
						operation: ['getSpecification'],
					},
				},
				default: '',
				description: 'The invoice ID to download the specification for',
			},

			// Get Specification - Format
			{
				displayName: 'Format',
				name: 'specificationFormat',
				type: 'options',
				displayOptions: {
					show: {
						resource: ['invoice'],
						operation: ['getSpecification'],
					},
				},
				options: [
					{ name: 'JSON', value: 'json' },
					{ name: 'Excel', value: 'excel' },
				],
				default: 'json',
				description: 'The media format to download the specification in',
			},

			// Get Specification - Page
			{
				displayName: 'Page',
				name: 'specificationPage',
				type: 'number',
				typeOptions: { minValue: 0 },
				displayOptions: {
					show: {
						resource: ['invoice'],
						operation: ['getSpecification'],
					},
				},
				default: 0,
				description: 'The specification page to download. Leave at 0 for the first page.',
			},

			// ===================================================================
			// Process Status Operations
			// ===================================================================
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				displayOptions: {
					show: {
						resource: ['processStatus'],
					},
				},
				options: [
					{
						name: 'Get',
						value: 'get',
						description: 'Get process status by ID',
						action: 'Get process status',
					},
				],
				default: 'get',
			},

			// Get - Process Status ID
			{
				displayName: 'Process Status ID',
				name: 'processStatusId',
				type: 'string',
				required: true,
				displayOptions: {
					show: {
						resource: ['processStatus'],
						operation: ['get'],
					},
				},
				default: '',
				description: 'The process status ID to check',
			},
		],
	};

	async execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
		const items = this.getInputData();
		const returnData: INodeExecutionData[] = [];

		for (let itemIndex = 0; itemIndex < items.length; itemIndex++) {
			try {
				const resource = this.getNodeParameter('resource', itemIndex) as string;
				const operation = this.getNodeParameter('operation', itemIndex) as string;

				let operationItems: INodeExecutionData[] | undefined;

				if (resource === 'invoiceRequest') {
					if (operation === 'getOpen') {
						operationItems = await getOpenInvoiceRequests(this, itemIndex);
					} else if (operation === 'upload') {
						operationItems = await uploadInvoice(this, itemIndex);
					}
				} else if (resource === 'invoice') {
					if (operation === 'getMany') {
						operationItems = await getManyInvoices(this, itemIndex);
					} else if (operation === 'get') {
						operationItems = await getInvoice(this, itemIndex);
					} else if (operation === 'getSpecification') {
						operationItems = await getInvoiceSpecification(this, itemIndex);
					}
				} else if (resource === 'processStatus') {
					if (operation === 'get') {
						operationItems = await getProcessStatus(this, itemIndex);
					}
				}

				if (operationItems === undefined) {
					throw new NodeOperationError(
						this.getNode(),
						`Unsupported resource/operation combination: ${resource}/${operation}`,
						{ itemIndex },
					);
				}

				const executionData = this.helpers.constructExecutionMetaData(operationItems, {
					itemData: { item: itemIndex },
				});

				returnData.push(...executionData);
			} catch (error) {
				if (this.continueOnFail()) {
					returnData.push({
						json: { error: (error as Error).message },
						error: new NodeApiError(this.getNode(), error as JsonObject, { itemIndex }),
						pairedItem: { item: itemIndex },
					});
				} else {
					if ((error as NodeApiError).context) {
						(error as NodeApiError).context!.itemIndex = itemIndex;
						throw new NodeApiError(this.getNode(), error as JsonObject, { itemIndex });
					}
					throw new NodeOperationError(this.getNode(), error as Error, { itemIndex });
				}
			}
		}

		return [returnData];
	}
}