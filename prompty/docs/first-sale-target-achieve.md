# PROMPTY — FIRST GLOBAL SALE TARGET & EXECUTION ROADMAP

## Document Control

| Field | Value |
|---|---|
| Product | Prompty |
| Product version at planning baseline | v2.0.5 |
| Document purpose | First global commercial sale execution plan |
| Commercial target | First successful $10 USD customer sale |
| Planning baseline | `f2514bbc7f8322d086aaf3a64c18b964f762498c` |
| Repository | `bazistudio/ai-prompt-library-desktop` |
| Current planning branch | `feature/sale-possible-maximum-active` |
| Document status | Approved roadmap for planning |
| Implementation authorization | Not yet granted |
| Roadmap structure | Seven stages: 0–6 |

---

## 1. Commercial Vision

Prompty's objective is to become a dependable desktop prompt-management product that can be sold internationally.

The first commercial target is a genuine $10 USD purchase by a customer who is not acting as a developer or tester.

The customer journey must be straightforward:

1. Discover Prompty.
2. Understand its actual features.
3. Purchase a lifetime license.
4. Receive a license and installation instructions.
5. Install Prompty on Windows.
6. Activate one computer.
7. Continue using the application offline after activation.
8. Create, edit, organize and protect prompts.
9. Use the Chrome extension integration.
10. Receive reliable application updates.
11. Obtain support when required.

The first sale is not successful merely because a payment is received. The entire customer journey must work reliably.

---

## 2. Locked Commercial Requirements

These requirements were explicitly confirmed by the product owner on 2026-12-29.

| Requirement | Locked decision |
|---|---|
| Price | $10 USD |
| Payment model | One-time lifetime license |
| Device activation | One active computer per license |
| Offline usage | Offline verification after successful activation |
| Purchaser/license database | Google Firestore |
| Product | Prompty desktop application |
| Automatic updates | Required |
| Global market | Required |
| Payment provider | Not yet finalized |
| Licensing backend | Google Cloud Run is the proposed architecture |
| Signing | Google Cloud KMS is the proposed signing option |

Important:

- Do not assume Gumroad has been permanently selected.
- Do not assume Cloud Run or KMS have already been provisioned.
- Do not promise unlimited cloud infrastructure or services without defining operational terms.
- Lifetime license means lifetime product usage under published license terms; it does not automatically mean unlimited future cloud services.

---

## 3. Audit Baseline

### 3.1 Original commercial readiness audit

- **Operation:** `PROMPTY-FIRST-GLOBAL-SALE-READINESS-AUDIT-01`
- **Decision:** `NO-GO`

Major findings:

- Invalid embedded public verification key.
- No complete license issuance backend.
- No server-side payment verification.
- No Firestore licensing implementation.
- No server-side one-device activation enforcement.
- Unsaved drafts held in memory.
- Unsafe Markdown-to-HTML conversion.
- Missing browser selected-text capture workflow.
- Missing live Chrome acceptance.
- Missing commercial policies and customer documentation.
- Misleading SQLite marketing statements.
- Incomplete automated test and release gates.

### 3.2 Independent source-code audit

- **Operation:** `PROMPTY-INDEPENDENT-SALEABILITY-AUDIT-02`
- **Decision:** `NO-GO`

Consolidated findings:

