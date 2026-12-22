# Changelog

## 0.14.0

- Add native page API history batches (up to 200) for the open authorized conversation; no token or cookie extraction. Each automatic API export starts at offset zero and exports only fresh API rows.
- Validate count, peer, unique identities, overlapping pages and final head; date and recent-count boundaries, bounded retries and cancel/pause. Fall back to the existing DOM collector on unsupported or inconsistent API responses.
- Report method, fallback reason, API count and fetched count in diagnostics; show batch progress. Include forwarded/reply media and direct MP4 URLs where provided.
- Retain all period controls, cache reset, local ZIP/VKT, incremental export and other modules.
- Add synthetic pagination, drift, date, schema, cancellation and nested-media tests. Document source/license review and live VK verification limits.

## 0.13.4

### Added

- Visible per-dialog reset button in both on-page panel and toolbar popup. Confirm before removing the local collection and incremental checkpoint; VK messages and downloaded archives remain untouched.
- A reset clears memory and disk cache, freezes passive collection until a fresh automatic collection is started, preserves date selection, and re-scans currently rendered message rows.
- Generation-specific session and checkpoint keys isolate stale writes and restore requests; other open tabs with the new version receive reset notifications. Legacy keys remain readable until the first reset.
- Global saved-collection reset also invalidates generations instead of just deleting keys. Added per-peer isolation, late cross-tab save, zero-state and popup reset tests.

## 0.13.3

### Fixed

- Request Chrome unlimitedStorage to remove the standard local-storage quota for large dialog sessions. Preserve existing collectors and keys; no new host permissions.
- Serialize and coalesce local session writes per conversation and merge with persisted records before saving. Save at most every five seconds during ordinary collection, flush on peer change/completion, and back off after storage errors. Keep in-memory data exportable when cache persistence fails.
- Detect invalidated extension contexts; stop stale runtime, observers, network hooks, collection and media requests without repeated storage errors. Offer reload notice; refreshing all VK tabs is still required after updating.
- Report cache/restore/checkpoint failures in the UI and diagnostics, avoid reading all saved sessions when resetting on current Chrome, preserve successful ZIP result when a checkpoint cannot be saved.
- Added quota, large-cache, queued-write, migration, collector and context-cleanup regression tests.

## 0.13.2

### Fixed

- History traversal no longer treats a stable top scroll position as proof of the beginning. It prefers scroll containers with rendered message rows, waits for active history loads, re-arms lazy loading up to three times per stalled boundary, and reports incomplete history if older messages remain unavailable. Newest/oldest progress, retry count and oldest visible date are included in diagnostics.
- Added regression tests for history initially stopping in September, eventual older-page loading, persistent stalls and pending requests.
- Expanded VK date extraction from DOM day headings, explicit relative labels, timestamp aliases and wrapped JSON; re-scan recycled React rows and reconcile CMID/global message IDs. Recover calendar day only when dated neighbors in the same peer bracket a CMID with the same day. Never invent clock times.
- Added an opt-in separate JSON/TXT export of undated messages (may be outside the chosen interval); date precision and source are retained.
- Disabled media downloading is reported as links, not errors. Large unverified CMID gaps no longer count as confirmed missing history or advance the incremental checkpoint.
- Added content-free date diagnostics and archive schema 7.

## 0.13.1

### Fixed

- The export period selector is always visible directly in the VK conversation panel. Removed the hidden wizard and renamed the primary download action.
- Custom date fields are editable immediately when the corresponding option is selected. The panel controls are isolated in Shadow DOM to prevent VK CSS from hiding or restyling the form.
- Added the same period selector and a direct ZIP/VKT start/stop control in the toolbar popup, with an explicit active-dialog status and refresh guidance.
- Both entry points share period validation and the same export lock; a stale popup cannot start export in a different dialog.
- Added UI control and popup-to-content routing tests.

## 0.13.0

### Added

- Presets: today, yesterday, last 7/30/90 calendar days, this/previous month, this year, and a custom date interval with either boundary optional.
- One-click export automatically collects history from the newest available messages through the selected period or the beginning of the conversation; separate manual collection is no longer required.
- Explicit cached-only and incremental modes; ZIP filename includes selected period.
- Requested and actual date coverage, unknown-date exclusions, collection termination and UI-derived newest/start status in archive manifest (schema 6) and diagnostics. Empty date ranges still produce an archive with a report.
- Dependency-free tests for period boundaries, virtualized history traversal, selection, media filtering and ZIP SHA-256 integrity.

