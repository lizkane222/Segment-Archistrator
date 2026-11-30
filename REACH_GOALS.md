# Reach Goals

Features that are **out of scope for now** but worth building in a later iteration. Each entry has a name, a one-paragraph description, and enough context (current state, approach, risks) to pick it up cold.

When a new idea comes up that we are deliberately not building yet, add it here rather than losing it.

## Index

- [Collaborative Diagram Editing](#collaborative-diagram-editing) — shared edit access, then true Live mode
- [Twilio & SendGrid Component Library](#twilio--sendgrid-component-library) — every Twilio and SendGrid product as a draggable component
- [Compact Diagram Export & Request Compression](#compact-diagram-export--request-compression) — minified JSON export, then gzip request bodies to shrink saves

---

## Collaborative Diagram Editing

**Summary:** Let several people edit the same diagram, first by taking turns safely, then simultaneously in a "Live mode" with presence and remote cursors.

**Status:** Not started. Evaluated 2026-11-25.

### Current state (why this is a reach goal)

- Diagrams can be **shared read-only** with a workspace: anyone holding a credential for that workspace can see the diagram (`DiagramQuerySet.visible_to` in `apps/diagrams/models.py`).
- Only the **owner can edit**. `DiagramDetailView.get_editable` in `apps/diagrams/views.py` returns 403 `not_your_diagram` ("This diagram was shared with you. Save a copy to make changes.").
- Templates can be shared company-wide (`shared_with_company`), also read-only.
- There is **no real-time infrastructure**: no WebSockets, Channels, Redis, Yjs, or presence. The app runs sync gunicorn workers (`Procfile`) on Elastic Beanstalk.
- Persistence is an explicit Save via REST PATCH/PUT. The whole React Flow document (`{nodes, edges, viewport}`) is stored as a single JSONB blob in `Diagram.graph`. With multiple editors, **last save silently overwrites the other**.

### Feature 1: Shared Editing (turn-taking)

**Description:** Let more than the owner edit a diagram, safely, without live sync. Teammates open the diagram, edit, and save. If someone else saved in between, the save is rejected and the user chooses how to resolve it.

**Estimate:** about 2–4 days.

**What it involves**
- **Editor permissions.** Add an "editors" relation (per-person) or a workspace-level "can edit" flag. Relax `get_editable` / `DiagramQuerySet.editable_by` accordingly. Keep the owner-only rule for delete and for changing sharing.
- **Optimistic concurrency.** Add a `version` integer (or reuse `updated_at`) to `Diagram`. The client sends the version it loaded. The server returns **409 Conflict** if it is stale.
- **Conflict UX.** On 409, offer "Reload latest", "Save as copy", or (later) a visual diff. Update `save` in `frontend/src/diagram/useDiagrams.js` and the saved-state fingerprint logic (`savedPrint`) to carry the version.
- **Tests.** Stale-version save rejected, editor allowed, non-editor still 403, owner-only delete preserved.

**Value:** Most of the "teams work on this together" benefit, at a small fraction of the cost and risk of Live mode.

### Feature 2: Live Mode (real-time co-editing)

**Description:** Multiple users edit the same diagram at the same time and see each other's changes as they happen, with presence indicators and remote cursors, like a shared whiteboard.

**Estimate:** about 3–6+ weeks to do well. Depends on Feature 1 (permissions and versioning).

**Sub-features**

1. **Real-Time Transport**
   - *What:* A persistent bidirectional connection between each browser and the server.
   - *Needs:* Move from WSGI to ASGI (Daphne or Uvicorn) with Django Channels, or run a separate sync service (for example y-websocket). Add a Redis channel layer to fan messages out across the two gunicorn workers and any scaled instances. Configure the load balancer and nginx (`.platform/nginx/`) for WebSocket upgrade, longer idle timeouts, and sticky or stateless routing. Update `Procfile`, the EB config, and `aws_hosting.md`.

2. **Merge / Sync Model** (pick one)
   - *Option A: Node-level last-writer-wins.* Broadcast small ops (move node, add/delete node or edge, patch node data). It maps naturally onto React Flow's change events. It is simpler, but concurrent edits to the *same* node can clobber each other, and ordering must be handled carefully.
   - *Option B: CRDT with Yjs (recommended if we do this).* Represent nodes and edges as Y.Maps. Concurrent edits merge deterministically, and offline and reconnect work well. The cost is restructuring how `useDiagrams.js` and canvas state own the graph, since the Yjs doc becomes the source of truth.
   - *Decision to make:* A is faster to ship. B is more robust and better for undo/redo and reconnects.

3. **Server-Side Sanitization of Live Ops**
   - *What:* Every live operation must pass through the same checks that REST saves get. `sanitize_graph` strips secret-shaped keys, non-http(s) URLs, and URL userinfo. Saves also stamp `workspace_id` and enforce `MAX_GRAPH_DEPTH`.
   - *Why it matters:* If the socket skips these, it becomes a bypass for credential leaks and `javascript:` URLs that run in a collaborator's origin. This is the main security risk of the feature.
   - *Needs:* The server (not the client) sanitizes or validates ops before persisting or rebroadcasting. With Yjs this means a server-side hook on document updates.

4. **Authentication and Authorization over the Socket**
   - *What:* The socket handshake must enforce the same rules as REST: `HasSession`, `visible_to`, and `editable_by`.
   - *Needs:* Cookie-based session or workspace-credential auth in the consumer. Per-diagram room access checks. Disconnect on revoked access. Read-only viewers can join but not send ops.

5. **Presence and Remote Cursors**
   - *What:* Avatars of who is in the diagram, plus live cursors and selection highlights per collaborator, each with a stable color and name.
   - *Needs:* An ephemeral channel (not persisted), throttled cursor updates, and cleanup on disconnect. The Yjs Awareness API covers this if Option B is chosen.

6. **Autosave and Persistence Strategy**
   - *What:* Reconcile live editing with today's explicit Save button. Decide between server-side periodic snapshots to `Diagram.graph` and keeping manual Save as a "checkpoint".
   - *Needs:* A snapshot job (debounced on idle or on last-user-leave). Sanitization on snapshot. Rethinking the "unsaved changes" indicator, which is based on `graphFingerprint`.

7. **Collaborative Undo/Redo**
   - *What:* Undo should reverse *your* changes, not a collaborator's.
   - *Needs:* Per-user undo stacks (Yjs `UndoManager` handles this). The existing command history under `frontend/src/commands/` will need to be reconciled.

8. **Reconnect and Conflict Handling**
   - *What:* Graceful behavior on dropped connections, such as a "reconnecting…" state, buffered local ops, and resync on return.
   - *Needs:* Straightforward with a CRDT. With Option A it needs explicit versioning and replay.

**Risks and open questions**
- Security: the sanitization bypass described above.
- Infrastructure: Elastic Beanstalk with WebSockets and Redis adds operating cost and complexity. Consider whether a managed realtime service is a better fit.
- Scale: a single large JSONB graph updated frequently may need chunked or incremental persistence.
- Product: who can join a Live session? Only listed editors, anyone in the workspace, or a link? Is there a maximum number of concurrent editors?

**Suggested sequencing:** Feature 1, then ship and gather feedback, then Feature 2. Within Feature 2, build transport, auth and sanitization first, then sync, then presence, then the autosave and undo polish.

---

## Twilio & SendGrid Component Library

**Summary:** Add the full set of Twilio and SendGrid products as components, so a diagram can show the whole customer-engagement stack (messaging, voice, email, verification, contact center) around Segment, not only Segment's own pipeline.

**Status:** Not started. Scoped 2026-11-26. The component lists below are from general product knowledge and have **not** been checked against Twilio's or SendGrid's current docs. Verify them as the first step.

### Current state (why this is a reach goal)

- Components are defined in three places that must agree: the server's `KINDS` and zone tables (`apps/segmentapi/topology.py`), the visual vocabulary (`KIND_STYLES` in `frontend/src/canvas/kinds.js`), and the palette tabs (`frontend/src/palette/`).
- Every existing kind is a Segment concept (source, destination, warehouse, space, and so on). Twilio and SendGrid appear in the app only as *Segment catalog entries* (a Twilio or SendGrid **destination**), never as products in their own right.
- The Components tab already supports two kinds of draggable item, **Segment components** and **Shapes**, so a third group fits the existing pattern.

### Proposed design

**1. New zones (the diagram's coloured regions)**

| Zone | Contains |
|---|---|
| Twilio Communications | Programmable channels and APIs |
| Twilio Engagement | Contact center and orchestration |
| SendGrid | Email sending, marketing and deliverability |

Each sits **outside Segment** by default, with edges to Segment sources and destinations to show where data flows in and out. Distinct border colours per zone, following the pattern in `kinds.js`.

**2. Twilio components (draft list, verify first)**

- *Messaging and channels:* Programmable SMS/MMS, WhatsApp, RCS, Messaging Services, Short Codes / Toll-Free / 10DLC numbers, Notify, Conversations, Chat
- *Voice and video:* Programmable Voice, SIP Trunking, Voice Intelligence, Voice Insights, Video, Elastic SIP
- *Identity and trust:* Verify, Lookup, Authy, Trust Hub / A2P registration
- *Engagement and orchestration:* Studio, Flex, TaskRouter, Sync, Functions & Assets, Event Streams, Proxy
- *Data:* Segment (already modelled; link to the existing kinds rather than duplicating)

**3. SendGrid components (draft list, verify first)**

- *Sending:* Email API (Web API / SMTP Relay), Dynamic Templates, Sender Authentication (domain and link branding), IP Pools / Dedicated IPs, Subusers
- *Receiving and events:* Inbound Parse, Event Webhook, Suppression Groups / Unsubscribe Groups, Bounces / Spam Reports lists
- *Marketing:* Marketing Campaigns (Contacts, Lists, Segments, Single Sends, Automations), Signup Forms
- *Quality:* Email Validation, Deliverability Insights, Email Activity, Stats

**4. How each component is built**

- A kind id (for example `twilio_verify`, `sendgrid_inbound_parse`), a label, a zone, and an icon, in `topology.py` and `kinds.js`.
- Brand-neutral icons from the existing icon set (`lucide`) to avoid shipping Twilio or SendGrid logos without permission. Logos can be added later if brand guidelines allow.
- A small, optional **data panel** per kind in the inspector (for example the Messaging Service SID, a Verify Service SID, or a SendGrid sender domain). No credentials are stored. The existing `sanitize_graph` already strips secret-shaped keys, and these fields must stay on the safe side of it.
- A new **"Twilio & SendGrid"** group in the palette, searchable and folded on load like the Workspace tab.

**5. Optional: read from the customer's real Twilio and SendGrid accounts**

This is a separate phase. It would need new credential types and clients, and it is a security-sensitive addition, because the app today holds only Segment credentials.

- *SendGrid:* an API key with read-only scopes can list verified senders, domains, templates, and suppression groups.
- *Twilio:* an Account SID with an API key can list phone numbers, Messaging Services, Verify Services, Studio flows, and Flex.
- Would follow the existing pattern (`apps/auth_workspace` for credentials, `apps/catalog/resources.py` with the read-through cache, `useWorkspaceResources` on the frontend) and the same "connected to selection" filter.

### Estimate

| Phase | Work | Time |
|---|---|---|
| 0 | Verify the component lists against current docs, decide zones, colours and naming | 1–2 days |
| 1 | Kinds, zones, styles and palette group; server and client tests; catalog docs | 1–1.5 weeks |
| 2 | Inspector data panels per kind, templates that use them, import/export round trip | 1 week |
| 3 | Live read from Twilio and SendGrid accounts (credentials, clients, caching, filters) | 3–4 weeks |

Phases 0–2 (static component library): **about 2.5–3.5 weeks**. Phase 3 adds **3–4 weeks** and is the only phase with a real security surface. Estimates assume one developer who knows the codebase.

### Risks and open questions

- **List drift:** both companies add and rename products often. Keep the list in one data file (not scattered through code) so updating it is a one-file change.
- **Naming and branding:** Twilio and SendGrid names and logos are trademarks. Use text labels and neutral icons unless brand use is approved.
- **Overlap with Segment:** Twilio Engage and Segment are the same product family now. Decide how to treat shared concepts (Engage audiences, Unify, Profiles) so they are not modelled twice.
- **Diagram meaning:** Segment diagrams show data flowing through a pipeline. Twilio products are mostly services, not pipeline stages. Decide whether edges mean "sends data to", "calls", or "is configured by", and whether a second edge style is needed.
- **Credentials (Phase 3 only):** storing Twilio auth tokens or SendGrid keys is a new risk. Prefer read-only, least-scope keys, encrypted at rest like the existing Segment tokens, never returned to the browser.
- **Rate limits:** each API has its own limits, so the per-source fan-out lesson from the Segment cache applies here too.

**Suggested sequencing:** Phase 0, then Phases 1–2 and ship. Treat Phase 3 as its own reach goal once there is demand for live account data.

---

## Compact Diagram Export & Request Compression

**Summary:** Make diagram files and save requests smaller, first with a minified JSON export, later with gzip-compressed request bodies.

**Status:** Not started. Raised 2026-11-30.

### Why

Saves are large (about 24 KB seen in practice), which trips the WAF's default 8 KB body-inspection limit. We also want to stay efficient as many users save many diagrams. The WAF rule override or a higher inspection limit is what unblocks saves today. The items below are follow-ups.

### Current state

- The file export in `frontend/src/diagram/diagramFile.js` uses `JSON.stringify(file, null, 2)`, which is pretty-printed.
- API requests in `frontend/src/services/api.js` use `JSON.stringify(body)`, which is already compact. Only the downloaded file carries the indentation whitespace.
- `Diagram.graph` is a JSONB column, so Postgres stores it in its own binary form and TOAST-compresses large values transparently.

### Feature 1: Minified JSON Export

**Description:** Offer a compact export (no indentation) alongside, or instead of, the pretty-printed file.

- **Compatibility:** Safe. `JSON.parse` and `json.loads` ignore whitespace, so a minified file loads through the existing upload path exactly like the current one. Add a test that round-trips a minified file through the loader (see `roundTrip.test.js`).
- **Expected saving:** roughly 15–30% on deeply nested data. A 24 KB payload would drop to about 17–20 KB, which is **still above the 8 KB WAF default**, so this does not fix the WAF block by itself.
- **Open question:** make compact the default, or add an "Export (compact)" option? Pretty-printing is friendlier for diffing in git.

### Feature 2: Gzip Request Compression

**Description:** Compress save and upload request bodies in transit.

- **Expected saving:** JSON usually compresses 70–85% or more. That would also get saves under the WAF threshold and cut bandwidth on every save.
- **Client:** browsers do not gzip POST bodies on their own. Compress explicitly (for example `CompressionStream('gzip')`) in `api.js` and send `Content-Encoding: gzip`.
- **Server:** Django does not decompress request bodies. Add middleware that inflates them before DRF parses them.
  - Cap the **decompressed** size to guard against zip bombs, and keep the existing graph depth and sanitization checks (`sanitize_graph`, `MAX_GRAPH_DEPTH`) running on the inflated data.
  - Check that the WAF and load balancer pass `Content-Encoding: gzip` through. A WAF may inspect only the compressed bytes, which could change how its rules behave.
- **Effort:** moderate. It touches the client, middleware, infrastructure and tests.

### Storage note

Minifying will not shrink database storage much. Postgres TOAST already compresses values over about 2 KB, and compression absorbs most whitespace redundancy. The benefit is network transfer on each save and load, not disk. Revisit storage only if rows grow large. Options then would be dropping default-valued fields from the stored graph or storing a compressed blob.

**Suggested sequencing:** fix the WAF rule now so saves work. Add Feature 1 as a cheap win. Do Feature 2 when diagram size or user count makes bandwidth a real cost.
