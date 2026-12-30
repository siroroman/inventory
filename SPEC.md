# Správa majetku (Asset Inventory) — Specification

Version 0.4: React SPA + Node API, aligned with the UI design; adds inventory runs and labels (§9).

Source documents (Slovak, kept as the record of decisions):
- Full spec, architecture, data model, API: https://claude.ai/code/artifact/b68ed72e-4c8a-4409-8e2a-c6b1408414aa
- UI design (mobile 390 px + desktop 1280 px, components and tokens): https://claude.ai/artifact/348Z5z5RWitYajoUzqSoDP

This file is the English working spec for implementation with Claude Code. If it and the Slovak source ever disagree, the Slovak source is authoritative — flag the conflict instead of guessing.

## 1. Overview and goals

A simple installable web app (PWA) for company asset inventory: locations with sub-locations, items with photos and service data, manufacturers, and service providers ranked in the order they should be contacted. UI is Czech only. Up to about 10 users.

Priorities, in order: **simplicity, reliability, security, user friendliness**.

### Scope for v1

- Login by email + password or Google account; roles Admin, Write, Read
- Locations in a hierarchy with an unlimited number of sub-location levels, e.g. *Centrála Praha › Přízemí výroba › 0.19 – Teplá kuchyňa*
- Items: list, diacritics-insensitive search, detail, create, edit, archive
- External IDs on items assigned by suppliers (e.g. a number an electrician assigned to an item); searchable
- Item photos and a link to a documents folder in Google Drive
- Manufacturers and service providers with the order in which to contact them
- Inventory runs (Inventura) with scanning on phones, the Nezvěstná status, a printable protocol and a CSV export, and QR labels for items made in a wizard and downloaded as an A4 PDF (§9)
- Installable PWA, mobile and desktop

### Out of scope for v1, but the architecture accounts for it

Service/warranty reminders, offline mode (inventory scanning is online only), general data import/export (the real inventory was imported once; a finished inventory has its own CSV). Service history is in: see §3.4 and `service_records`.

### Working assumptions (confirm in Open Questions)

- Tens of top-level locations, hundreds including sub-locations; hundreds to low thousands of items
- Accounts are created by an admin; no self-registration
- Records are never hard-deleted, only archived
- Item documents stay in Google Drive; the app only links to them. Files that belong to one maintenance event (a report, an invoice, a photo of a protocol) are uploaded to the service record itself (§3.4)

## 2. Users, roles and login

Only invited users get access, and each has exactly one role. **Permissions are enforced exclusively by the backend** — the frontend only hides actions it shouldn't show.

| Action | Read | Write | Admin |
| --- | --- | --- | --- |
| View locations, items, manufacturers, providers | yes | yes | yes |
| Create/edit locations and items, incl. photos | no | yes | yes |
| Manage manufacturers, providers, and service order | no | yes (assumed) | yes |
| Archive and restore records | no | yes (assumed) | yes |
| Take inventory: start, check, move items, finish, cancel; mark a missing item found (§9) | no | yes | yes |
| View inventory runs and results, print protocols and labels, export CSV, quick scan (§9) | yes | yes | yes |
| Manage location types | no | no | yes |
| Add users, change roles, deactivate accounts, remove an account that never signed in | no | no | yes |

**Accounts** (*Decided* 2026-12-30):
- One admin level. Admins see every account, add, change the role of, deactivate and reactivate them; nobody changes their own account, and the last active admin cannot be demoted or deactivated.
- Accounts are never deleted once used: every record, inventory check and audit entry names its author. An account is deactivated instead. Only an account that never signed in (added by mistake) can be removed for good.
- Per-module permissions (e.g. a user who sees only suppliers and locations, or who is given inventory for a while) are a later step. They only shape what the screens show; protection against the company's own people is not the goal (*Decided* 2026-12-30). Restricting users to some locations is not wanted for now.

### Login

- Login is handled by **Better Auth** in the Node API. **Everyone has a company Google account** (*Decided* 2026-12-30), so "Přihlásit se přes Google" is the way in for people; passwords, password-reset emails and an email provider are not needed. Email + password stays for the seeded test accounts and local development. Accounts and sessions live in the same PostgreSQL database; passwords are stored only as hashes.
- Username = email.
- Adding a user: an admin enters email, name and role in an "Přidat uživatele" dialog. No email is sent: the admin tells the person to sign in with their Google account of that address. Until then the status is "Čeká na první přihlášení". The first Google sign-in with that (Google-verified) address links the Google account to the user.
- Self-registration is disabled. A Google account with no user is rejected with "Tento účet nemá do aplikace přístup. Obraťte se na správce." This already limits sign-in to the people an admin added, so no domain restriction is required.
- The session lives in an HTTP-only cookie and is stored in the DB. Deactivating an account deletes its sessions, so deactivation is effective immediately.
- Two-factor authentication is Google's (the company account), not the app's.

## 3. Screens and behavior

The UI design (link above) has screens 1–11 for both mobile (390 px) and desktop (1280 px), and frames 17–27 for inventory and labels (§9). This section describes intended behavior; the design is the visual source of truth.

From the user menu (avatar with initials, top right) you can also reach: Users (admin only) and Sign out. Every screen has its own URL, so browser back, bookmarks, and future QR links all work.

**Navigation map:** Login → Home (6 tabs: Locations, Items, Maintenance, Suppliers, Inventory, Labels) → Location detail (has sub-locations, loops back to itself for nested levels) → Item detail (links to Manufacturer detail and lists its service providers) → Manufacturer detail (lists Service providers with priority order) → Service provider detail (links to the Manufacturers it services) → Service provider form. Inventory: Inventory tab → Start / Run overview → Location checklist → Scanner; Finish → Result → Protocol (§9.4). Labels: Labels tab → 4-step wizard → PDF (§9.4.12). On touch devices, Home also offers a quick scan that opens an item (§9.4.11).

### 3.1 Login

- app icon (clipboard with a check mark) and the name "Správa majetku"; on desktop also a short tagline: "Přehled o lokalitách, vybavení a servisních dodavatelích na jednom místě."
- With Google sign-in configured (*Decided* 2026-12-30): "Použijte svůj firemní účet Google.", the "Přihlásit se přes Google" button first, an "nebo" divider, and a "Přihlásit se e-mailem a heslem" link that opens the Email / Password form (kept for the test accounts). Without Google, the form alone. No "Zapomenuté heslo?": there are no password emails.
- Errors: "Nesprávný e-mail nebo heslo.", "Tento účet nemá do aplikace přístup. Obraťte se na správce." and, when Google sign-in comes back with an error, "Tento účet Google nemá do aplikace přístup. Obraťte se na správce." (no user for that address, or a deactivated one) or "Přihlášení přes Google se nepovedlo. Zkuste to znovu."; cancelling at Google shows nothing.
- After login, return to the originally requested URL.

### 3.2 Home — Locations, Items, Maintenance, Suppliers, Inventory and Labels tabs