### Fixed

- Date inputs include the whole final day using local calendar boundaries (including DST), and stale date fields do not affect whole-history exports.
- Upward collection moves by overlapping viewports instead of jumping to the top, and stops on a date only when the visible window crosses it; cached old messages cannot trigger premature termination.
- Bare HH:MM DOM labels no longer receive today’s date. Legacy cached DOM dates must be re-observed, and network updates recover known timestamps. Nested replies/forwarded messages are not emitted as independent history rows.
- Partial/date-limited exports do not advance the incremental checkpoint. A changed chat cancels collection.


## 0.12.0

### Added

- Explicit export periods: entire collected history, starting from a date, up to a date, between two dates, or the last N messages.
- Automatic initial date bounds based on the collected conversation.
- Live message, attachment and unique-file counts for the selected period.

### Fixed

- Export preview and archive generation now share one range-filter implementation, preventing them from producing different message sets.
- Invalid, reversed and empty date ranges block export with a clear explanation.

## 0.11.0

### Added

- Replies, forwarded messages, reactions and service-message metadata from VK network responses.
- Reply and forwarded-message context plus reaction counters in the offline viewer.
- `failed-media.json` with every unavailable attachment URL and failure reason.
- `diagnostics.json` with DOM/network source counts, contextual-message counts and media results.

### Changed

- React message extraction retains attachments and contextual fields instead of replacing attachments with an empty list.
- Search in `viewer.html` includes reply and forwarded-message text.
- Archive manifest schema advanced to version 5.

## 0.10.0

### Added

- Visible retry and failed-media counters during export.
- Final export report with message count, downloaded and failed media, archive size and elapsed time.
- Separate raw attachment and unique downloadable-file counts in the export wizard.

### Changed

- Removed the persistent 500 MB media cache and its popup controls.
- Media bytes now exist only in short-lived memory while the current file is transferred to the archive.
- Removed the no-longer-required `unlimitedStorage` permission.

## 0.9.1

### Fixed

- Reaching the visual beginning of a VK conversation now completes collection even when the minimum available CMID is greater than 1.
- Large CMID gaps are classified as unavailable after the history start is reached instead of producing an endless incomplete-history warning.
- Completed collection state survives page reloads and is recorded explicitly in `archive.json` schema version 3.

## 0.9.0

### Added

- Persistent extension media cache with a 500 MB limit and least-recently-used eviction.
- Cache hit counters in live export progress and `archive.json`.
- Media cache size, file count and clear action in the popup.

### Changed

- Repeated exports reuse cached VK CDN responses instead of downloading identical URLs again.
- Cache entries retain content type and are still subject to the existing per-file and archive limits.

## 0.8.0

### Added

- Compact CMID range analysis with collected segments and coverage percentage.
- Separate short missing ranges from large, probably uncollected history ranges.
- Incomplete-history warning in the export wizard.

### Changed

- `archive.json` schema version 2 stores compact ranges instead of thousands of individual missing CMIDs.
- Dialog panel now reports probable uncollected history separately from individual gaps.
- CMID analysis runs in linear time over collected IDs and no longer iterates across every absent number.

## 0.7.0

### Added

- Attachment filters for photos, stickers, voice messages, audio, documents and video in `viewer.html`.
- Fullscreen image lightbox for local and linked photos.
- Native audio and video players with lazy media loading.
- Document cards that distinguish local files from external links.
- Search across message text, authors, attachment names and URLs.

### Changed

- Viewer summary now reports both visible messages and attachment count.
- CMID navigation clears attachment filters before locating a message.

## 0.6.1

### Fixed

- Range-specific export wizard fields now hide correctly instead of being forced visible by label styles.

## 0.6.0

### Added

- Export wizard shown before ZIP/VKT generation.
- Full-history, last-N-messages and date-range export modes.
- Preflight summary with selected message count, attachment count and text size.
- Per-export media download and encryption choices without changing global defaults.

### Changed

- Clicking ZIP/VKT now opens a confirmation step instead of immediately starting a potentially large export.

## 0.5.3

### Added

- Independent `downloadMedia` option for fast dialog exports.
- Link-only mode keeps attachment metadata and original URLs without downloading binary files.

### Changed

- Popup now distinguishes preserving attachment links from downloading media into the offline archive.
- `archive.json` explicitly marks exports where media downloading was skipped by user choice.