- **F-01 — Invalid license public key (P0):** `src/services/licensing/licenseVerifier.ts` — The embedded key fails cryptographic key loading. A production public verification key must be established and tested.
- **F-02 — Missing complete commercial licensing service (P0):** The existing local verification flow does not provide purchase verification, license issuance, server-side activation, device-seat enforcement, deactivation or recovery.
- **F-03 — Desktop storage architecture mismatch (P1):** The Tauri application uses browser `localStorage` for active prompt persistence, with optional Markdown export. SQLite code exists in the repository but is not established as the authoritative packaged desktop database.
- **F-04 — Backup and restore incomplete (P1):** Backup UI depends on server routes not established in the packaged Tauri runtime. Restore is unfinished. A complete native desktop backup and restore workflow is required.
- **F-05 — AI API architecture mismatch (P1):** AI services call Next.js API routes that are not established as available in the packaged static Tauri application.
- **F-06 — Rich editor HTML injection (P1):** `RichMarkdownEditor.tsx` contains unsafe interpolation of user-controlled Markdown content into HTML strings.
- **F-07 — Memory-only unsaved drafts (P1):** `promptDraftStore.ts` does not establish durable draft persistence. Automatic updater restart can lose unsaved work.
- **F-08 — Plaintext local application credentials (P1):** The application lock fallback stores password/PIN values in `localStorage`, and some fallback hash/recovery mechanisms are not cryptographically suitable.
- **F-09 — AI API credentials in localStorage (P2):** Provider credentials require secure native storage.
- **F-10 — Incomplete extension capture workflow (P1):** The Rust desktop capture receiver exists, but the extension-side POST client and complete browser capture UI are missing.
- **F-11 — Missing commercial policies and support documentation (P1):** Privacy, Terms, Refund, Support and installation/activation documents are required.
- **F-12 — Missing automated release test gates (P2):** The release workflow does not enforce a comprehensive frontend, Rust, licensing, editor and extension test suite before publication.
- **F-13 — Version and branding inconsistencies (P2):** Marketing configuration includes stale version information and inconsistent product naming.
- **F-14 — Windows installer signing unverified (P2):** The release artifact's actual signing status and SmartScreen experience require verification.

These findings are the planning baseline. Every future implementation must independently verify that a finding still exists before changing code. Do not treat historical audit claims as proof of current implementation state.

---

## 4. Seven-Stage Execution Roadmap

### STAGE 0 — Commercial Readiness Discovery Audit

- **Status:** COMPLETE

Deliverables:

- Original commercial readiness audit.
- Independent source-code audit.
- Consolidated risk register.
- Updated roadmap.
- First-sale acceptance criteria.

Acceptance:

- Major commercial blockers identified.
- Evidence and assumptions separated.
- Seven-stage roadmap approved.
- No implementation falsely reported as completed.

### STAGE 1 — License Generation & Activation

**Objective:** Build a complete, secure and recoverable commercial licensing system.

Work packages:

- **1A — Architecture specification:** Define license lifecycle, certificate payload and schema, purchase-to-license issuance workflow, payment-provider comparison, Pakistan seller eligibility and payout arrangements, API contracts, privacy and security threat model, offline certificate validity and revocation policy, device replacement policy, and KMS key lifecycle.
- **1B — Google Cloud architecture:** Isolated production project (proposed name `prompty-prod`), Cloud Run licensing API, Firestore Native Mode, Cloud KMS asymmetric ECDSA P-256 signing, appropriate IAM and service identities, monitoring and audit logging.
- **1C — License issuance:** Verify genuine payment server-side, implement idempotent payment webhook handling, issue unique license identifiers, store license records safely, deliver license to verified purchaser email, handle refunds, disputes and chargebacks.
- **1D — Activation and device binding:** Implement native Rust device identifier (practical one-device activation mechanism with explicit limitations), hash and protect device identity data, enforce one active device transactionally, implement activation idempotency, prevent concurrent second-device activation, handle KMS signing failures safely, handle lost activation responses.
- **1E — Offline verification:** Export public SPKI key, embed production public key in desktop verifier, convert KMS DER signatures into the required 64-byte P1363 format, verify ECDSA P-256 signatures using Web Crypto, enforce device binding, reject tampered certificates, add automated public-key fingerprint verification.
- **1F — Customer recovery:** Device deactivation, replacement computer activation, verified purchaser recovery, refund/revocation policy, audit history.

Acceptance:

- Genuine test purchase results in one valid license.
- License certificate verifies offline.
- Second simultaneous device activation is rejected.
- Deactivation and replacement follow published policy.
- Payment and activation retries are safe.
- No private signing key exists in the desktop or extension repository.
- Automated tests cover success and failure paths.

### STAGE 2 — Prompty Desktop Core Quality, Data Reliability & Security

**Objective:** Make the packaged desktop application dependable before selling it.

Work packages:

- **2A — Desktop architecture:** Identify the actual packaged Tauri runtime, decide the authoritative local storage architecture, distinguish active desktop code from dormant Next.js/server scaffold code, resolve unavailable API dependencies, verify all advertised features in a packaged application.
- **2B — Persistence, backup and recovery:** Establish reliable prompt persistence, preserve categories, projects, tags, versions and required settings, implement native backup and restore, verify restored data on a fresh installation, define backup format and compatibility policy, correct SQLite marketing statements unless SQLite is actually implemented and verified.
- **2C — Editor security:** Escape untrusted HTML, sanitize URL schemes, prevent HTML/script injection, test imported and pasted Markdown, test Unicode, Arabic, Urdu, RTL/LTR and large prompts, replace inappropriate Electron fallbacks with Tauri-supported functionality, add editor regression tests.
- **2D — Draft persistence:** Persist drafts beyond JavaScript module memory, recover drafts after crash and restart, handle interrupted editing sessions, prevent automatic updates from losing user work.
- **2E — Local security:** Remove plaintext password/PIN storage, replace dummy hash mechanisms, implement secure recovery-key generation, protect sensitive local credentials, use Windows Credential Manager or another approved native secure-storage mechanism for AI provider credentials, document actual limitations of local application locking.
- **2F — AI functionality:** Select a supported desktop AI architecture, implement functional provider connectivity, verify Gemini integration and other advertised providers, implement working generation and enhancement, secure provider credentials, document online requirements and offline limitations.

Acceptance:

- Packaged desktop features work without relying on unavailable development server routes.
- Prompts survive restart.
- Backup and restore work.
- Editor passes security tests.
- Drafts recover after crash.
- Sensitive credentials are not stored in plaintext.
- Advertised AI features work as documented.

### STAGE 3 — Chrome Extension Integration

**Objective:** Complete the secure browser-to-desktop prompt workflow.

Work packages:

- Finish extension POST bridge client.
- Implement selected-text capture UI.
- Implement save-to-Prompty workflow.
- Verify desktop acknowledgement.
- Preserve selected-text-only capture.
- Preserve authenticated localhost bridge.
- Verify token isolation.
- Verify exact Origin validation.
- Verify bridge behavior after desktop restart.
- Verify lock, revoke and pairing behavior.
- Complete live acceptance on ChatGPT, Claude and Gemini.
- Prepare Chrome Web Store distribution.
- Document installation and pairing.

Acceptance:

- User selects text in supported browser environments and deliberately sends selected text to Prompty.
- Prompt is saved correctly.
- No unintended browsing or page-wide capture occurs.
- Bridge authentication and failure behavior are verified.
- Chrome distribution is ready.

### STAGE 4 — Automatic Update Reliability

**Objective:** Ensure application updates do not compromise customer data or application security.

*Dependency:* Requires Stage 2D durable draft persistence foundation before restart behavior is finalized.

Work packages:

- Preserve centralized `UpdaterProvider` architecture.
- Add durable draft awareness.
- Introduce Restart Now / Later behavior; never silently restart while unsaved work is at risk.
- Test draft persistence through update.
- Verify updater signature validation.
- Test interrupted downloads, failed installations and relaunch recovery.
- Add CI test gates (frontend, Rust, licensing, editor, extension) and require CI success before publishing releases.

Acceptance:

- Update detects new version, verifies signature and downloads safely.
- Customer is warned before a restart that could interrupt work.
- Drafts and prompt data survive.
- Failed update recovers safely.
- CI prevents publication when required tests fail.

### STAGE 5 — Commercial Release & Global Sales Readiness

**Objective:** Prepare the complete customer-facing product and sales operation.

Work packages:

- Finalize payment provider and verify seller-country payout eligibility.
- Publish actual $10 lifetime checkout and connect verified payment to license issuance.
- Verify license email delivery.
- Publish Privacy Policy, Terms of Service, Refund Policy, support contact, installation guide, activation guide and device-replacement instructions.
- Correct marketing claims and align Prompty branding and version information.
- Verify installer signing and document Windows SmartScreen experience.
- Verify downloads and installation on a clean Windows machine and verify customer support workflow.

Acceptance:

- A customer can purchase and receive the product without developer assistance.
- Policies and product claims are accurate.
- License delivery is reliable.
- Support and recovery processes exist.
- Clean installation succeeds.