- Below 1024 px the top bar has a hamburger button ("Menu"), the app name and the avatar; the hamburger opens a menu with the six sections Locations / Items / Maintenance / Suppliers / Inventory / Labels and marks the active one (§9.4.12), so there is no tab bar. Active tab and search text live in the URL. On touch devices the top bar also has a scan icon for the quick scan (§9.4.11).
- On desktop (from 1024 px) Home has a side menu instead of the top bar and the tabs: logo and name, links Locations / Items / Maintenance / Suppliers / Inventory / Labels, and the signed-in user (name, role, sign-out menu) at the bottom. The heading, search and "Add" button share one row above the list. Other screens keep the top bar.
- **Inventory** lists the runs in progress, then the finished and cancelled ones (§9.4.1).
- **Labels** is the 4-step wizard that makes a PDF of QR labels (§9.4.12). It has no list, search or "Add" button of its own.
- Heading with a record count, a search field, and an "Add location" / "Add item" button (Write and Admin only).
- **Locations** shows only top-level locations. Mobile: name, type badge, a line like "Praha · 38 items · 4 sub-locations". Desktop: table with Name, Type, City, Item count, Sub-locations.
- A location's item count includes items in all of its sub-locations.
- **Items** search placeholder: "Search by name, ID, serial number, external ID, invoice…". Mobile: thumbnail, name, ID with the full location path, manufacturer and model. Desktop: table with Name, ID, Location, Manufacturer & model, Service.
- Status badges: "Service overdue" and "Service due within 30 days".
- Missing items carry a "Nezvěstná" badge; the Items tab has a "Jen nezvěstné" filter (§9.4.10).
- Search runs live (300 ms debounce after the last keystroke) and is diacritics- and case-insensitive. Item search covers name, ID, serial number, model, the invoice supplier and number, external IDs, manufacturer, and the location names along the full path. Location search (the Locations tab and the location pickers) covers name and ID; several words may be spread over the path, each word in the location or one above it and at least one in the location itself ("zasedačka hradec" finds Zasedačka in Centrála Hradec Králové).
- **Maintenance** lists the service records of all items, newest first. Search placeholder: "Hledat podle názvu, položky, lokality…"; it covers the record title, the item's name and ID, and the location names along the path (words are not split across fields). Mobile: title, "date · item", then the location path. Desktop: table with Title, Date, Item (a link to the item), Location. The "Add record" button (Write and Admin) opens the service record form with a required item search field; an item's own "Add record" keeps the item fixed.
- **Suppliers** (the service providers) lists them by name. Search placeholder: "Hledat podle názvu, ID, telefonu, kontaktu, výrobce…"; it covers the name, the SUP code, the phone number of any contact (with or without the spaces it is written with), the names of the contacts and the names of the brands the supplier services (so a brand finds the suppliers to call for it). Mobile: name, then "SUP-001 · phone". Desktop: table with Name, ID, Phone, Brands. A supplier has several contacts (§3.6); the list shows the phone of the first one only, the others are on the detail. The "Add supplier" button (Write and Admin) opens the supplier form.
- Lists load in pages of 20 (the API's default page is 50; the SPA asks for 20).
- A "Show archived" checkbox under the search swaps the list for the archived records (`?archived=true` in the URL; archived locations at every level, marked "Archived"). A row opens the detail, where Write and Admin restore it. On the Maintenance tab it lists the archived records and on the Suppliers tab the archived suppliers (marked "Archived").

### 3.3 Location / sub-location detail

- Breadcrumb at the top with the full path up, e.g. *Centrála Praha › Přízemí výroba*.
- Fields: ID (e.g. LOC-004), Parent location (as a link), Location type (top-level locations only), Address, Note. An empty field shows as "—".
- **Contacts** (*Decided* 2026-11): people and numbers to reach for this location, e.g. *Majitel budovy*, *Správce*, *Prodejna*. Each contact shows its role, name, phone and email; the phone is a call link (`tel:`) with a 44 px call button, so a tap on a phone opens the dialer, and the email a `mailto:` link. A sub-location also lists the contacts of the locations above it, read-only, grouped under "Kontakty z: <location>" (the nearest one first), so the building's manager is one tap away from any room. Without contacts of its own the field shows "—" like the others; the groups from above appear only when those locations have some.
- **Sub-locations (N):** direct children with their item counts, linking to their detail; an "Add sub-location" button. (*Decided* 2026-11-14) Only where the type of the top-level location allows them (`allows_sub_locations`, §4: Centrála and Provozovna, not Prodejna or Sklad), or where some exist anyway. For any other location the section, the add button, the "Parent location" field, the sub-location count in the lists and the words "včetně podlokalit" (item counts in the label wizard) are left out, and the form offers no parent to choose. Nothing is enforced on the server: the API still accepts a sub-location anywhere.
- **Items in this location (N):** items in this location and all its sub-locations. Each row shows which sub-location it's actually in (desktop: a "Location" column). Show the first few plus a "Show all N items" link (suggested: opens the Items tab pre-filtered to this location).
- **Inventory:** a "Historie inventur" row (a run in progress, the last finished one) that opens the location's inventory history (§9.4.10). An inventory is started only from the Inventory tab.
- Actions for Write and Admin: Edit, Archive.

### 3.4 Item detail

| Group | Field | Behavior |
| --- | --- | --- |
| Basic info | ID | e.g. INV-0042; later the content of the QR label |
| Basic info | External IDs | 0..N entries shaped "Supplier: ID", e.g. "Electrician: EL-4821" |
| Basic info | Name | required |
| Basic info | Location | full path, every level is a link |
| Basic info | Manufacturer | links to the manufacturer detail |
| Basic info | Model, Serial number, Manufacture year | text; year 1950 to current |
| Registration & warranty | Invoice: Supplier, Invoice number | the first block of the section, headed "Faktura" (*Decided* 2026-12-13); free text, both optional, to find an item for a warranty claim; searched like the other item fields |
| Registration & warranty | Registered on, Purchase price, Warranty until | price in CZK with at most two decimals (`144 902 Kč`), visible to every role; "Expired" badge after the warranty date |
| Documents | "Open folder in Google Drive" | opens in a new tab |
| Note | free text | |
| Inventory | "Historie inventur" row with the last check; when missing, a "Nezvěstná" badge under the title and "Označit jako nalezenou" for Write and Admin | see §9.4.10 |
| Service (last section) | Last service, Next service due, then **Service providers**, then **Service history (N)** | the two dates stay manual fields of the item; the providers are the manufacturer's service providers in contact order (numbered cards with the first contact of the supplier (role, name, phone), "+N další kontakty" when there are more, and Call / Email / Web buttons for that first contact and the web address, read only; shown when the item has a manufacturer); the history lists its service records newest first (title + date, each opens the record), "Add record" for Write and Admin on an active item |

- Photo gallery: horizontally scrollable strip on mobile; main photo + thumbnails side by side on desktop.
- Actions for Write and Admin: Edit, Archive. Photos are added in the edit form, not on the detail screen.

#### Service record detail

Item (link), Date, Title, Service performed by, Responsible person, Description (empty fields show "—"). A text button above the title, labelled with the item's name (long names are cut with an ellipsis), for every role and state, returns to the item. Actions for Write and Admin on an active record of an active item: Edit, Archive (asks first, then returns to the item). An archived record of an active item offers Write and Admin Restore (no Edit until it is restored); a record of an archived item is shown without actions. Archived records are found with "Show archived" on the Maintenance tab.

**Documents** (last section, "Documents (N)"): the files attached to the record, newest first, each with its name (a link that opens the file), the date it was added and who added it. Allowed: PDF, JPEG/PNG/WebP, Word (.doc, .docx) and Excel (.xls, .xlsx), up to 20 MB each. Write and Admin, on an active record of an active item, can "Upload file" (several at once; on a computer the file dialog, on a phone the system sheet with the gallery, the files app and the camera) and, on a touch screen, "Take photo" (straight to the camera). After picking, a dialog lists the files with an editable name each (the file name without its extension, "Foto 2. 10. 2026" for a camera shot); a file that fails stays in the dialog with the reason. Pictures of any format are shrunk in the browser to a JPEG of at most 2048 px, which also removes the GPS position. Every document has a download button (the file is saved under the document's name); PDFs and pictures also have a view button that opens them in a dialog with the browser's own PDF viewer (clicking the name does the same; on a touch screen a PDF opens in the browser's own viewer in a new tab instead, while a picture still opens in the dialog; Word and Excel files are only downloaded). A document can be renamed and deleted (asks first); archived records and records of archived items still list their documents but cannot change them.

### 3.5 Manufacturer detail

- A back button (to where the user came from; to the Suppliers tab on a deep link), the name, Note, and a "Service providers" section with the text: "Contact suppliers in this order. If one can't help, move to the next."
- Provider cards ranked 1, 2, 3…: name (a link to the supplier), its first contact (role, name, phone, or the email when it has no phone) with "+N další kontakty" when there are more, and Call / Email / Web icon actions for what is known (the call and email buttons reach the first contact; the other contacts are on the supplier's detail); an archived supplier that is still ranked is marked "Archived". One card under another at every width.
- Write and Admin reorder by dragging a card by its handle (mouse or finger; on the keyboard Space picks the card up, the arrow keys move it, Space drops it and Escape cancels), on an active manufacturer with two or more providers: the new order shows at once and is saved as a whole; a failure puts the old order back and shows the error. A card dropped where it was, or a cancelled drag, saves nothing.
- A manufacturer without providers says so; Write and Admin are told the providers are added in the supplier form. Creating and editing a manufacturer has no screen of its own yet (see 3.7).

### 3.6 Service provider detail

- A back link to the Suppliers tab, the name, and the fields ID (e.g. SUP-001) and Web (opens in a new tab), then **Contacts** (*Decided* 2026-12-14, the same as a location's: every contact shows its role, name, phone and email with a 44 px call button and an email button; "—" without any) and the Note (empty fields show "—").
- **Brands serviced:** each brand (a link to its detail) with this provider's priority for it; an archived brand is marked.
- Actions for Write and Admin: Edit, Archive (asks first; the supplier stays ranked, marked "Archived", in the contact orders it was in). An archived supplier offers Restore instead of Edit and Archive.

### 3.7 Forms

- **Location:** Parent location (optional; empty = top level), Name, Location type (top level only: Centrála/HQ, Prodejna/Store, Provozovna/Site, Sklad/Warehouse; extensible list), Address (single line), Note, Contacts. Contacts are repeatable rows (like external IDs) with an "Add contact" button and a remove button per row: Role (required, free text with suggestions: Majitel budovy, Správce budovy, Prodejna, Vedoucí, Údržba), Name, Phone, Email; each contact needs a phone or an email. A phone takes digits, spaces, `-`, `(`, `)` and a leading `+` (at least 3 digits), so the call link always works. At most 20 contacts, kept in the order entered; an empty row is not sent. They are saved with the location in one request.
- **Item:** sections Basic info, Registration/warranty/service (starting with the Faktura block: Dodavatel and Číslo faktury, then the dates and the price), Photos, Note. Location is optional (an item can be added before anyone knows where it is) and is chosen via search, including sub-locations shown with their full path; each match is followed by the sub-locations below it; tapping the chosen location searches again. External IDs are a repeatable Supplier + Their ID pair with an "Add external ID" button. Photos: "Take photo" on mobile, "Upload" or drag-and-drop on desktop.
- **To add beyond the current design:** a Documents field (Google Drive folder link) in the item form's Basic info section.
- **Service record:** the item (read-only), Date (default today), Title (required), Service performed by and Responsible person (both free text, not links to registered providers or users), Description. Opened from the item's "Add record" button and from the record's Edit.
- **Service provider:** Name, Web, Contacts, Brands serviced (addable tags), Note. Contacts are the same repeatable rows as a location's (role required with suggestions Dispečink, Technik, Obchod, Fakturace, name, phone, email; a phone or an email each; at most 20, in the order entered; the first is the main one the lists show; an empty row is not sent). An edit sends the list only when it differs from the stored one. Brands are added with a search that can also create a new brand from the typed name; a new supplier is added last in that brand's contact order. The contacts and the brands are saved in one request. The email of a contact must have a dot after the @ (stricter than the API); a web address without a scheme gets https. Per-brand priority is set from the manufacturer detail screen.
- **Manufacturer:** no standalone form in the current design. Proposal: a new manufacturer is created by typing a new name in the Manufacturer or Brands field; its note is edited from its detail page.
- Field-level errors (e.g. "Enter a valid email."), Cancel and Save buttons. Warn on leaving an unsaved form; on a concurrent edit, show a conflict message instead of silently overwriting.

### 3.8 Users (Admin)

Route `/users`, reached from the user menu ("Uživatelé", admins only; anyone else who opens the URL sees a "no access" state).

- A list (one row per user; on a phone the role and status wrap under the name) with initials, name, email, role and status: "Aktivní", "Čeká na první přihlášení" (never signed in) or "Deaktivován". Your own row is marked "Vy" and has no actions.
- "Přidat uživatele" dialog: E-mail, Jméno, Role (Čtenář, Editor, Správce, each with a one-line hint), Zrušit / Přidat. After saving, a note says to tell the person to sign in with the Google account of that address.
- A menu on each other row: change the role (Čtenář / Editor / Správce), "Deaktivovat" (confirmation: the person is signed out everywhere at once) or "Aktivovat", and, for an account that never signed in, "Odebrat" (confirmation, for good). The last active admin cannot lose the role or be deactivated; the API refuses and the screen shows the message.

### 3.9 States and shared rules

- Loading (skeleton); empty list "Nothing here yet" with an add button; "No results" with a tip to adjust the search; error "Something went wrong" with a "Try again" button; a "Saved" toast.
- Locale cs-CZ: date format "27. 9. 2026", Czech plural forms ("1 položka, 3 položky, 5 položek"), Czech alphabetical sort order.
- Touch targets at least 44×44 px, WCAG 2.2 AA contrast, full keyboard support.

## 4. Data model

Data is relational, hence PostgreSQL. Every entity has an internal `id` (UUID, never changes), and locations, items and providers also have a human `code` per the UI design: LOC-004, INV-0042, SUP-001. The code is unique and will later be the content of a QR label.

| Table | Key columns | Relationships & rules |
| --- | --- | --- |
| `location_types` | code, name, sort_order, allows_sub_locations | HQ, Store, Site, Warehouse; a new type is a new row. `allows_sub_locations` (default false; true for HQ and Site) decides whether the SPA shows sub-locations for locations of that type |
| `locations` | code, name, parent_id, location_type_id, address, note | tree via `parent_id`, unlimited depth; type required only for a location with no parent; address is a single text line |
| `location_contacts` | location_id, sort_order, role, name, phone, email | N:1 location; `role` is free text (e.g. "Správce"); a phone or an email is required; the whole list is replaced on save (like external IDs), so rows are deleted for real and the audit log keeps the trace; not searched |
| `items` | code, name, location_id, manufacturer_id, model, serial_number, manufacture_year, invoice_supplier, invoice_number, registered_on, purchase_price, warranty_until, last_service_on, next_service_on, documents_url, note, missing_since | N:1 location at any level (optional), N:1 manufacturer (optional); `missing_since` null = not missing (§9.5) |
| `item_external_ids` | item_id, source, value | N:1 item; `source` is free text (e.g. "Electrician"), `value` is searchable the same way as the internal ID; (source, value) is unique across all items, archived ones included, ignoring case, except for the source `Účetnictví`, whose number the pieces of one asset share (Q7); no item has the same pair twice |
| `item_photos` | item_id, storage_key, content_type, width, height, sort_order | N:1 item; the file lives in Cloud Storage |
| `service_records` | item_id, performed_on, title, performed_by, responsible_person, description | N:1 item; free text for who did it (no link to providers or users); archivable and versioned like the other records, never deleted |
| `service_record_documents` | service_record_id, name, storage_key, content_type, size_bytes | N:1 service record; the file lives in Cloud Storage; `created_by` is the uploader; versioned (rename); deleted for real, with the file, and the audit log keeps the trace |
| `manufacturers` | name (unique), note | M:N service providers |
| `service_provider_contacts` | service_provider_id, sort_order, role, name, phone, email | the same as `location_contacts`, for a service provider (*Decided* 2026-12-14, migrations 0038–0041, which replaced the provider's own `contact_person`, `phone` and `email` columns); N:1 service provider; the whole list is replaced on save, rows deleted for real, the audit log keeps the trace; the phones and the names are searched by the supplier search. The migration moved each old contact into the first row (role "Kontaktní osoba", or "Kontakt" without a name); a provider that had only a contact person (no phone, no email) got the name appended to its note as "Kontaktní osoba: <name>" |
| `service_providers` | code, name, web, note | M:N manufacturers; the contacts are in `service_provider_contacts` |
| `manufacturer_service_providers` | manufacturer_id, service_provider_id, priority | unique pairs (manufacturer, provider) and (manufacturer, priority); the whole order is saved in one transaction |
| `inventories` | location_id, status, ended_at, ended_by, note, committee | one inventory run of a location and its subtree; never archived or deleted (§9.5) |
| `inventory_items` | inventory_id, item_id, kind, location_id, registered_location_id, checked_at, checked_by, method, was_missing, moved_at, moved_by, outcome | N:1 run, N:1 item, unique per run; the snapshot taken at the start plus the items found or added during the run (§9.5) |
| `user`, `session`, `account`, `verification` | Better Auth tables; `user` extended with role and is_active | author of changes in every table |
| `audit_log` | occurred_at, user_id, entity_type, entity_id, action, changes (jsonb) | written by the service layer in the same transaction as every change |

**Common columns:** created_at, created_by, updated_at, updated_by, archived_at, version. Archiving sets `archived_at`; a record can be restored. `version` guards against overwriting a concurrent edit.

**Location hierarchy**

- Both the path up (breadcrumb) and item counts across a whole subtree are computed with a recursive query (`WITH RECURSIVE`). At hundreds of locations there's no need to store the path separately.
- A location must never become its own ancestor; the server checks this on every parent change.
- Decided: a location with active sub-locations or items can be archived. They drop out of lists and counts with it (an archived sub-location hides everything below it) and come back when the location is restored; the confirm dialog says how many are affected.

**Other rules**

- Search uses the `unaccent` and `pg_trgm` extensions with a GIN index over normalized item text, including external IDs; sorting uses ICU Czech collation.
- Dates are the `date` type (no time); manufacture year is `smallint` with a range check.
- `documents_url` only accepts an https link to drive.google.com or docs.google.com.
- Schema changes only go through versioned migrations, never manual production edits.

## 5. Architecture

The browser loads a React SPA and calls a REST API on the same domain. **One Docker container running Node serves both `/api/*` and the SPA's static files**, so there's no CORS to configure and the session cookie works with no extra setup. Photos go directly between the browser and Cloud Storage via short-lived signed URLs.

```
┌──────────────┐        ┌───────────────────────────┐        ┌─────────────┐
│ Browser (PWA)│──HTTPS→│ One Docker container       │──SQL──→│ PostgreSQL  │
│ React SPA    │←───────│  /api/*  → Node API (Hono) │        │ (Cloud SQL) │
└──────────────┘        │  /*      → static SPA files│        └─────────────┘
       │                └───────────────────────────┘
       └─────────signed URL─────────→ Cloud Storage (photos, private bucket)
```

### 5.1 API: modular monolith

- One module per domain: `locations`, `items`, `photos`, `service-records`, `manufacturers`, `service-providers`, `users`, `audit`, `inventory` (§9).
- Each module has three layers, with dependencies pointing down only:
  - **routes** — Hono + `@hono/zod-openapi`: input validation, OpenAPI description, error mapping
  - **service** — business rules, role checks, audit, transactions; knows nothing about HTTP
  - **repository** — SQL via Drizzle, including recursive queries over the location tree
- Dependencies are passed through factory functions, e.g. `createItemService({ itemRepo, audit, clock })` — no global state.
- Middleware loads the Better Auth session and puts the user + role into the request context. A route calls `requireRole('write')`, and the service checks the role again independently.

### 5.2 Frontend: React SPA

- Vite + React + TypeScript, folders by feature (`features/locations`, `features/items`), not by file type.
- TanStack Router handles routing and URL params; TanStack Query handles server data and caching. No global store needed.
- The API client is Hono RPC (`hc`) with types coming straight from the API — no code generation step.
- A screen = a data hook + a presentational component built from shadcn/ui, following the UI design.

### 5.3 Shared package

`packages/shared` holds Zod schemas, roles and types. The same schema validates a form in the browser and a request in the API, and also generates the OpenAPI spec for a future native app.

### 5.4 Repository layout

```
apps/api/          Hono API, Better Auth, Drizzle schema, migrations, seed
apps/web/          React SPA (PWA)
packages/shared/   Zod schemas, roles, types
Dockerfile         multi-stage build: web + api into one image
```

pnpm workspaces monorepo. API and SPA are developed and tested independently, deployed together. If needed later, the SPA can move to a CDN without code changes.

## 6. Tech stack

One TypeScript monorepo, deployed as a single Docker container on Cloud Run (region: europe-west3 / Frankfurt), with Cloud SQL and Cloud Storage. The same image runs on any cloud with Docker and PostgreSQL.

| Layer | Choice | Why |
| --- | --- | --- |
| FE framework | React + TypeScript + Vite | most widely used FE stack, fast builds |
| FE routing & data | TanStack Router + TanStack Query | typed URLs, caching and loading states with no custom code |
| UI | Tailwind CSS + shadcn/ui (Radix), Lucide icons | matches the UI design, accessible components |
| Forms | React Hook Form + Zod | same schemas as the API |
| Text | i18next, locale `cs` | all strings in `cs.json` |
| PWA | vite-plugin-pwa (Workbox) | installable, caching, foundation for an offline scanner later |
| API runtime | Node.js 24 LTS + TypeScript | one language with the FE, fast container start |
| API framework | Hono + `@hono/zod-openapi` | small and simple; validation, OpenAPI and FE types from one schema |
| Database | Cloud SQL for PostgreSQL 17+ | relational data, recursive queries over the location tree, backups + PITR |
| DB access | Drizzle ORM + drizzle-kit | typed SQL, versioned migrations |
| Login | Better Auth in the API (email+password, Google) | accounts and sessions in the same DB. Auth.js is now maintenance-only and its team recommends Better Auth ([source](https://better-auth.com/blog/authjs-joins-better-auth)) |
| Files | Cloud Storage, private bucket | photos and service record documents via short-lived signed URLs |
| Email | a transactional service (e.g. Resend, Postmark) or the company's Google Workspace SMTP | invitations and password resets |
| Runtime | Docker image on Cloud Run | one container for API and SPA, scales to zero |
| CI/CD | GitHub Actions + Workload Identity Federation | keyless deploys, tests before every deploy |
| Monitoring | Cloud Logging, Error Reporting, Uptime check | failures and outages reported by email |

### Why React SPA + Node API (not a fullstack framework)

The API is standalone from day one, so a future scanner or native app can use it unchanged. The SPA naturally supports an offline mode if the client wants one later. React without server components has a simpler mental model than a metaframework. The cost is a bit more code: separate API routes and a client.

### Estimated monthly cost

At single-digit users, the database is almost the entire cost. Figures are approximate, based on `us-central1` pricing; EU is somewhat higher.

| Item | Estimated / month | Note |
| --- | --- | --- |
| Cloud SQL, shared-core `db-f1-micro` | ~$7–10 | no SLA, fine to start |
| Cloud SQL, 1 dedicated vCPU + 3.75 GB RAM | ~$50 | computed from per-vCPU/GB rates; SLA-covered |
| SSD 10 GB + backups | ~$2–4 | SSD ~$0.22/GB, backups ~$0.11/GB |
| Cloud Run, Cloud Storage, email | $0 to a few dollars | mostly within free tiers at this load |

Recommendation: start on `db-f1-micro` with daily backups and PITR, and decide before go-live whether an SLA is needed.

Sources: [Cloud SQL pricing breakdown, May 2026](https://securityboulevard.com/2026/05/google-cloud-sql-pricing-2026-instance-costs-storage-and-what-the-calculator-hides/); verify against the [official Cloud SQL pricing page](https://cloud.google.com/sql/pricing) for the chosen region before deciding.

## 7. API design

REST API under the `/api/v1` prefix, JSON, with an OpenAPI description at `/api/v1/openapi.json` (for signed-in users only). Rules that apply to every endpoint:

- Dates in ISO 8601 (`2026-09-27`). Errors in RFC 9457 (`problem+json`) with a machine-readable `code`; the FE picks the Czech text based on the code.
- Lists: `?q=` for search, `?limit=50&cursor=` for pagination, filters as query parameters.
- Updates via `PATCH` with a `version` field. If the record changed in the meantime, the API returns 409.
- Archiving via `POST /…/{id}/archive` and `/restore`, never `DELETE`.
- Photos in a detail response and documents in a document list carry a read-signed URL valid for 15 minutes.

| Method & path | Purpose | Minimum role |
| --- | --- | --- |
| `GET /me` | current user and role | Read |
| `GET /locations?parentId=` | direct sub-locations; no param = top-level locations; search via `q` (every level; `withSubLocations=true` adds everything below each match, ordered by path); `archived=true` = the archived ones at every level | Read |
| `GET /locations/{id}` | detail with path up, sub-locations, item count across the whole subtree, its contacts and the contacts of the locations above it | Read |
| `GET /locations/{id}/items` | items in this location, including all sub-locations | Read |
| `POST /locations`, `PATCH /locations/{id}` | create, edit incl. changing the parent and the contacts (`contacts` replaces the whole list) | Write |
| `POST /locations/{id}/archive`, `/restore` | archive, restore | Write |
| `GET /location-types` | location types | Read |
| `POST /location-types`, `PATCH /location-types/{id}` | manage types | Admin |
| `GET /items` | list, search incl. external IDs, filter by location/manufacturer; `archived=true` = the archived items | Read |
| `GET /items/{id}` | detail with location path, external IDs, photos, manufacturer | Read |
| `POST /items`, `PATCH /items/{id}` | create, edit incl. external IDs | Write |
| `POST /items/{id}/archive`, `/restore` | archive, restore | Write |
| `POST /items/{id}/photos/upload-url`, `POST /items/{id}/photos` | signed upload URL, confirm uploaded photo | Write |
| `PATCH /items/{id}/photos/order`, `DELETE /items/{id}/photos/{photoId}` | reorder / remove a photo | Write |
| `GET /service-records/{id}/documents` | the record's documents, newest first, with the uploader's name, a read URL (opens in the browser) and a download URL (saves the file); archived records too | Read |
| `POST /service-records/{id}/documents/upload-url`, `POST /service-records/{id}/documents` | signed upload URL for one file of the declared type and size (PDF, image, Word, Excel; up to 20 MB), confirm the uploaded file under a name | Write |
| `PATCH /service-records/{id}/documents/{documentId}`, `DELETE …` | rename (with `version`), delete a document and its file; only under an active record of an active item | Write |
| `GET /service-records` | service records of all items, newest first, with the item and its location path; `?q=` (title, item name and ID, location names), `?archived=true` for the archived records | Read |
| `GET /items/{id}/service-records` | the item's active service records, newest first (`performed_on` desc, paged by date + id); an archived item lists its records too | Read |
| `POST /items/{id}/service-records` | add a record to an active item | Write |
| `GET /service-records/{id}` | a record with its item (archived ones too) | Read |
| `PATCH /service-records/{id}` | edit a record of an active item | Write |
| `POST /service-records/{id}/archive`, `/restore` | archive, restore | Write |
| `GET /manufacturers`, `GET /manufacturers/{id}` | list, detail with ranked providers | Read |
| `POST /manufacturers`, `PATCH /manufacturers/{id}` | create, edit | Write |
| `PUT /manufacturers/{id}/service-providers` | send the whole new order at once, after every drop | Write |
| `GET /service-providers`, `GET /service-providers/{id}` | list (search covers name, code, the phones and names of the contacts and the brands serviced; `archived=true` = the archived providers), detail with contacts and brands; list rows carry their contacts and brands too | Read |
| `POST /service-providers`, `PATCH /service-providers/{id}` | create, edit; an optional `contacts` replaces the whole list of contacts and an optional `manufacturerIds` sets the brands, both in the same transaction as the fields (a new brand ranks the provider last, a dropped one closes the gap); the answer is the provider with its contacts and brands | Write |
| `POST /service-providers/{id}/archive`, `/restore` | archive, restore | Write |
| `PUT /service-providers/{id}/manufacturers` | send the whole set of brands the provider services with the provider's `version`; a new brand ranks it last, a change bumps the version | Write |
| `GET /items?missing=true` | only the items marked Nezvěstná; combinable with `q` and `archived`; item responses carry `missingSince` | Read |
| `GET /items/labels?locationId=&q=&limit=` | `{items: [{id, code, name, path, accountingId}], total}` of the active items of a location's subtree and/or matching the search, at most `limit` (default and maximum 1 000), by ID (the numbers in it compared by value: INV-9 before INV-10); for the label wizard (§9.4.12) | Read |
| `GET /items/by-code/{code}` | the item with this ID (case ignored, archived too) or 404; for the quick scan | Read |
| `POST /items/{id}/mark-found` | clear Nezvěstná, with `version` | Write |
| `POST /items` with `inventoryId` | also adds the new item to that run as Nové (§9.3 rule 9) | Write |
| `GET /items/{id}/inventories` | the runs the item was in, newest first, with its result in each | Read |
| `GET /locations/{id}/inventories` | the runs of this location and of the locations above it that included it, newest first | Read |
| `GET /inventories?state=open\|closed&q=` | runs in progress / finished and cancelled (newest end first), with counts and participants; `q` over the root location | Read |
| `GET /inventories/preview?locationId=` | item and location counts for the start screen, and the run in progress it would overlap, if any | Write |
| `POST /inventories` | start a run for `locationId`; takes the snapshot; `inventory_overlap` 409 | Write |
| `GET /inventories/{id}` | a run: root and path, state, times, people, counts, every location of the subtree with its counts, `history` (finish, cancel and reopen with who and when), note, committee, organization header | Read |
| `GET /inventories/{id}/items?locationId=` | the run's rows (all, not paged), optionally of one location, by item name; only the rows a person sees (items archived since the start, and found or added items that are not checked, are left out) | Read |
| `POST /inventories/{id}/scans` | check by code (`{code, locationId?, method?}`); answers an `outcome` (§9.6) | Write |
| `POST /inventories/{id}/items/{itemId}/check`, `/uncheck` | tick or untick an item by hand; no body (the row already knows its location, so no context is needed); answers the row; an item that is already checked is left as it is (the first check wins) | Write |
| `POST /inventories/{id}/items/{itemId}/mark-missing`, `/unmark-missing` | flag an unchecked item of the list as missing, or take the flag back (§9.3 rule 17); no body; answers the row; a row somebody checked first, or already (not) flagged, is left as it is | Write |
| `PUT /inventories/{id}/items/{itemId}/note` | `{note}`: write the note of an item of a run in progress, or take it away with `null` (§9.3 rule 19); answers the row; the same text again is no error | Write |
| `POST /inventories/{id}/add-items` | no body: put on the list of a run in progress the items a start now would take that it does not have, unchecked (§9.3 rule 20); answers the run, whose `addableCount` says how many there are; nothing to add is no error | Write |
| `POST /inventories/{id}/items/{itemId}/move` | move the item to a location of the run (`{locationId, version}`, the item's version) | Write |
| `POST /inventories/{id}/finish` | `{version, missingItemIds, note?, committee?}`: end the run, mark those still unchecked Nezvěstná | Write |
| `POST /inventories/{id}/cancel` | `{version}`: end the run as cancelled | Write |
| `GET /users`, `POST /users`, `PATCH /users/{id}`, `DELETE /users/{id}` | list, add, role, deactivate, remove one that never signed in | Admin |
| `GET /audit?entityType=&entityId=` | change history of a record | Admin |
| `/api/auth/*` | Better Auth: login, Google, password reset | none |
| `GET /health` | liveness check | none |

## 8. Security, operations and testing

Security rests on three rules: access only for invitees, permissions enforced solely in the API, and only one container reachable from the internet.

### 8.1 Security

- Every endpoint checks session and role in both middleware and the service layer. Hiding a button in the SPA is not protection.
- Session cookie is HTTP-only, Secure, SameSite=Lax. The SPA and API share one domain, and Better Auth accepts requests only from it.
- No secret ever reaches the SPA. Only the API holds keys, kept in Secret Manager.
- Cloud SQL keeps a public IP without authorized networks, so it is reachable only through the IAM-checked, encrypted Cloud SQL connector (Cloud Run and `cloud-sql-proxy`). A private IP only (Direct VPC egress) was declined: the scripts run from a laptop would need a bastion VM. The instance has deletion protection and point-in-time recovery.
- Cloud Run runs under its own service account with minimal permissions: connect to the DB, write to one bucket, read specific secrets.
- The bucket is private. Uploads only via a signed URL scoped to one file, type and size: photos max 10 MB, images only; service record documents max 20 MB, PDF, images, Word and Excel. The SPA resizes every picture to max 2048 px before upload, which also strips EXIF/GPS location.
- Security headers set by Hono middleware: CSP, HSTS, X-Content-Type-Options, Referrer-Policy.
- The audit log records every change with its author and time. Data stays in the EU region.

### 8.2 Operations and reliability

- Cloud SQL: daily automatic backup and point-in-time recovery for 7 days. Test a backup restore before go-live.
- Cloud Storage: soft delete, so an accidentally deleted photo can be recovered.
- Migrations run as a Cloud Run job before a new version deploys. On failure, the deploy stops and the old version keeps running.
- Cloud Run keeps previous revisions; rollback is one command.
- Uptime check on `/api/v1/health`, with an email alert on an outage or an error spike.
- Dependencies are updated regularly; security patches immediately.
- Local environment: Docker Compose with PostgreSQL and a Cloud Storage emulator; the Vite dev server proxies `/api` to the local API. No staging environment until there's a reason for one.

### 8.3 Testing

| Level | Tool | Covers |
| --- | --- | --- |
| Unit | Vitest | services with fake repositories: business rules, roles, audit, provider ordering, cycles in the location tree |
| API integration | Vitest + Testcontainers (PostgreSQL), `app.request()` | every endpoint against a real DB, incl. 401/403/409, without a running server |
| FE component | Vitest + Testing Library + MSW | screens and forms without a real API |
| E2E | Playwright | login, search by external ID, new sub-location, new item with a photo, reordering service providers |
| Contract | TypeScript + the Hono RPC client | an API change that breaks the SPA fails at typecheck |

CI gate before every deploy: lint, typecheck, all tests, build. Only a green build from the main branch goes to production.

## 9. Inventory (Inventura) and labels

Specified 2026-10-09; the first slice is built, see "Built so far" in §9.8. Sources: the design brief for the canvas (its "decided" section) and the canvas frames 17–27 (rows "Inventura a štítky"). Where the canvas and the brief disagree, this section records the choice; the points the client settled on 2026-10-09 are marked *Decided*. Everything else follows the brief, and the parts added here that neither source has are marked *Proposed*.

### 9.1 Scope

**In:**

- **Inventory runs:** a physical check that items are where the register says, for one location including all its sub-locations. Several people can work on one run at once. Items are checked by scanning their QR label on a phone or by ticking them in a checklist on any device.
- **The Nezvěstná (missing) status** on items: set when a run finishes, cleared when the item turns up.
- **A printable protocol** (inventurní soupis) and **a CSV export** of every finished run.
- **QR labels** for items, made in a wizard and downloaded as an A4 PDF (§9.4.12).
- **A quick scan** outside a run, which opens the scanned item's detail.

**Not in:** offline scanning (a scan needs a connection), labels for locations, other barcodes (EAN, manufacturers' codes), scanning on a desktop webcam, scheduled or recurring inventories and reminders, and a "decommissioned" status (an item is still retired with Archive).

### 9.2 Terms

| Term (UI) | Meaning |
| --- | --- |
| Run (*Inventura*) | One check of one location (the run's **root**) and its whole subtree. States: *Probíhá* (in progress), then *Dokončená* (finished) or *Zrušená* (cancelled). An ended run of either kind can be reopened (back to *Probíhá*, *Decided* 2026-10-10), archived (it leaves the lists) and restored. A run has no name or code; it is shown as the root location and the start date. |
| List (*seznam*) | The items the run expects to find. It is a snapshot taken at the start: every active item whose location is the root or any active location below it. The count it starts with ("128") stays fixed. |
| Check (*kontrola*) | One item marked as seen, with who, when and how ("sken" or "ručně"). |
| Context location | The location whose screen the user is on when checking: a sub-location's checklist, or the root on the run overview. Items found and items created are recorded there, and "Přesunout sem" moves an item there. |
| Results per item | **Nalezeno**: on the list and checked. **Nalezeno jinde**: not on the list, registered somewhere else or nowhere, found during the run. **Nové**: created during the run from the run's screens. **Nezvěstná**: on the list, not checked, flagged as missing (rule 17). **Nezkontrolováno**: on the list, not checked, not flagged. While a run is in progress, an unchecked item shows as *Zbývá* ("Čeká na kontrolu" in the item's history). |

### 9.3 Rules

1. **Who:** Write and Admin take inventory: start, check, uncheck, move, add a new item, finish, cancel, and mark a missing item found. Read users see the runs, results and histories, print protocols and labels, export CSV and use the quick scan, but get no inventory actions. The API enforces this, as everywhere.
2. **Start:** the root is any active location at any level. Items without a location are never on a list.
3. **No overlap** (*Decided*): a run cannot start while another run is in progress for the same location, one above it or one below it. The start screen names the running run and offers "Otevřít" instead. Two starts at the same moment are serialised in the database, so only one can win.
4. **Shared:** anyone with Write can work on any run in progress. Leaving a screen stops nothing. Run screens refresh on their own every 5 seconds while they are visible.
5. **Checking** an item already checked changes nothing, and the user sees who checked it and when. The first check wins.
6. **Found elsewhere:** checking an item that is not on the list (by scan or typed code) adds it to the run as *Nalezeno jinde*, recorded at the context location, with where it was registered at that moment ("Vedeno v: Centrála Brno › Sklad", or "Bez lokality"). This includes an item moved into the run's locations by an ordinary edit after the start.
7. **Wrong sub-location** (*Proposed*): scanning a listed item from a sub-location's checklist when the item is registered in another location of the same run counts as *Nalezeno*. The result shows where it is registered and offers "Přesunout sem".
8. **Moving:** "Přesunout sem" changes the item's location to the context location. "Změnit" lets the user pick another location of the run instead; the default is the last one chosen in this session. "Ponechat" only records the find. A move is an ordinary item change (audit log, the item's `version`). It is not undone when the check is unticked or the run is cancelled, and it does not change the list of any other run in progress.
9. **New items:** "+ Přidat položku, která není v evidenci" and "Přidat novou položku" (from an unknown code) open the item form with the context location filled in. The scanned code, if any, fills the ID. Saving creates the item and adds it to the run as *Nové*, checked by its creator, provided the run is still in progress and the chosen location is in the run. Otherwise the item is only created, and the toast says it was not added to the inventory.
10. **Unticking** an item on the list returns it to *Zbývá*. Unticking a *Nalezeno jinde* or *Nové* item drops it from the run; the item itself stays in the register. A toast offers "Vrátit" (undo).
11. **Archived items:** a scanned archived item is reported and not counted. An item on the list that is archived during the run leaves the progress count and is set to *Nezkontrolováno* at the finish without being offered as missing.
12. **Nezvěstná** (*Decided*: a status on the item):
    - Finishing a run marks the unchecked items that were flagged as missing (rule 17) as *Nezvěstná*, dated with the finish day.
    - The status clears the moment the item is checked in a later run (the scan says "Byla nezvěstná", and unticking doesn't bring it back), or when a writer clicks "Označit jako nalezenou" on the item detail.
    - The item keeps its location. Archiving it doesn't clear the status.
13. **Finish:** any writer may finish. It ends the run for everyone. Checks, moves and new items are refused after it (`inventory_closed`).
14. **Cancel:** any writer may cancel. Nothing is marked missing, the run stays in the list as *Zrušená* with what was checked, read-only. Moves made during the run stay, and so does a cleared Nezvěstná.
15. **Online only:** a check that doesn't reach the server is not saved and says so ("Sken se neuložil", "Zkusit znovu"). There is no offline queue.
16. **Audit:** start, every check and uncheck, every flag and unflag as missing, finish and cancel are audit entries of the run (entity type `inventory`). Moves and status changes are audit entries of the item. Each is written in the same transaction as the change.
17. **Flagging as missing** (*Decided* 2026-10-10): while a run is in progress, any writer can flag an unchecked item of the list as missing from its checklist row ("Označit jako chybějící") and take the flag back.
    - The flag belongs to the run: it is `outcome = 'missing'` on the run's row, and the item itself is untouched. The item's *Nezvěstná* status (rule 12) is set from the flagged rows with the full finish step.
    - A check, by hand or by scan, takes the flag back, and unticking does not bring it back. An item somebody checked first cannot be flagged: the answer is that row, checked (found beats missing, no error).
    - Only items of the list can be flagged. An item found elsewhere or added is not on it (`item_not_in_inventory`), and one archived since the start is never offered as missing (`archived`).
    - **Finish:** the flagged items are *Chybí*; the other unchecked items stay *Nezkontrolováno*. (The simple finish used to mark every unchecked item missing.) Cancel marks nothing more and keeps the flags, and so does reopen.
18. **Scope** (*Decided* 2026-11-11): the register merges the electrician's inspection list (external ID source `Revize ILKO`) and the accountant's records (`Účetnictví`), so a run can be limited to the items that have an external ID of one source, chosen at the start ("Jen s ID Účetnictví": the real assets).
    - The list then holds only the active items of the subtree with an external ID of that source (case of the source ignored). Without a scope, every item, as before. The scope is stored on the run, fixed after the start (reopen keeps it), and audited with the start.
    - A scanned item that is not on the list and has no external ID of the scope is reported as *Mimo rozsah inventury* and not recorded (like an archived item). An item of the scope found elsewhere is *Nalezeno jinde* as usual.
    - Items created from the run's screens (rule 9) are added as *Nové* whatever their external IDs: a new find is what an inventory wants to record.
19. **Note of an item in a run** (*Decided* 2026-12-13): what a person finds out about an item during the run and that the accountant should have ("3 on the list, 2 here", "damaged", "at the repair shop"). It is **not** the item's own note, which stays ordinary documentation: this one belongs to the run.
    - It lives on the run's row (`inventory_items.note`, at most 500 characters, trimmed, null = none; migration 0037) and the item is untouched. A second run starts with no note.
    - It is independent of the state of the row: a checked item can carry "found 2 of 3", a flagged one "the manager says it is at the repair shop". It does not tick, flag or count anything, so the figures and the progress bar do not change.
    - Any writer can write, change or clear it while the run is in progress, on any row a person sees (not on an item archived since the start, nor on a found item that was unticked); the last write wins. The same text again changes nothing and leaves no audit entry. After a finish it stays on record, read-only, and a reopen keeps it. Unticking a found or added item hides its row but keeps the note, which shows again if the item is found again.
    - Audit: action `note` on the run, `changes: {itemId, note: {from, to}}`.
    - It goes to the accountant: the CSV export has the column "Poznámka k inventuře" (§9.4.9), and the tool that fills her own workbook puts it first in her column "Poznámka k inventuře".
20. **Adding new items to a run in progress** (*Decided* 2026-12-21): the list is taken at the start (rule 1), but the register keeps changing while long runs go on: the accountant's workbook of 30. 11. 2026 brought 98 new numbers to centres whose runs were half done. Cancelling and starting again would throw the checks away, and an item that is not on the list can be checked only by scanning its label, as *Nalezeno jinde*.
    - "Doplnit nové položky (N)" on the overview of a run in progress puts on the list every item a start now would take that the run has no row for: active, in the root or an active location below it, in the run's scope (rule 18); in practice created, moved in or given an external ID of the scope since the start. They come as ordinary unchecked rows of the list at the item's location, and are checked, flagged and exported like the rest (*Nalezeno*, *Chybí*, *Nezkontrolováno*).
    - Rows the run has stay as they are, of any kind and checked or not (an item found elsewhere stays *Nalezeno jinde*). Items archived or moved out since the start are not touched either.
    - The button shows only to writers, on a run in progress, and only when there is something to add (`addableCount` on the run's detail, 0 for an ended run); it asks first. Adding nothing is no error and leaves no audit entry. The run's version does not change.
    - Audit: action `add_items` on the run, `changes: {items: {from: null, to: N}}` (migration 0042).

### 9.4 Screens

Every screen has its own URL. Canvas frame numbers are given in brackets. "Not drawn" means the canvas has no frame yet, so this text is the reference (see §11).

#### 9.4.1 Inventura tab — `/?tab=inventory` [17A mobile, 17 desktop]

- *Decided*: the fifth Home tab, followed by Štítky (§9.4.12). Below 1024 px the Home tabs are the hamburger menu (Lokality · Položky · Údržba · Dodavatelé · Inventura · Štítky); from 1024 px the side menu has the link "Inventura".
- Search "Hledat podle lokality…" over the root's name, code and the names along its path (the location search rules of §3.2).
- **Probíhající (N):** cards with:
  - the root's path
  - "Zkontrolováno 66 % položek (84/128)" and a progress bar (what is settled out of everything the run lists, see §9.4.3)
  - "Zahájil RS · 3. 10. 2026 v 9:15" and the avatars of the people taking part
  - The whole card is the link to the run, for every role (*Decided* 2026-10-10: no "Pokračovat" / "Zobrazit" button).
- **Dokončené (N):** finished and cancelled runs, newest first, paged by 20, with the date, the root and a result line ("120 nalezeno · 3 jinde · 5 chybí · 3 nezkontrolováno"). A cancelled run shows the *Zrušená* badge and "zahájil JN". On desktop this is a table: Lokalita / Datum / Výsledek / Stav.
- **"Zobrazit archivované"** (*Decided* 2026-10-10, `?archived=true`): swaps the two lists for the archived runs (**Archivované (N)**), which carry the *Archivováno* badge and open the detail, where *Obnovit* is.
- "Zahájit inventuru" for writers (*Decided* 2026-10-10): beside the heading "Inventura", on phones and on desktop alike (it used to be in a bottom bar on phones).
- Empty state: "Zatím žádná inventura" with "Zahájit inventuru".

#### 9.4.2 Start — `/inventories/new` [18]

- Location picker: the item form's location `SearchPicker`, which searches every level and shows the path as a hint.
- Once a location is picked: "Zkontroluje se 128 položek v 6 lokalitách." (counts of active items and of the locations that hold them).
- **Co inventarizovat** (rule 18, *Decided* 2026-11-11): when the location's items have external IDs, radio buttons "Všechny položky" (the default) and one "Jen s ID {source} (N)" per source found among them, N being how many have one. The count line follows the choice, and a hint under the buttons says what it means ("Do inventury se zahrnou jen položky s ID Účetnictví. Ostatní se nezapočítají a skener je jen ohlásí."). Choosing another location starts over with every item. Without any external ID there is no choice.
- If the location overlaps a run in progress (not drawn): the warning "Pro tuto lokalitu už probíhá inventura: Centrála Praha, zahájil RS 3. 10. 2026" with "Otevřít". "Zahájit inventuru" is then disabled.
- A location with no items can still be inventoried (to record new ones). The text then says "V lokalitě nejsou žádné položky."
- Buttons: Zrušit / Zahájit inventuru. Starting opens the run overview.

#### 9.4.3 Run overview — `/inventories/$id` while in progress [24]

- **Breadcrumb** (*Decided* 2026-10-11, replacing the back button and the path under the title): *Inventura* › the root, which is the current page and is in bold. Inventory screens only (*Decided* 2026-10-11): *Inventura* opens the Inventura tab and the root the overview; what is above the root has no screen in the run and no crumb. The root's name is also the title. A run in progress shows no "Probíhá" badge. A run with a scope (rule 18) shows the info badge "Jen s ID Účetnictví" beside the title, as do its checklists and its card or table row on the Inventura tab.
- **Buttons** (*Decided* 2026-10-11: the buttons themselves, replacing the "…" menu they were collapsed in; *Decided* 2026-10-10: not the former Zrušit inventuru button alone), at the right end of the title's row for writers (under the title on a phone): a run in progress offers *Dokončit inventuru* and *Zrušit inventuru*, preceded by *Doplnit nové položky (N)* while there are items to add (rule 20), a finished or cancelled one *Znovu otevřít inventuru* and *Archivovat* (*Decided* 2026-10-10: a cancelled run can be reopened too), an archived one *Obnovit*. Everything but Obnovit asks first. Read users get no buttons.
- **Header** (*Decided* 2026-10-10: no participants' avatars in this box, and the start line moved to the bottom of it): "Zkontrolováno 66 % položek (84/128)" with a bar, the **four figures** *Zkontrolováno · Nezkontrolováno · Nové · Chybí*, "RS a JN právě pracují" (anyone who checked something in the last 15 minutes) and, last, the record of the run, oldest first, each line as who · date v time like the cards of the Inventura tab (*Decided* 2026-10-10): "Zahájil RS · 3. 10. 2026 v 9:15", then every "Dokončil …", "Zrušil JN · 4. 10. 2026 v 14:02" and "Znovu otevřel RS · 5. 10. 2026 v 8:30". A reopen clears the run's end, so the record comes from the run's audit entries (`history` in the detail: finish, cancel and reopen with who and when, readable by every role). *Nové* is what was found elsewhere or added and is not on the list; *Chybí* is what people flagged as missing (rule 17; 0 until somebody does). The bar adds the four figures up (*Decided* 2026-10-10): "Zkontrolováno 100 % položek (10/10)" is 7 checked, 2 new and 1 flagged missing with none left unchecked. Only *Nezkontrolováno* is still to do, so every other figure counts as settled and the bar reads 100 % when nothing is left.
- **Podlokality** (*Decided* 2026-10-11): a box of its own between the header box and the locations, its title above it like the groups' titles. It shows how far the run is by location: "Dokončeno 80 % podlokalit (4/5)", a bar of the locations that are done out of all of them, and three figures, *Nezkontrolováno · Probíhající · Dokončené*, the number of locations in each of the groups below (the groups' titles carry their number too: *Probíhající (1)*, *Nezkontrolované (2)*, *Dokončené (4)*). Left out when the run lists no location, and (*Decided* 2026-11-14) when it lists only one, as for a shop, where there is nothing to divide it by; the group with that one location stays, as it opens the checklist.
- **Locations:** a flat list of every location in the subtree that has items on the list or items found there. A location deeper than one level below the root shows its path under the name, so rooms with the same name on different floors stay apart. Items placed directly in the root appear under the root's own name.
  - Each row: name, "24 / 32 položek" (what was checked of the list; the finds and the flags are named apart and are not part of it, so this is not the bar's figure), "· 2 nové" for what was found or added there, "· 1 chybí" for what was flagged missing, and the avatars of the people who checked items there. The row opens that location's checklist.
  - Rows are grouped as **Probíhající** (some checked or flagged), **Nezkontrolované** (none, "Nikdo nezačal") and **Dokončené** (every item of the list checked or flagged missing, *Hotovo* badge). Each group is sorted by path in Czech order.
- "Skenovat" (bottom bar, touch devices only) opens the scanner with the root as context. On desktop the note "Skenovat lze v telefonu." takes its place.

#### 9.4.4 Location checklist — `/inventories/$id/locations/$locationId` [25]

- **Breadcrumb** (*Decided* 2026-10-11, replacing the back button and the path under the title) and the location's name as the title. The breadcrumb is *Inventura* › the run's root › the locations on the way down that have a checklist in the run › this location, which is the current page and in bold; every crumb is a link (*Decided* 2026-10-11: inventory screens only). The run's root leads to the overview (also on the checklist of the root itself), the others to their checklists. A location with no screen in the run, above the root or a floor with no items of its own, has no crumb. The checklist has no cancel button (*Decided* 2026-10-09): "Zrušit inventuru" is on the overview only. Where "Dokončit inventuru" goes is decided with the finish step.
- **Header:** a box of its own (*Decided* 2026-10-10) with "Zkontrolováno 75 % položek (24/32)" and a bar, the participants, and the same four figures as the overview. **Search** over name, ID and external IDs within this location's rows, on a row of its own below the box ("Hledat podle názvu, ID nebo externího ID…"). An ID read off a label or sticker (*Decided* 2026-11-11: the electrician's "S 129" too), with spaces ignored ("S129"), finds just the items that have it; anything else must have each of its words in the name or an ID.
- **Sections** (*Decided* 2026-10-10): each is a heading bar that folds its rows and starts **folded**. **Nezkontrolované (N):** all of them, by name in Czech order. **Chybí (N)** (*Decided* 2026-10-10, only when something is flagged): the items flagged as missing, by name, each with the *Chybí* badge. **Zkontrolované (N)** (*Decided* 2026-10-10): all of them, the newest check first, like the unchecked ones (no "… a dalších N" button any more). **Nové (N):** the items found elsewhere or added, apart from the list, so the section counts match the figures. While a search is active the sections cannot be folded and every match is listed.
- **Rows:**
  - Every row: a large checkbox, the name and the ID, and under the ID the item's external IDs as "Zdroj: hodnota" joined by " · " (*Decided* 2026-11-11), so they can be compared with the stickers on the item. Only the checkbox toggles the row (*Decided* 2026-10-10: a tap elsewhere on the row does nothing; the box is a 44 px target), and Space toggles it from the keyboard. The item's name, underlined, is the link that opens the item detail (it replaces the chevron).
  - A checked row also shows "RS · 10:42" and a scan icon, or the word "ručně" for a hand tick.
  - A *Nalezeno jinde* row shows "Vedeno v: …" and the *Jinde* badge, plus "přesunuto" once moved. Once the item's location is changed (by an ordinary edit) to the location it was found in, the row is in place (*Decided* 2026-10-10): an ordinary blue check without badge or note. A *Nové* row shows "přidáno při inventuře" and the *Nové* badge. An item archived after the start is left out (*Decided* 2026-10-09; it is not counted either, rule 11).
  - **Flag button** (*Decided* 2026-10-10): writers on a run in progress get an icon button at the right end of every unchecked row of the list, "Označit jako chybějící" (rule 17). It moves the row to *Chybí* and toasts "… označeno jako chybějící" with "Vrátit"; on a flagged row the same button, highlighted, takes the flag back. Ticking a flagged row finds it. Checked rows and found or added items have no such button.
  - **Note** (*Decided* 2026-12-13, rule 19): writers on a run in progress get a second icon button at the right end of every row, after the flag button, so it stays in the same place in every group: "Přidat poznámku k inventuře" (a plus on a bubble) or, once there is a note, "Upravit poznámku k inventuře" (a bubble with text, tinted). It opens a dialog "Poznámka k inventuře" over the item's name with a text field (500 characters, counter), the hint "Platí jen pro tuto inventuru, u položky se neukládá. Dostane ji účetní v souboru CSV.", "Uložit" (disabled until the text changes), "Zrušit" and, when there is a note, "Smazat poznámku". An empty or blank text takes the note away. A failure is shown in the dialog and keeps what was typed. A saved note shows under the ID as "Poznámka: …" (to everyone, line breaks kept) and a toast "Uloženo" confirms it; the row stays in its group.
  - Read users, and everyone on a run that is no longer in progress, see the states without checkboxes or flag buttons (a flagged row still carries its badge).
  - A tick shows at once as pending, but the row moves between the groups only when the server has confirmed it, so the screen never shows a check that was not saved. A failure puts the box back and says so ("Zaškrtnutí se neuložilo", rule 15). Every untick offers "Vrátit" (rule 10).
- "Přidat položku" for writers on a run in progress (rule 9, button beside the title): the item form in this location, which returns here when saved.
- "Skenovat" (touch devices) opens the scanner with this location as context.
- The checklist loads every row of the location at once, not paged; a location holds at most a few hundred items.

#### 9.4.5 Scanner — `/inventories/$id/scan?locationId=` [20, sheets in 20 "výsledky"]

- **Full screen:** the camera with a viewfinder square, "Namiřte na QR štítek položky", close (×), a torch toggle (only where the phone supports it), the context location's name and the counter "84 / 128". Icon buttons have Czech `aria-label`s.
- "Zadat kód ručně" (*Proposed*, not drawn): a field for typing the ID from a damaged label. It counts as a hand tick.
- **Continuous scanning:** the camera stays on. Each result appears as a bottom sheet over it, with its own sound and vibration (below), and is announced to screen readers. The same code read again within 3 seconds is ignored.
- **Sound and vibration** (*Proposed* 2026-10-12): so a result can be told without looking at the phone. The contour carries the meaning: rising = good, level = neutral, falling = needs a look; the count and rhythm tell the siblings apart. Tones are synthesized in the browser (no files). Misplaced finds sound like *Nalezeno jinde*; the sheet's text is the same either way.

  | Result | Sound | Vibration (ms) |
  | --- | --- | --- |
  | Nalezeno | one short high blip | 40 |
  | Byla nezvěstná | three rising notes | 40 · 50 · 40 · 50 · 40 |
  | Nalezeno jinde, Nalezeno na špatném místě | two falling notes | 60 · 60 · 60 |
  | Již zkontrolováno | two equal short beeps | 30 · 70 · 30 |
  | Archivovaná položka, Mimo rozsah inventury | one longer low tone | 120 |
  | Neznámý kód | two low buzzes | 80 · 60 · 80 |
  | Cizí kód | one very short low tick | 25 |
  | Bez připojení | three falling low buzzes | 120 · 60 · 120 · 60 · 120 |

  A speaker button beside the torch switches the sound off and on (kept on the device; switching it on plays a sample); the vibration has no switch since it makes no noise.
- **Result sheets:**

  | Sheet | Shown when | Content and actions |
  | --- | --- | --- |
  | Nalezeno (success) | a listed item is checked | name, ID, location; closes on its own after about 2 s |
  | Nalezeno, wrong place (success) | rule 7 | as above plus "Vedeno v: 0.20 – Sklad" with "Přesunout sem" / "Ponechat"; stays open |
  | Již zkontrolováno (neutral) | already checked | "Zkontroloval RS v 10:42", Zavřít |
  | Nalezeno jinde (warning) | rule 6 | "Vedeno v: Centrála Brno › Sklad", "Přesunout sem" (target shown, "Změnit") / "Ponechat" |
  | Byla nezvěstná (success) | the checked item was Nezvěstná | as Nalezeno, plus "Stav Nezvěstná byl zrušen." |
  | Archivovaná položka (info) | the item is archived | "Položka je archivovaná a nezapočítá se." |
  | Mimo rozsah inventury (info) | rule 18: not on the list, no external ID of the run's scope | name, ID, location; "Položka nemá ID Účetnictví, tato inventura ji nezahrnuje." |
  | Neznámý kód | the text has the form of an ID, but no item has it | "Přidat novou položku" (rule 9) / "Skenovat dál" |
  | Cizí kód | the text is not an ID (any other QR) | "Tento kód nepatří do aplikace." |
  | Bez připojení (danger) | the request failed | "Sken se neuložil", "Zkusit znovu" |

  The canvas draws only Nalezeno, Již zkontrolováno and Nalezeno jinde.
- **Camera states** (not drawn):
  - Permission denied: short steps to allow the camera in the browser, and "Kontrolovat ručně", which returns to the checklist.
  - No camera found: the same "Kontrolovat ručně".
- The camera is stopped when the screen is left or the app goes to the background.

#### 9.4.6 Finish and cancel — `/inventories/$id/finish` (not drawn)

- **Summary:** "Nalezeno 120 · Nalezeno jinde 3 (2 přesunuty) · Nové 1 · Nezkontrolováno 5".
- **"Označit jako nezvěstné":** the unchecked items, each with a checkbox, all ticked. Untick the ones known to be elsewhere for a reason (e.g. at a repair shop); they end as *Nezkontrolováno*. *Decided* 2026-10-10: the choice is made during the run instead (rule 17), so this list starts from the flagged items (see the first bullet of the built list in §9.8); whether it also offers the rest is open.
- **Protocol fields** (*Decided*):
  - "Poznámka" (free text, e.g. "Způsob zjištění: fyzická kontrola")
  - "Inventarizační komise" (names and roles, one per line), used for the signature block.
- The note "Dokončením se inventura ukončí pro všechny."
- Buttons: Zpět / Dokončit inventuru. Then the result screen and the toast "Inventura dokončena".
- If someone checked an item in the meantime, it is no longer marked: the server marks only items still unchecked.
- **"Zrušit inventuru"** opens a confirm dialog: "Nic se neoznačí jako nezvěstné a inventura zůstane v seznamu jako Zrušená." Buttons Zpět / Zrušit inventuru, then the toast "Inventura zrušena".

#### 9.4.7 Result — `/inventories/$id` once finished or cancelled (not drawn)

- Read-only, the same for every role.
- **Header:** the root with its path; start and end date and time with who started and who ended it; the participants; the note and the committee.
- **Summary counts**, then the sections **Nezvěstné (N)**, **Nalezeno jinde (N)** (each marked "přesunuto" or "ponecháno"), **Nové (N)**, **Nezkontrolováno (N)**, and **Nalezeno (N)** (collapsed). Rows link to the item.
- **Actions:** "Tisknout protokol" (finished runs only) and "Stáhnout CSV" (§9.4.9; built on the overview for every state).
- A cancelled run shows the *Zrušená* badge and who cancelled it.

#### 9.4.8 Protocol — `/inventories/$id/protocol` (print view, *Decided*, not drawn)

An A4 portrait page made for the browser's print dialog ("Uložit jako PDF" gives a PDF). Contents:

1. **Header:** company name and IČO from the API config (`ORG_NAME`, `ORG_ID_NUMBER`; until they are set, a placeholder line to fill in by hand), the title "Inventurní soupis", the root with its code and path.
2. **Dates and people:** "Zahájena 3. 10. 2026 9:15 (Roman Siro)", "Ukončena 4. 10. 2026 16:02 (Jan Novák)", the note, and "Kontrolu prováděli:" with the participants.
3. **Summary table:** for *Na seznamu při zahájení*, *Nalezeno*, *Nalezeno jinde* (of which moved), *Nové*, *Nezvěstné* and *Nezkontrolováno*, the count and the sum of purchase prices (`144 902,50 Kč`), plus "z toho bez ceny: N" where some items have no price.
4. **Item table**, sorted by location path then name: Č. / ID / Název / Lokalita / Výsledek / Pořizovací cena. The heading row repeats on every page.
5. **Signature block:** one line per committee member (name and role, signature, date). Without a committee, one line per participant.
6. **Footer:** "Vytištěno 9. 10. 2026 · Správa majetku", and page numbers where the browser supports them.

#### 9.4.9 CSV export (*Decided*)

"Stáhnout CSV" builds the file in the browser from `GET /inventories/{id}/export` (*Built* 2026-11-07, replacing "from the run's rows, no extra endpoint": the checklist rows carry neither the external IDs nor the make, model and serial number). Its purpose is to lay the result next to the accountant's workbook (účetní evidence for the tax office and audits), which has one sheet per centre (`50`, `51`, `59`...) and the column **Inv. číslo** with the number without the centre (`1512`, `2025021`). Our centres are the top-level locations `LOC-50`..., and the accounting number is the external ID `Účetnictví` = `<centre>-<number>` (`74-1512`), so the export splits it into the two.

- The button is on the run's overview for every role and in every state (a run in progress exports the state of the moment).
- Format: UTF-8 with BOM, `;` separator, CRLF line ends, decimal comma, no thousands separator. This opens correctly in Czech Excel. A cell that starts with `=`, `+` or `@` gets a leading apostrophe (CSV injection).
- Rows: every item of the list taken at the start (items archived since too) and every found or added item that is checked. Sorted by centre and inventory number as numbers; items with no accounting ID after them, by name.
- Columns: Středisko (from `Účetnictví`); Inv. číslo (from `Účetnictví`); ID; Název; Výrobce; Model; Sériové číslo; Původní kód; Další externí ID ("Zdroj: hodnota", comma separated); Výsledek (Nalezeno, Nalezeno jinde, Nové, Chybí, Nezkontrolováno, Archivováno); Poznámka k inventuře (rule 19, empty without one; *Decided* 2026-12-13); Lokalita (where it was checked, or where the list had it); Vedeno v (where it is registered now); Středisko lokality (the top-level code of Vedeno v without `LOC-`); Zkontroloval; Čas kontroly; Způsob (Sken / Ručně); Pořizovací cena.
- "Přesunuto" is left out until moves exist.
- File name: `inventura-LOC-004-2026-10-04.csv` (the root's code and the end date; today for a run in progress).

#### 9.4.10 Histories, item and location detail, Items list

- **Item detail [6]:**
  - A new "Inventura" section above Servis, with the row "Historie inventur · Poslední kontrola 28. 9. 2026 · nalezeno".
  - When the item is missing: a *Nezvěstná* badge (danger style with an icon) under the title, the line "Poslední inventura: 3. 10. 2026 – nenalezena" linking to the run, and "Označit jako nalezenou" for writers. The badge and the button are not drawn.
- **Item history** `/items/$id/inventories` [26]:
  - The line "Poslední kontrola: 28. 9. 2026 · RS".
  - Every run the item was in, newest first: date, the run's root path, the result badge (*Čeká na kontrolu* while a run is in progress), and a detail line ("Zkontroloval RS · 10:42 · sken", "Při dokončení nezkontrolováno · dokončil JN", "Vedeno v: …", "Přidáno při inventuře").
- **Location detail [5]:** a new "Inventura" section with the row "Historie inventur · Probíhá inventura · poslední dokončená 28. 9. 2026". There is no start button on the location (the brief's decision).
- **Location history** `/locations/$id/inventories` [27]: the runs of this location and of the locations above it that included it ("Centrála Praha (včetně této lokality)"), newest first, with date, scope, state and the whole run's result line. Below the list: "Zobrazují se i inventury nadřazených lokalit, které tuto lokalitu zahrnují."
- **Items list [3]** (not drawn):
  - A missing item carries the *Nezvěstná* badge (on the card and in the table's name column).
  - A "Jen nezvěstné" checkbox sits next to "Zobrazit archivované" (`?missing=true` in the URL; the two can be combined).

#### 9.4.11 Quick scan — `/scan` (*Decided*, not drawn)

- A scan icon (`aria-label` "Skenovat štítek") in the Home top bar, and a "Skenovat štítek" link in the side menu, shown only on touch devices.
- It opens the same scanner without a run: a scanned ID opens that item's detail, archived items included.
- An unknown ID offers "Přidat novou položku" with the ID filled in (writers). A foreign code says "Tento kód nepatří do aplikace."
- Nothing is recorded.

#### 9.4.12 Labels — `/?tab=labels`

*Decided* 2026-10-11: labels are made in a 4-step wizard on the sixth Home tab and downloaded as an A4 PDF. This replaces the earlier design (a "Vybrat" selection mode on the Items tab, a fixed 3 × 8 sheet of 70 × 37 mm and the browser's print dialog; frames 21–23). The PDF can also be printed from step 4 (the browser's print dialog, "Vytisknout"); the page itself has no print stylesheet. There are no labels for locations.

**Who:** every role (Read, Write, Admin) may make labels. Nothing is written to the database, so there is no audit entry, no "Uloženo" toast and no unsaved-changes dialog.

**Entry:** the sixth Home tab "Štítky". The URL keeps the step and the chosen location: `/?tab=labels&step=2&locationId=<uuid>`. The chosen items live in memory and in `sessionStorage`, so a reload or leaving the tab and coming back keeps them. A deep link to step 2 or later without a restored selection starts at step 1. The heading is "Tisk štítků". An indicator shows the four steps "Lokalita · Položky · Rozložení · Stažení" (a numbered list, the current step marked, and on a phone the text "Krok 2 ze 4"; the number of a step already visited is a button back to it, and the furthest step reached stays one after going back, so Pokračovat is not the only way forward; the number of the next step is a button too while Pokračovat is enabled; choosing another location starts over). "Zpět" and "Pokračovat" move between steps; forward is disabled until the step is valid. On a phone they are a sticky bar at the bottom (step 2 also shows the live count there). Going back loses nothing.

**Step 1 — Lokalita** ("Vyberte lokalitu"; *Proposed*: required)

- A search field "Hledat lokalitu podle názvu nebo ID…" over the existing location search (`GET /locations?q=&withSubLocations=true`, every level; the rules of §3.2). Each result shows the name, the path above it ("Centrála Praha › 2. patro"), the ID (LOC-004) and the item count including sub-locations.
- With an empty field the top-level locations are listed, so the choice can be made without typing.
- One location is chosen. It is shown as a card with name, path and "128 položek včetně podlokalit", and "Změnit".
- Archived locations are not offered. A location with 0 items may be chosen; the card then says "V této lokalitě zatím nejsou žádné položky. Můžete je přidat vyhledáním v dalším kroku."
- Changing the location after items were chosen asks first (`AlertDialog`: "Změnou lokality se výběr položek zahodí." / "Zrušit", "Změnit lokalitu").
- States: results, "Nic nenalezeno", loading (skeleton), error with retry.

**Step 2 — Položky** ("Vyberte položky")

- It loads every active item of the location and its whole subtree (`GET /items/labels?locationId=`). *Decided* 2026-11-14: **the items with an accounting number (external ID `Účetnictví`) are selected at the start and the others are not**, because the label is for the accountant's assets: the user turns off what is not to be labelled (scales, TVs, tables, chairs, cash registers…) and turns on or adds what is. A location where no item has a number starts with nothing selected, and "Vybrat vše" selects it all.
- A summary "Vybráno 118 z 128" and three text buttons, "Vybrat vše", "Vybrat z účetnictví" (back to the state at the start) and "Zrušit výběr". They act on every item, not only on the rows of the view that is shown.
- **View** (*Decided* 2026-11-14): radio buttons "Všechny (128)" / "Z účetnictví (85)" / "Ostatní (43)" above the list (counts include the items added by hand). The view only narrows what is listed; the choices are kept when it changes, and a view without rows says so ("V tomto seznamu nejsou žádné položky z účetnictví." / "…žádné další položky."). Not remembered across a reload.
- Rows: a checkbox (44 px target, the whole row toggles), the name, the ID, the accounting number ("Účetnictví: 69-1134" under the ID on cards, a column from 768 px, "—" without one) and the sub-location path below the chosen location. From 768 px a table with a checkbox column, Název, ID, Účetnictví, Umístění. A text filter over the loaded rows is not required.
- Several items may share one accounting number (the pieces of one asset, §12 Q7); each is its own row, so the user picks which of the eight fridges get a label.
- **Quick add** ("Přidat další položky", placeholder "Hledat podle názvu nebo ID…") puts items from anywhere on the list. It uses the item search (name, ID, serial number, external ID; `GET /items/labels?q=&limit=20`):
  - The field sits above the list with its results directly below it (live search, 300 ms debounce, diacritics ignored). The result list is a listbox: ↑ ↓ and Enter work.
  - Items already in the list show "V seznamu" and cannot be added twice.
  - **One tap (or Enter on the highlighted row) adds the item and selects it.** The row shows "Přidáno ✓" for a moment, the field keeps focus and its text stays selected, so the next query replaces it without an extra tap, and the results stay open. It is built for adding 10–20 items in a row on a phone with the keyboard open: the results and the sticky bar stay usable.
  - Typing an ID that matches exactly and pressing Enter adds that item at once, with a one-line confirmation "Přidáno: Notebook Dell (INV-0042)" read out through a live region.
  - Added items sit at the top of the list in the group "Přidané ručně (3)" with a badge "Přidáno", checked; they can be unchecked or removed (×).
- *Proposed*: at most 1 000 labels per PDF. Above that the summary reads "Vybráno 1 000 z 1 240 – nejvýše 1 000 štítků" and "Pokračovat" is disabled; it is enabled only with 1 to 1 000 chosen.
- States: loading skeleton, an empty location (it explains the quick add), "Nic nenalezeno" for the quick add, error with retry, 0 chosen ("Pokračovat" disabled).

**Step 3 — Rozložení** ("Rozložení")

- *Decided* 2026-10-25: the step opens with the choice of **format**, two radio buttons (44 px): **"A4 tiskárna"** (sheets of stickers on A4 portrait, 210 × 297 mm, as below) and **"Štítkovač"** (a Bluetooth label printer, e.g. a Brother P-touch). No other sizes, presets or fonts. The choice, the grid and the label size are kept on the device (`localStorage`, `labels-layout`); the start position stays in `sessionStorage` (`labels-start`). Switching the format loses neither format's settings.
- **Štítkovač:** two steppers **Šířka (mm)** and **Výška (mm)**, 10 to 100, default 50 × 24 (a 24 mm tape; the height is the width of the tape, the width is the length of the label, hint "Výška je šířka pásky, šířka je délka štítku."). No grid, no start position, no page margin. The label (QR, ID, name) is laid out by the same rules as on a sheet, inner margin 3 mm. The preview shows one label in its real proportions with paging "Štítek 1 z 118" and the same full-screen view. The summary reads "118 štítků · každý na vlastní stránce PDF". The "too small" warning applies when the QR would be under 15 mm. The PDF has **one page per label, the page being the label** (`buildLabelsPdf` with `format: 'tape'`); the printer's own app prints it.
- The rest of this step is about the A4 sheet.
- Two steppers, **Sloupce** (1–6, default 3) and **Řádky** (1–16, default 8): − / +, or type a number.
- *Decided (2026-11)*: the page margins are four steppers, **Zleva / Shora / Zprava / Zdola (mm)**, whole millimetres 0 to 50, default 8 / 21 / 8 / 21 (the sticker sheets in use), kept on the device with the layout; there are no gaps between labels. A label is (210 − left − right) ÷ columns by (297 − top − bottom) ÷ rows, shown live: "Štítek 64,7 × 31,9 mm" for 3 × 8 with the defaults.
- **Začít od pozice** (*Decided* 2026-10-09, kept): a third number field with − and + beside Sloupce and Řádky on the same line (the same stepper, range 1 to columns × rows). The user sets the first free place of a partly used sheet; the earlier places are hatched as used in the preview. Positions count left to right, top to bottom, the default is 1, and it resets to 1 when columns or rows change so the position stays valid. Each item prints once.
- A preview of the whole first page, so the margin is visible, with the real label content scaled down, and "List 1 z 5" paging when there are more sheets.
- The summary "118 štítků · 5 listů · na posledním listu zůstanou 2 místa prázdná" (Czech plurals: 1 štítek, 3 štítky, 5 štítků; 1 list, 3 listy, 5 listů).
- A warning that blocks nothing when the QR's side would be under 15 mm: "Štítky jsou příliš malé, QR kód by se špatně četl."
- Desktop: the controls on the left, the preview on the right. Phone: the controls first, the preview below.

**Label** (black on white only)

- *Decided*: the QR code holds only the item's ID (`INV-0042`), not a URL, with error correction level Q. It sits on the left; its side is the label's height minus a 3 mm inner margin on each side, and the quiet zone is at least 4 modules.
- To its right the ID in bold on one line, at 11 pt shrinking to 8 pt (`INV-0042` fits at full size); under it the item's name in up to 2 lines with an ellipsis. No text below 8 pt.
- When the label is portrait-ish (width < 1.3 × height) the QR is on top and the text below it.
- Nothing else on the label: no logo, no other fields, no copies per item.

**Step 4 — Stažení** ("Stáhnout PDF")

- A summary card: the location, "118 štítků", "3 × 8 · A4", "5 listů", and the start position when it is not 1.
- The primary button "Stáhnout PDF". The file is `stitky-<location name>-<yyyy-mm-dd>.pdf` (*Decided* 2026-10-11: the name, with spaces as hyphens and characters a file name cannot hold dropped; the ID only when nothing is left of the name).
- Beside it, side by side at every width, "Vytisknout" (*Decided* 2026-10-11): the same PDF (made once, reused by both buttons) loaded into a hidden `blob:` frame whose print dialog is opened; on iOS, which cannot print a frame, it opens in a new tab. This needs `blob:` in the CSP `frame-src`.
- States: generating ("Připravuje se PDF…", the button disabled with a spinner), done (no message: the file has been saved or the print dialog opened, and "Vytvořit nové štítky" appears; the buttons stay and reuse the PDF), error ("PDF se nepodařilo vytvořit." with "Zkusit znovu").
- The tip "Tiskněte v měřítku 100 % (bez přizpůsobení stránce)."
- **Štítkovač** (*Decided* 2026-10-25): the card says "Štítkovač · 50 × 24 mm" and "Stran PDF" (the number of labels) instead of the sheet rows. On a phone (`(pointer: coarse)`) whose browser can share files (`navigator.canShare`) "Sdílet" takes the place of "Vytisknout": the system share sheet hands the PDF over as a file to the printer's app (Brother iPrint&Label); closing the sheet is not an error. Everywhere else "Vytisknout" stays. The tip is "PDF otevřete v aplikaci štítkovače (např. Brother iPrint&Label) a vytiskněte v měřítku 100 %." There is no direct Bluetooth printing (Web Bluetooth is missing on iOS and every make has its own protocol).
- "Vytvořit nové štítky" starts over and clears the selection. "Zpět" returns to step 3 without losing anything.

**Mobile menu** (*Proposed*)

- Below 1024 px the Home tab bar (which scrolled sideways) is gone. The Home top bar gets a hamburger button (44 × 44, `aria-label` "Menu") left of the logo. It opens a drawer (or a dropdown; the design decides) with the six sections, icon and name, the active one marked with `aria-current`. It closes on a choice, on Escape and on a tap outside, and the focus returns to the button.
- The panel's heading ("Položky (128)") already names the section. Other screens keep their top bar. The quick-scan icon (§9.4.11) stays beside the avatar.
- From 1024 px the existing side menu gets a sixth link, "Štítky".

**API** (new; no write endpoint, no table, no migration)

- `GET /items/labels?locationId=&q=&limit=` (min role Read) returns `{ items: [{ id, code, name, path, accountingId }], total }` (`accountingId`: the external ID `Účetnictví`, null without one, the smallest if an item has several) of **active** items, ordered by `code` with the numbers in it compared by value (INV-9 before INV-10). The wizard sorts the chosen rows the same way, so items added by hand fall in place, and the labels are printed in that order.
- `locationId` takes the whole subtree (the recursive query of `GET /locations/{id}/items`). `q` uses the item search; the quick add calls it without `locationId` and with `limit=20`. `limit` defaults to 1 000 and is at most 1 000; `total` counts everything that matches. The response is not paged.
- `path` is the item's location path from the top ("" = no location). A malformed `locationId` is 400 (`validation_error`); an unknown one is `not_found`, as for `GET /locations/{id}/items`.
- The Zod schema is in `@inventory/shared`; the route goes through `defineRoute({ minRole: 'read' })`.

### 9.5 Data model

| Table / column | Key columns | Rules |
| --- | --- | --- |
| `inventories` | location_id (root), status (`in_progress` / `finished` / `cancelled`), ended_at, ended_by, scope_source, note, committee | `scope_source` (rule 18, migration 0032): the external ID source every item of the list has, case ignored; null = every item; CHECK not blank. Started = `created_at` / `created_by`. `ended_*` are set exactly when the status isn't `in_progress` (CHECK). Versioned (finish, cancel, archive and restore send `version`; checks don't bump it). `archived_at`: an ended run can be archived and restored (CHECK: never while in progress); runs are never deleted. Partial index on `location_id` where `in_progress`. |
| `inventory_items` | inventory_id, item_id, kind (`expected` / `elsewhere` / `new`), location_id, registered_location_id, checked_at, checked_by, method (`scan` / `manual`), was_missing, moved_at, moved_by, outcome (`missing` / `skipped`) | One row per item per run, unique (inventory_id, item_id). The `expected` rows are inserted at the start (the snapshot). `location_id` is where the row belongs in the run: the item's location at the start, or the context location for a found or new item; a move changes it. `registered_location_id` is where a found-elsewhere item was registered (null = no location). `checked_*` and `method` are set together or all null. `outcome` is only for unchecked `expected` rows (CHECK): `missing` while a person has flagged the row (rule 17; a check clears it), `skipped` set at the finish for rows whose item was archived since, null otherwise. An unticked `elsewhere` or `new` row is kept with `checked_at` null and is hidden, so no DELETE grant is needed. `note` (rule 19, migration 0037): text, null = none, CHECK `inventory_items_note_valid` (not blank, at most 500 characters); any state of the row can have one. |
| `items.missing_since` | date, null | Null = not missing. Set at the finish, cleared by a check or by "Označit jako nalezenou". Partial index where not null, for the "Jen nezvěstné" filter. |

- Checks don't use `version`. They are conditional updates (`… WHERE checked_at IS NULL`), so two people checking the same item can't overwrite each other.
- Every write that needs the run in progress locks its `inventories` row first (`FOR SHARE`; finish and cancel use `FOR UPDATE`), so nothing is checked after the finish.
- **Overlap guard:** a start takes a transaction-level advisory lock, checks for runs in progress on the root's ancestors, the root and its descendants (`WITH RECURSIVE`), then inserts. A tree overlap can't be a plain constraint, and starts are rare.
- Both tables need grants for `app_runtime` (SELECT, INSERT, UPDATE) and an index on every FK column; the migration tests enforce both.

### 9.6 API

The endpoints are listed in §7. Scan answers (`POST /inventories/{id}/scans` with `{code, locationId?, method?}`) carry an `outcome`:

| outcome | Recorded | Extra fields |
| --- | --- | --- |
| `found` | the row is checked | `item`, `row`, `misplaced` (rule 7: the scanner was opened from a checklist of a location other than the one the item is registered in), `wasMissing` |
| `found_elsewhere` | a new `elsewhere` row, checked (an unticked one is checked again) | `item`, `row`, `wasMissing` |
| `already_checked` | nothing | `item`, `row` with who and when |
| `archived` | nothing | `item` |
| `out_of_scope` | nothing | `item`, `scopeSource` (rule 18: not on the list, no external ID of the run's scope) |
| `unknown_code` | nothing | — |

**Scope** (rule 18): `POST /inventories` takes an optional `scopeSource` (1–60 characters, trimmed; null or missing = every item), and every run answers it (`scopeSource`, null for none). `GET /inventories/preview?locationId=&scopeSource=` counts the items of that scope and always lists `sources`: `[{source, itemCount}]`, the external ID sources among the items a run without a scope would check, case folded, in Czech order. The rows of a run (`GET /inventories/{id}/items` and the answers of checks, flags and scans) carry the item's `externalIds` (`[{source, value}]`, by source and value, case ignored) and its `note` (rule 19; the export rows too).

`item` is `{id, code, name, path}`; `path` is where the item is registered now, from the top (empty = no location), which is the "Vedeno v: …" line. `misplaced` is only ever true when the request carried a `locationId` (the scanner was opened from a checklist); from the overview the context is the root and nothing is misplaced. `item.version`, for a move, comes with the move endpoint.

- The SPA checks the code's form (`humanCode`: A–Z, 0–9, `. _ -`, at most 30 characters, case ignored) before calling. Anything else is a foreign code and never reaches the API.
- New error codes: `inventory_overlap` (409), `inventory_closed` (409: the run is finished or cancelled), `location_outside_inventory` (422: a move or context location that is not the run's root or below it, archived locations included), `item_not_in_inventory` (422: uncheck or move of an item the run doesn't have). A context location that does not exist is `location_not_found` (422).

### 9.7 Technical notes

- **Camera:**
  - `getUserMedia` with the rear camera; it works only over HTTPS or on localhost.
  - Decoding: the `BarcodeDetector` API for QR where the browser has it (Chrome on Android), otherwise a small QR-only JavaScript decoder (iOS Safari has no `BarcodeDetector`). The decoder is loaded only by the scanner screen.
  - The decoder must run from a same-origin script: the CSP allows no `blob:` workers.
  - The torch is offered only when the camera track reports it. Vibration where `navigator.vibrate` exists (not on iOS).
  - Sound: Web Audio, one `AudioContext` for the app. Browsers keep it suspended until a user gesture, so it is woken by the tap on "Skenovat" and by the first touch or key on the scanner screen (a reload or deep link is silent until then). On iOS it follows the ring/silent switch. Every call is wrapped so a device with no audio or vibration still scans.
  - Verify in the installed PWA on an iPhone as well as in the browser.
- **QR on labels:** generated in the browser as a module matrix by a small library and drawn as vector. This one new dependency serves the labels; the scanner's decoder is the other.
- **Labels PDF** (*Proposed*): built in the browser (no server load; the data is already there) by a PDF library with an embedded Czech-capable font (Regular and Bold subsets, a sans such as Noto Sans or Roboto: the standard PDF fonts have no ě š č ř ž). The QR library, the PDF library and the font are loaded only when "Stáhnout PDF" is pressed (own chunk; roughly 100–150 KB per font weight). A pure function `buildLabelsPdf({ items, columns, rows, startPosition }) → Uint8Array` in `features/labels/` holds the layout and is unit-tested without a browser: the page count, the position of label n, the empty cells before `startPosition`.
- **iOS:** a blob download inside the installed PWA may open the PDF in the viewer instead of saving it. The button then opens the PDF in a new tab, where the share sheet is available. Verify on an iPhone.
- **Printing:** an office printer cannot print the outer 4–5 mm of the paper; the page margin (default 8 and 21 mm, editable) plus the 3 mm inner margin covers it. Pre-cut sticker sheets will not match the free grid exactly, so a test print on the chosen sheets is part of acceptance.
- **Live updates:** TanStack Query polling (`refetchInterval` 5 s on run screens, only while visible; the Inventura tab refreshes on focus). No WebSockets.
- **Config:** optional `ORG_NAME` and `ORG_ID_NUMBER` on the API, returned with a run's detail for the protocol header.
- **Item form:** `/items/new?locationId=&inventoryId=&code=`; `POST /items` takes an optional `inventoryId` (rule 9). After saving, it returns to the screen it was opened from, replacing the form in the history.

### 9.8 Build order

One PR per step, each with its tests (CLAUDE.md, Working agreement):

1. **Schema and repository:** the two tables, `items.missing_since`, grants and indexes.
2. **Service:** start (snapshot, overlap lock), scan, check, uncheck, move, finish, cancel, mark found, histories. Unit tests with fakes, plus DB tests for the overlap lock, the snapshot and concurrent checks.
3. **Routes:** shared Zod schemas and error codes, with route tests for every endpoint including 401/403/409.
4. **SPA, run basics:** the Inventura tab, start, overview and location checklist with hand checks and polling. With this, an inventory can be done on any device.
5. **SPA, finish:** finish, cancel and result; the Nezvěstná badge, filter and "Označit jako nalezenou"; item and location histories.
6. **SPA, scanner:** the scanner with all its sheets and camera states, then the quick scan.
7. **SPA, documents:** the protocol print view and the CSV export.
8. **SPA, labels** (one PR each; the wizard of §9.4.12 replaces the earlier selection-and-print design):
    1. API: `GET /items/labels` with the shared schema and integration tests (subtree, archived items excluded, `q`, `limit`, 401, 400 for a bad id, `total` above the limit).
    2. SPA: Labels as the sixth tab, the hamburger menu below 1024 px and the side-menu link (the tab body is a placeholder). Tests: the menu opens, shows six entries with the active one marked, Escape closes it, the focus returns to the button.
    3. SPA: `buildLabelsPdf`, the QR and PDF dependencies and the font, with the unit tests of §9.7.
    4. SPA: wizard steps 1–2 (location, items, quick add). Component tests: step validity (no continue with 0 chosen or no location), select all / none, the quick add keeps focus and adds once, a change of location asks first.
    5. SPA: steps 3–4 (layout, preview, start position, download). Component tests: the start position resets with the grid, plurals, the small-label warning.
    6. E2E and a test print on real sheets (E2E waits for a Playwright setup; the test print is the client's).

**Built so far** (2026-10-09), with what differs from the list above:

- **Steps 1–3 for the run itself:** the tables `inventories` and `inventory_items` (complete, all columns of §9.5), the `inventories` module with list, preview, start, detail and **cancel**, the shared schemas and the error codes `inventory_overlap` and `inventory_closed`. The rows of a run (`GET /inventories/{id}/items`) and the hand **check** and **uncheck** are built, with the error code `item_not_in_inventory`; move, finish, mark found and the histories are not. **Scans** are built (`POST /inventories/{id}/scans`, §9.6, with the error code `location_outside_inventory`) without a move; the scanner screen is not.
- **Step 4, part:** the Inventura tab (§9.4.1), the start screen (§9.4.2), the run overview (§9.4.3) and the location checklist (§9.4.4) with hand checks and polling.
- **Cancel came forward** from step 5 (decided with the first slice), so that a started run can always be ended. A cancelled run opens in the same read-only overview until the result screen (§9.4.7) is built.
- **Fixes of 2026-10-10** (client feedback on the first slices):
  - **A simple finish** (`POST /inventories/{id}/finish`, button on the overview): the run ends as *Dokončená*. The items flagged as missing (rule 17) are *Chybí*; the other unchecked items of the list stay not checked, and `skipped` is set for those archived since. The dialog says how many of each. There is no finish screen, note, committee or protocol yet (§9.4.6 stays the plan), and no `items.missing_since` / *Nezvěstná* status on the item.
  - **Flagging as missing** (2026-10-10, rule 17; `POST /inventories/{id}/items/{itemId}/mark-missing` and `/unmark-missing`, audit actions `mark_missing` and `unmark_missing`, migration 0024): the `missing` field of a row, the *Chybí* section and flag button on the checklist, the figure and "· N chybí" on the overview, "N nezkontrolováno" in the result line of the Inventura tab. A check takes the flag back in the same update. No change to the item, so no migration of `items`.
  - **Reopen** (`POST /inventories/{id}/reopen`, button on the overview, audit action `reopen`, migration 0023): a finished run, or a cancelled one (*Decided* 2026-10-10), goes back to *Probíhá*; `ended_*` are cleared and what the finish set on items archived since (`skipped`) is cleared; checks, flags and found or added rows stay. It is refused while another run is in progress on the location, above it or below it (`inventory_overlap`, serialised with the starts), for a run in progress (`inventory_in_progress`) and for an archived one, which is restored first (`archived`). It can then be finished again.
  - **Archive and restore of ended runs** (`POST /inventories/{id}/archive|restore`, `?archived=true` on the list, migration 0022; `inventory_in_progress` 409 for a run in progress). Both finished and cancelled runs can be archived; Restore is on the run's detail.
  - **Rule 9 is built:** `POST /items` takes `inventoryId` and answers `addedToInventory`; the checklist's "Přidat položku" opens `/items/new?locationId=&inventoryId=` and the form returns to the checklist. The scanner's "Přidat novou položku" from an unknown code (the `code` parameter) is still open.
  - **Numbers:** a location's `total` / `checked` count the list only, so the locations add up to the run's `expected` / `checked`; found and added items are `extra`, and what was flagged as missing is `missing`.
  - **`registeredElsewhere`** on a row: a found item whose location was since changed to the location it was found in is in place and shows as an ordinary check; its `kind` and the counts stay as recorded.
- **`items.missing_since`** is not added yet; it gets its own migration with the full finish step.
- **The audit action CHECK** allows `start`, `check`, `uncheck`, `mark_missing`, `unmark_missing`, `note` (rule 19), `add_items` (rule 20), `finish`, `cancel`, `reopen`, `archive` and `restore` (§9.3 rule 16); all of them are written now.
- **Step 6, part: the scanner screen** (§9.4.5) with its entry buttons: "Skenovat" in the bottom bar of the overview (the run as context) and of a checklist (that location as context), touch screens only; on a computer the overview says "Skenovat lze v telefonu.". Built with the camera states and all result sheets of the table in §9.4.5 except the buttons that need a move. Where it differs from or adds to the text above:
  - **No move yet:** "Nalezeno jinde" and the wrong-place "Nalezeno" show "Vedeno v: …" and only *Zavřít*; "Přesunout sem" / "Změnit" / "Ponechat" come with the move endpoint.
  - **"Zadat kód ručně" is left out** (it was *Proposed*, not drawn): the checklist ticks by hand, and "Kontrolovat ručně" in the camera states leads there. An item that is not on the list cannot be checked without its label until it is added.
  - **Which sheets close by themselves:** only a plain "Nalezeno", after about 2 s. "Byla nezvěstná" (shown when the answer says `wasMissing`; it cannot occur until `items.missing_since` exists), the wrong-place "Nalezeno", "Nalezeno jinde", "Již zkontrolováno", "Archivovaná položka", "Neznámý kód" and "Cizí kód" stay until the next scan, *Zavřít* or Escape. A scan that is not saved stays too and pauses reading until it is retried or closed.
  - **"Neznámý kód"** offers only "Skenovat dál"; "Přidat novou položku" waits for the item form's `code` parameter (`POST /items` with `inventoryId` exists since 2026-10-10).
  - **Repeated readings:** a code is ignored while it stays in view and for 3 s after it was last seen (every reading renews the window), not only for 3 s after it was first read.
  - **Counter:** from a checklist, that location's numbers; from the overview, the run's. It is the same figure as the bar of that screen (settled / everything listed, §9.4.3).
  - **Decoder:** the browser's `BarcodeDetector` where it reads QR codes, else jsQR (its own chunk, loaded only by the scanner; CSP unchanged). It reads the middle square of the picture scaled to 640 px, about 8 times a second.
  - **Not verified yet:** a real phone (the screen was driven in a desktop browser with a scripted camera), the installed PWA (no manifest yet), and an older iPhone's decoding speed.
- **The checklist of an ended run** is read-only.
- **`was_missing`** stays false until `items.missing_since` exists; the finish step must make a check clear that status (rule 12).
- **Progress** (*Decided* 2026-10-10, replacing "expected rows only"): the bar, its "Zkontrolováno 66 % položek (84/128)", the checklist's box and the scanner's counter are `checked + new + missing` over `checked + unchecked + new + missing`, where `unchecked` is the `expected` rows of items not archived that are neither checked nor flagged. It never passes 100 % and reads 100 % exactly when nothing is left unchecked. The API's `counts` are unchanged (`expected`, `checked`, `elsewhere`, `new`, `missing`); the SPA adds them up (`progressOf` in `inventory-summary.tsx`). A location row's "24 / 32 položek" stays the list only.
- **Colour:** the success green is `#197a37` on `#E6F4EA` (4.77:1); the design's `#1B7F3B` is 4.46:1, under WCAG AA for small text.
- **Step 8, labels** (2026-10-11): sub-steps 1–5 are built (the endpoint, the Štítky tab with the hamburger menu, the PDF builder, the four wizard steps); the test print of sub-step 6 is not. Where it differs from or adds to §9.4.12 and §9.7:
  - **Label text on narrow labels:** the ID shrinks from 11 pt to 8 pt on one line; if it still does not fit it breaks after its hyphens ("HALA-A-" / "2023016"), as a long code chosen by a user would, never cut or abbreviated. A word of the name wider than the line is cut with an ellipsis, not split. The name takes the lines that are left (none when there is no room). The name is 9 pt, or 8 pt when the ID had to shrink under 10 pt.
  - **One plan, two renderings:** the PDF and the preview of step 3 draw the same plan of each label (`planLabel`). The preview is an SVG of the whole page set in the same Roboto files (loaded as a `FontFace`), so its line breaks match the PDF's; the PDF measures with the embedded font itself.
  - **Fonts and size:** Roboto Regular and Bold (SIL OFL, about 160 KB each, subset into the PDF, which is about 25 KB for a sheet). The chunk with `pdf-lib` and the QR library is about 1.1 MB (500 KB gzip) and loads only when "Stáhnout PDF" is pressed; the CSP is unchanged (the fonts come from the app's own origin and the PDF is a `blob:` download).
  - **Rows of step 2** (2026-10-12): the list shows ten rows and a "Zobrazit další" button adds ten more ("Zobrazeno 10 z 37"); this replaces the fold, which hid the rows behind one tap. Checking, "Vybrat vše" and "Zrušit výběr" work on all rows, shown or not.
  - **More than 1 000 items:** step 2 loads the first 1 000 (`GET /items/labels` caps at 1 000), says so, and counts "z N" with the real total; the rest are reached by choosing a sub-location or by the quick add.
  - **Memory:** the choices of steps 1–2 are in `sessionStorage` (`labels-wizard`), the sheet of step 3 in `labels-layout`. After a download "Vytvořit nové štítky" clears the first and puts the start position back to 1 (columns and rows are kept).
  - **Label printer** (2026-10-25): the format choice, the tape preview (`TapePreview`, with `LabelGraphic` drawing a label for both previews), `buildLabelsPdf({ format: 'tape' })` and "Sdílet" are built. **Not verified:** printing the shared PDF from the Brother app on a real printer (does the app keep the page size 1:1 and print without scaling? does a 3 mm inner margin clear the tape?), and the share sheet in an installed iOS app.
  - **Not verified yet:** a test print on real sheets (do the default 8 / 21 mm page margins plus the 3 mm inner margin clear the printer, and do the labels land on the stickers?), the download in an installed iOS app (the new-tab fallback), and a phone camera reading the printed codes. A desktop browser run on 2026-10-11 against the real API (sign-in, choose a location, quick add, layout and preview, download of a valid PDF; the hamburger menu at 375 px) showed no problem.
- **Scope and external IDs** (2026-11-11, rule 18): built end to end. The start screen's "Co inventarizovat", `inventories.scope_source` (migration 0032), the scoped snapshot and preview with its `sources`, the `out_of_scope` scan answer and its sheet, the "Jen s ID …" badge, and the external IDs on the checklist rows with the search over them. **Not verified:** a run on the real data (how many items of each centre have `Účetnictví`, `Revize ILKO` or neither).
- **Note of an item in a run** (2026-12-13, rule 19): built end to end. `inventory_items.note` (migration 0037, which also adds the audit action `note`), `PUT /inventories/{id}/items/{itemId}/note`, `note` on every row and export row, the note button and dialog on the checklist, the column in the CSV, and the accountant's tool (`inventura-kontrola-nastroj`, outside git) which reads it and writes it into her column "Poznámka k inventuře". **Not verified:** use on a phone with a real run.
- **Adding new items to a run in progress** (2026-12-21, rule 20): built end to end. `POST /inventories/{id}/add-items`, `addableCount` on the run's detail, the audit action `add_items` (migration 0042) and the "Doplnit nové položky (N)" button with its question on the overview. **Not verified:** use on the real runs after the accountant's numbers of 30. 11. 2026 are entered.
- **No E2E tests yet:** the repository has no Playwright setup, so the additions below wait for it. The label flow is covered by component tests that go through the four steps (`labels-wizard`, `labels-layout-step`) and unit tests of the PDF.

**E2E additions:** start a run, tick items by hand, flag one as missing, finish (the flagged item becomes Nezvěstná, the other unchecked ones stay Nezkontrolováno), print a protocol; make labels (choose a location, deselect two items, quick-add one by ID, set 2 × 4, download the PDF and check the file). The scanner's decoder is faked in component tests; the camera isn't available in jsdom.

### 9.9 Later

- **Offline inventory:** scans kept in IndexedDB and sent when back online. Excluded now (rule 15); the snapshot model allows it later.
- **Labels for locations** and a shortcut from the item detail into the wizard with that item.
- **Native app:** reuses the same `/api/v1`. A Swift or KMP client is generated from the OpenAPI spec, and sign-in uses a bearer token instead of a cookie.

## 10. Iteration plan

Build the API first, with tests, then the SPA on top of finished modules. The UI design is complete, so the SPA can start as soon as the first API module is ready.

1. **Foundation:** answer the Open Questions, set up the GCP project and billing, monorepo, CI, Dockerfile, local environment.
   - Done when `/api/v1/health` runs on Cloud Run from CI.
2. **API:** schema and migrations, Better Auth and roles, then modules in this order: locations (tree, cycles, counts), items with external IDs and search, manufacturers and providers, photos, users; plus audit, OpenAPI, seed data taken from the UI design.
   - Done when every endpoint has an integration test covering roles and runs in production with backups.
3. **SPA:** scaffold with tokens from the UI design, login, Home, detail screens, forms, Users, screen states, PWA. Starts with locations once that API module is ready.
   - Done when the main-flow E2E tests pass on both mobile and desktop.
4. **Go-live:** import existing inventory data (if any), invite users, test a backup restore.
5. **Inventory and labels:** the steps in §9.8.
6. **Future versions:** service/warranty reminders, offline scanning. (Service history and viewing and restoring archived records are done.)

## 11. UI design summary

The finished design ([Evidence majetku — UI design](https://claude.ai/artifact/348Z5z5RWitYajoUzqSoDP)) is the source of truth for visuals. It has screens 1–9 for mobile and desktop, service-provider detail, service record detail and form (10, 11), users, states, a components/tokens overview for React, Tailwind and shadcn/ui, the app icon (16), and the inventory frames 17–27 (the label frames 21–23 are superseded by the wizard of §9.4.12, whose frames are still to be drawn).

| Token | Value |
| --- | --- |
| Accent color | `#2454C7` (adjustable in the design) |
| Neutral scale | gray from 50 `#F7F7F8` to 900 `#141417` |
| Status colors | overdue / expired warranty: `#B3261E` on `#FBEAE9`; due within 30 days: `#9A5B00` on `#FDF0DC`; found / finished (inventory): `#1B7F3B` on `#E6F4EA`; new (inventory): the accent on 14 % accent mixed into white |
| Font | system font stack (-apple-system, Segoe UI, Roboto) |
| Type scale | 20/600 screen title, 17/600 top bar, 15/600 names & buttons, 14/400 body, 13/700 uppercase section heading, 12/400 captions |
| Spacing | 4/8 px grid: 4, 8, 12, 16, 24, 32 |
| Radius | 6, 8, 12 px; badges as pills |
| Touch target | min. 44×44 px; button 44 px, small button 36 px |

**What the design added beyond the original brief:** sub-locations with breadcrumb navigation, external item IDs, the Site and Warehouse location types, a single-line address field, provider reordering (arrows in the design, dragging in the app), photos in the form instead of on the detail screen, and a "Pending" status for invited users.

**Inventory (frames 17–27):** Home with the Inventura tab as the fifth (17A mobile, 17 desktop; the sixth tab Štítky and the hamburger menu are not drawn), start (18), scanner and three result sheets (20), the run overview by location (24), the location checklist (25), the item's and the location's inventory history (26, 27), the "Inventura" sections on the item and location detail. The first label design (selection 21, print preview 22, printed A4 sheet 23) is replaced by the wizard of §9.4.12. The canvas replaced the brief's single grouped checklist with the overview (24) and per-location checklists (25), and dropped the variant with a top-bar icon (17B).

**Still to add to the design:**
- a Documents field (Google Drive link) in the item form
- role change and user deactivation
- creating/editing a manufacturer
- inventory, not drawn yet (§9.4):
  - finish summary and the cancel dialog
  - result of a finished or cancelled run
  - the protocol print layout
  - the overlap warning on the start screen
  - the scanner sheets Byla nezvěstná, Archivovaná položka, Neznámý kód, Cizí kód and Bez připojení, the camera-denied and no-camera states, and "Zadat kód ručně"
  - the Nezvěstná badge and "Označit jako nalezenou" on the item detail; the badge and "Jen nezvěstné" on the Items tab
  - the quick-scan icon in the Home top bar and side menu
  - the label wizard (§9.4.12): the Štítky tab and the hamburger menu on phones, steps 1–4 on mobile and desktop with their states, and the label itself in several sizes
- dark mode, if the client wants it

## 12. Open questions

Questions 1–7 change the design the most; the rest can be settled during development. Already decided: the React SPA + Node API stack in TypeScript, and a single-line address field per the UI design.

1. ~~**Login:** Does the company use Google Workspace, and does every user have a company Google account?~~ *Decided (2026-12-30):* yes, everyone has a company Google account; people sign in with Google, no passwords or password emails for them (§2).
2. **Username:** Is it fine for the login name to be the email address?
3. **Permissions:** May the Write role manage manufacturers, providers, and service order, and archive records — or only Admin?
4. **Record IDs:** Do you have existing inventory numbers (what format), or should the app generate them (LOC-001, INV-0001, SUP-001)? Can an ID change later? *Decided (2026-10)*: items are numbered INV-0001, INV-0002... with no centre or accounting number in the code; the accounting number is the external ID `Účetnictví` (`<centre>-<number>`).
5. **Starting data:** Is there an existing spreadsheet to import? Roughly how many locations, sub-locations, and items?
6. **Sub-locations:** Can an item be assigned to any level, or only the lowest one? Does a sub-location inherit its parent's address? ~~What should happen when archiving a location that still has sub-locations or items?~~ *Decided:* allowed, with a warning (see §4).
7. **External IDs:** Is free text in the Supplier field enough, or should it link to a registered service provider? ~~Must an external ID be unique?~~ *Decided:* unique per supplier — "Elektrikář: EL-4821" can exist only once across all items (archived included, case-insensitive); the same ID under another supplier is allowed. *Decided 2026-11-14:* except the accounting number (`Účetnictví`): the accountant keeps several pieces under one inventory number (8 fridges as `69-1134`), and each piece the company wants to count or label is an item of its own, so several items may carry the same accounting number (a piece is added by giving an item that number); no item has the same pair twice. The supplier-link part is still open.
8. ~~**Categories:** Should an item have a category (machine, equipment, IT…) with a list filter?~~ *Decided:* later, not in v1.
9. **Service:** ~~Are two dates enough, or do you want a full service history (date, provider, description, report)?~~ *Decided:* a history of records (date, title, who performed it and the responsible person as free text, description) on each item; the two item dates stay manual and are not derived from the records. *Decided:* a record can hold uploaded documents (§3.4). Still open: whether the next check date should be computed from an interval.
10. **Reminders:** Do you want email alerts or a dashboard of items with service or warranty coming due?
11. **Documents:** Is a Google Drive folder link enough, or should files be shown inside the app? The latter needs Drive API access and access to the company's Drive.
12. **Photos:** Roughly how many photos per item?
13. ~~**Offline:** Will users work without signal (warehouses, basements)?~~ *Decided:* inventory scanning is online only; a scan without a connection fails visibly (§9.3). An offline scanner stays a later option.
14. **Location moves:** Should the item detail show a history of location moves? The audit log will capture it either way.
15. **Budget & SLA:** Is `db-f1-micro` without an SLA enough, or should we go straight to a dedicated vCPU with an SLA?
16. **Operations:** Who will own the GCP project and billing, what domain (e.g. `majetek.firma.cz`), what address will invitations be sent from, and who maintains the app after launch?
17. **Design:** Do you have company colors and a logo, or does the accent stay `#2454C7`? Do you want dark mode?
18. **Inventory protocol:** the company name and IČO for the header (`ORG_NAME`, `ORG_ID_NUMBER`), and does the company's accountant accept the protocol's layout (§9.4.8) as the inventurní soupis?
19. **Label sheets:** which printer and which sticker sheets are in use? The grid is free (1–6 columns, 1–16 rows) and the page margins are set in step 3 (default 8 mm at the sides, 21 mm top and bottom); a test print on the chosen sheets decides whether they are right (§9.4.12). The label printer is a Bluetooth Brother P-touch with a 24 mm tape (default label 50 × 24 mm); which exact model and tapes are in use is still to be confirmed by a test print.

Decided for inventory on 2026-10-09 (§9): Nezvěstná is a status on the item; runs may not overlap; QR labels hold only the item's ID, not a URL, so the app's domain doesn't affect printed labels; a finished run has a printable protocol (with purchase prices and totals, a signature block, the company header and a note) and a CSV export; a quick scan opens an item; labels can start at any position of a partly used sheet, one per item; Inventory is the fifth Home tab.

2026-10-11: labels are made in a 4-step wizard on the Štítky tab (the sixth Home tab, a hamburger menu below 1024 px) and downloaded as an A4 PDF built in the browser; free columns × rows with a fixed 5 mm page margin and no gaps; "Začít od pozice" is kept; the Items-tab selection mode, the fixed 3 × 8 sheet and the browser print screen are dropped; the QR still holds only the item's ID.
