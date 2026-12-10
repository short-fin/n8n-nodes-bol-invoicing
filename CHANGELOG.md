# Changelog

## 0.1.0

Initial release.

- Added **Bol.com Retailer OAuth2 API** credential (OAuth2 Client Credentials).
- Added **Bol.com Retailer Invoices** node with:
  - Shipment Invoice Upload: Get Open (state, shipment ID, page), Upload (multipart PDF, optional process status polling).
  - Bol.com Invoices: Get Many, Get (JSON/PDF), Get Specification (JSON/Excel) — returned as binary downloads.
  - Process Status: Get.
