# n8n-nodes-bol-invoicing

This is an n8n community node for the [Bol.com Retailer API v10](https://api.bol.com/retailer/public/redoc/v10/retailer.html). It lets you work with Bol.com invoicing and asynchronous process status directly from your n8n workflows.

[n8n](https://n8n.io/) is a [fair-code licensed](https://docs.n8n.io/n8n-community-license/) workflow automation platform.

[Installation](#installation)
[Operations](#operations)
[Credentials](#credentials)
[Compatibility](#compatibility)
[Usage](#usage)
[Resources](#resources)
[Version history](#version-history)

## Installation

Follow the [installation guide](https://docs.n8n.io/integrations/community-nodes/installation/) in the n8n community nodes documentation.

## Operations

### Shipment Invoice Upload

- **Get Open** — `GET /retailer/shipments/invoices/requests`. Optionally filter by `state` (`OPEN`, `UPLOAD_ERROR`, `ALL`), `shipment-id`, and `page`.
- **Upload** — `POST /retailer/shipments/invoices/{shipmentId}`. Sends an invoice PDF (binary) as `multipart/form-data` under the `invoice` field. Optionally waits for and polls the returned process status until it is no longer `PENDING`.

### Bol.com Invoice

The invoice endpoints return raw files (`type: string, format: byte` in the OpenAPI spec), so results are returned as n8n **binary data**.

- **Get Many** — `GET /retailer/invoices`. Optional `period-start-date`/`period-end-date` range (`YYYY-MM-DD`); defaults to the past 4 weeks.
- **Get** — `GET /retailer/invoices/{invoiceId}`. Download as JSON or PDF.
- **Get Specification** — `GET /retailer/invoices/{invoiceId}/specification`. Download as JSON or Excel, with an optional `page`.

### Process Status

- **Get** — `GET /shared/process-status/{processStatusId}`.

## Credentials

Authentication uses OAuth2 Client Credentials. Create a Bol.com Retailer API client to obtain a Client ID and Client Secret, then add a **Bol.com Retailer OAuth2 API** credential and paste them in.

The credential performs a test request against `GET /retailer/shipments/invoices/requests?state=OPEN` to verify it can obtain an access token.

All requests send the header `Accept: application/vnd.retailer.v10+json`.

## Compatibility

Requires n8n with `n8n-workflow` that supports the modern `httpRequestWithAuthentication` helper and the `sleep` helper (n8n 1.x and later).

## Usage

A typical workflow:

1. **Shipment Invoice Upload → Get Open** to fetch shipments that require an invoice.
2. Build the PDF for each request (for example with an HTML-to-PDF service).
3. **Shipment Invoice Upload → Upload** with the shipment ID and the binary property holding the PDF.
4. Optionally enable **Wait For Processing** on the upload to poll the process status until completion.

## Resources

- [n8n community nodes documentation](https://docs.n8n.io/integrations/#community-nodes)
- [Bol.com Retailer API v10 documentation](https://api.bol.com/retailer/public/redoc/v10/retailer.html)

## Version history

- **0.1.0** — Initial release: Shipment Invoice Upload (get open, upload), Bol.com Invoices (get many, get, get specification), and Process Status (get) operations.