## 0.5.2

### Added

- Cancel button for an active dialog export.
- Abort propagation from the dialog panel through the exporter to the background CDN request.

### Changed

- Cancelled exports stop the media queue, release cached chunks and never download a partial archive.
- The panel reports cancellation and becomes ready for a clean retry.

## 0.5.1

### Added

- Live export stages for preparation, media downloads, ZIP creation, encryption and browser download.
- Attachment progress with processed count, downloaded count and current archive size.

### Fixed

- The export action is locked until completion, preventing repeated clicks from downloading duplicate archives.
- A second defensive lock prevents concurrent exports even if the UI state changes while VK updates the page.

## 0.5.0

### Added

- Structured photo, document, audio, voice-message, video and sticker attachment metadata.
- Maximum-size photo and sticker selection.
- Human-readable media filenames linked to source CMIDs.
- Up to three download attempts for temporarily unavailable media.
- Attachment types, names, CMIDs, MIME types and failure reasons in `archive.json`.

### Changed

- `dialog.json` now includes `conversation_message_id` for every message.
- Unsupported or protected attachments remain available as original links instead of silently disappearing.

## 0.4.2

### Fixed

- Dialog settings now save immediately when a checkbox changes.
- The dialog export button now displays `VKT` when encrypted export is active and `ZIP` otherwise.
- Encryption state changes are reflected on an open VK page without reloading the extension.
- Password prompts and decryptor instructions now explain that the user creates the password and VK Toolkit cannot recover it.

## 0.4.1

### Added

- Persistent dialog collection sessions per peer.
- Automatic collection recovery after a VK page reload.
- CMID coverage progress indicator.
- Export date in archive filenames.

### Changed

- Resetting dialog history now also removes saved collection sessions.

## 0.4.0

### Added

- Password-protected `.vkt` archives using AES-256-GCM and PBKDF2-SHA-256.
- Local decryptor page that restores the original ZIP without uploading data.

### Security

- Passwords are requested at export time, kept only in memory and never written to extension storage.
- Authenticated encryption detects an incorrect password and any encrypted archive corruption.

## 0.3.1

### Added

- Offline `verify.html` for checking extracted files against SHA-256 and byte sizes.
- Explicit media byte totals and a 200 MB aggregate safety limit.

### Changed

- Large media archives now skip files beyond the safety limit and document every omission in `archive.json`.

## 0.3.0

### Added

- Dialog title and `peer_id` preview in the collection panel.
- Human-readable CMID completeness status before export.

### Changed

- Disable ZIP export until at least one message has been collected.

### Archive

- Added local `viewer.html` with search, author filter, CMID navigation and themes.
- Added `analytics.json` with activity, author, attachment and word statistics.
- Added incremental export state stored in `chrome.storage.local`.
- Added author anonymization and attachment exclusion controls.
- Added background media downloads with chunking and a 30 MB per-file limit.

## 0.2.4

### Added

- `archive.json` with export metadata, source counts and explicit missing CMIDs.
- SHA-256 checksums and byte sizes for every exported document and downloaded media file.
- Human-readable ZIP filenames containing the dialog title and `peer_id`.

### Changed

- Describe CMID gaps as potentially deleted or service messages instead of assuming data loss.

## 0.2.3

### Fixed

- Parse messages rendered by the current `ConvoHistory` VK interface.
- Collect author, text and visible date when VK omits message IDs from DOM attributes.
- Extract CMID-capable message objects from React page data as a best-effort source.
- Skip VK navigation links when downloading media to avoid CORS redirects during ZIP export.
- Merge DOM fallback records into their network/CMID versions instead of counting messages twice.

## 0.2.2

### Fixed

- Filter network messages by the active `peer_id` so CMIDs from different dialogs cannot mix.
- Reset collected messages when navigating to another dialog.
- Detect scrollable history containers used by current VK layouts.
- Log the selected history container for easier selector diagnostics.

## 0.2.1

### Added

- Working module manager
- Dialog exporter migration
- Debug overlay
- Photo tools
- UI tweaks and custom CSS
- Persistent popup settings

### Changed

- Fixed the content-script entry point for native ES modules.
- Updated documentation and extension metadata.

## 0.2.0

### Changed

- Migrated project layout to a modular architecture.
- Updated manifest for the `src`-based structure.
- Added popup foundation.

## 0.1.0

- Initial VK Toolkit release.