### STAGE 6 — Independent First-Sale Acceptance Audit

**Objective:** Independently validate the complete customer journey.

Test sequence:

1. Genuine $10 test purchase.
2. Server-side payment verification (including duplicate-webhook & unverified-payment rejection tests).
3. Firestore order creation.
4. License issuance.
5. Email delivery.
6. Fresh Windows installation.
7. First computer activation.
8. Offline certificate verification (including offline tampering rejection).
9. Concurrent second computer activation rejection.
10. Signing failure and lost-activation-response recovery.
11. Device deactivation and replacement device activation.
12. Prompt creation and editing.
13. Durable prompt persistence.
14. Backup and restore.
15. AI functionality.
16. Chrome selected-text capture.
17. Desktop insertion workflow.
18. Automatic update and interrupted-update recovery.
19. Draft preservation during update.
20. Refund/revocation behavior.
21. Customer support and recovery test.

Final decision:

- `GO` only when all critical acceptance requirements pass.
- `NO-GO` when any P0/P1 issue remains unresolved or a mandatory customer journey cannot be demonstrated.
- Produce an independent evidence-based report.

---

## 5. Cross-Stage Engineering Rules

Every stage must follow this controlled workflow:

1. Read-only preflight.
2. Verify repository, branch, HEAD and Git status.
3. Identify completed work and uncommitted files.
4. Preserve protected and unrelated files.
5. Obtain explicit authorization for implementation.
6. Create an external backup before authorized edits.
7. Record SHA-256 backup hashes.
8. Implement only the authorized scope.
9. Run only authorized tests.
10. Capture logs and test evidence.
11. Conduct independent read-only audit.
12. Commit completed stage files separately.
13. Never use broad `git add .`.
14. Push only with explicit authorization.
15. Do not create releases or deployments without explicit authorization.

Every stage must have a unique operation ID, defined scope, explicit authorization, acceptance criteria, test evidence, independent audit, commit SHA and completion report. No stage may silently expand its scope.

---

## 6. Locked Product Owner Requirements

The following must not be changed without explicit product-owner authorization:

- $10 USD one-time lifetime license.
- One active computer per license.
- Offline verification after activation.
- Firestore purchaser/license database.
- Global customer market.
- Automatic updates.
- Seven-stage roadmap structure.

Payment-provider selection, detailed offline revocation policy, device replacement policy and cloud infrastructure configuration require separate documented decisions.

---

## 7. First-Sale Non-Negotiable Requirements

Prompty must not be launched commercially while any of these remain unresolved:

- Invalid production license verification key.
- No verified purchase-to-license workflow.
- No reliable one-device enforcement.
- No working offline certificate verification.
- No reliable prompt persistence.
- No functioning backup and restore.
- Unresolved editor injection vulnerability.
- Plaintext storage of sensitive local credentials.
- Advertised desktop features that fail in the packaged application.
- Incomplete required extension functionality.
- Unsafe automatic update behavior.
- Missing customer policies or support information.

---

## 8. Current Project Status

| Stage | Status |
|---|---|
| Stage 0 — Discovery Audit | Complete |
| Stage 1 — License Generation & Activation | Not started |
| Stage 2 — Desktop Core Quality | Not started |
| Stage 3 — Chrome Extension Integration | Not started |
| Stage 4 — Automatic Update Reliability | Not started |
| Stage 5 — Commercial Release | Not started |
| Stage 6 — Independent Acceptance Audit | Not started |

This roadmap is a planning document. A stage marked "Not started" must not be treated as authorized implementation.

---

## 9. Next Recommended Operation

- **Recommended next operation:** `PROMPTY-FIRST-SALE-STAGE-1A-ARCHITECTURE-SPECIFICATION-01`
- **Scope:** Strict read-only licensing and commercial backend architecture specification.
- No implementation, cloud provisioning, KMS creation, Firestore creation, payment setup, code changes or Git mutations are authorized by this recommendation. Explicit product-owner approval is required.

---

## 10. Change History

| Date | Revision | Description |
|---|---|---|
| 2026-12-29 | 1.0 | Initial first-sale roadmap based on commercial readiness and independent source audits |
