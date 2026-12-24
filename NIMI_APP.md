# Homebox

Homebox is a local-first home inventory, warranty, maintenance, and QR organization system adapted for Nimi Desktop. It pairs Homebox's Vue/Nuxt inventory workspace with an embedded single-binary Go and SQLite backend running privately inside your Nimi profile.

## What You Can Do

- **Organize household belongings locally**: Track items across nested rooms and containers, apply tags and custom fields, upload item photos and manuals, generate printable QR and barcode labels, and log maintenance history.
- **Catalog items in plain language**: Click the **AI Home Cataloger** button in the top toolbar to enter a note such as `Sony WH-1000XM5 headphones bought 2026-03-10 for $349 at Best Buy, 2-year warranty, stored in Study Desk Drawer`, review the structured draft, adjust location, tags, purchase price, or warranty expiration, and save directly into your SQLite inventory.
- **Run inventory and insurance summaries**: Switch the assistant to **Inventory Audit** to generate grounded summaries of insured value, upcoming warranty expirations, high-value items, and missing documentation across your real Homebox inventory.
- **Optional receipt and serial label OCR**: Upload a photo of a receipt, invoice, or serial number sticker inside the assistant to extract text with a configured OCR model before cataloging the item.
- **Export and back up anytime**: Export CSV inventories, Bills of Materials, and full collection backups directly from Homebox.

## First Steps

1. Launch **Homebox** from Nimi Home. Your local household SQLite inventory, starter rooms (`Living Room`, `Kitchen`, `Office`, `Garage`, and more), and default tags are provisioned automatically with no external server or login wall.
2. Browse your dashboard, add locations or items manually, or open the **AI Home Cataloger** from the top toolbar.
3. The first time you run an AI action, Nimi will prompt you on demand to connect or choose a model for the **AI Home Cataloger & Warranty Assistant** (`cataloger`) slot.

## AI Model Slots

- **`cataloger` (`text.generate`, required for AI features)**: Parses natural-language item and purchase notes into structured Homebox item drafts and produces grounded inventory audits and insurance summaries.
- **`ocr` (`document.ocr`, optional)**: Extracts text from local receipt or serial-label photos inside the AI assistant dialog. All core inventory and text cataloging features work without configuring an OCR model.

## Data Storage & Privacy

- All inventory databases, photos, receipts, and exports are stored locally inside your Nimi-managed Electron profile directory (`homebox-data/homebox.db` and `homebox-data/storage/`).
- The embedded Go backend binds exclusively to an ephemeral loopback port (`127.0.0.1`) authenticated by a per-launch host key between Electron and the local service.
- Upstream analytics, GitHub release checks, OpenTelemetry export, and external OIDC redirects are disabled in desktop mode. Only prompts, inventory summaries, or receipt images you explicitly submit to the assistant are sent to the model you configure in Nimi.

## Limitations

- Single-household local desktop profile mode is enabled by default; remote multi-user registration, SMTP password reset, and OIDC sign-in are disabled in the desktop package.
- AI-generated item fields, warranty dates, and insurance summaries are drafts for your review and do not constitute formal insurance appraisals.

## Help & Source

- Project repository: https://github.com/nimiplatform/homebox
- Issue tracker: [Nimi Issues](https://github.com/nimiplatform/nimi/issues)
- Upstream project: https://github.com/sysadminsmedia/homebox
