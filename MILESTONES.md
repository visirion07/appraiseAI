# appraise.ai delivery milestones

The Jira project page is the firm’s work queue. Each property ticket holds one accepted inspection and its officer’s working report. The current stages are New request, Assigned, Data collection, Report review, Submitted and Closed.

## Milestones and acceptance tests

| Milestone | Acceptance criteria |
| --- | --- |
| 1 · Register the firm’s documents | A project administrator can register separate published Confluence formats for field cases and officer reports. Test a default and an exact requester/branch/program/property match, detect a tie, then edit the source page. An existing case retains its original version and a new intake selects the new version. |
| 2 · Prepare and dispatch a field case | Enrollment records the engagement, skill edition and requester-specific visit plan. The Rovo drafting task reads the selected case format and returns an evidence brief for this issue. Assignment waits for that brief. Replaying the callback preserves the first result. The office can inspect the executive’s Teamwork Graph workload and assign the visit. |
| 3 · Check and accept one inspection | The assigned executive records sources, original units, property observations, dated rates or evidence gaps and the firm’s required answers. Missing originals and unanswered required questions block submission. A passing **Check data** receipt enables **Submit** once. A changed answer, exhibit or source requires a new check. A successful submission preserves the exact case document and returns the Jira ticket to the officer in **Report review**. |
| 4 · Draft, edit and file the report | Rovo uses the valuation skill, the pinned report format, working calculations and accepted case. A reviewer can edit a heading, add a row, change a source-backed entry, save and reopen the same rich document. Missing evidence remains visible. Filing converts the officer’s saved content into PDF and records the submission and inspection versions. A duplicate callback or stale edit preserves the officer’s saved work. The same PDF can be retrieved after delivery and closure. |
| 5 · Verify the Forge installation | Run the unit, integration and browser suites. Deploy the development app, install Jira and Confluence, and verify the published modules. Exercise both Automation phases on a fictional case. Check the pinned source revisions, source permissions, required-field gate, rich officer edits and matching filed PDF. Record separate account and live-site observations as they are verified. |

The project page and issue panel share the same case. A field-only user may submit the assigned checked inspection. The responsible officer reviews and submits the report. The case team can read its saved material. Raw format pages and agent source queries apply the reader’s current source permissions. The two native Rovo skills, their reference files and the full original requester catalogue are available through the project’s Knowledge Brain. Configuration and the two-phase Automation message are in [README.md](README.md).

For Codegeist, the project targets Apps for Specialized Industries. Judge installation and a public demo video are distribution milestones. [Official rules](https://codegeist2026.devpost.com/rules)

## Verification state

### Firm format release on the development site

Development version 2.11.0 deployed on 14 December 2026 from the sibling Forge checkout. The installation checks confirmed Jira and Confluence share the current release, both Rovo skills are attached to the Appraisal Report Agent, and Forge's storage index is active. The live Jira Automation rule is enabled with the two-stage prompt.

The demo space has a published field format and an officer report format. The case format requires a roof-access observation. The six-section report uses it alongside the engagement table, measured components, valuation working and exhibit register. Jira holds ten sample photographs and one survey exhibit on the new demonstration issue. [Field case format](https://one-atlas-fjtu.atlassian.net/wiki/spaces/AADK/pages/4030478) · [Officer report format](https://one-atlas-fjtu.atlassian.net/wiki/spaces/AADK/pages/4194305) · [VAL-7](https://one-atlas-fjtu.atlassian.net/browse/VAL-7)

On the accepted VAL-5 case, the live Valuation Context Agent retrieved both skill names from the knowledge action, cited the accepted 1,450 sq ft across its 800 and 650 sq ft floors, and identified rate adoption and method selection as officer decisions. [VAL-5](https://one-atlas-fjtu.atlassian.net/browse/VAL-5)

The new firm-format case is awaiting live registration and enrollment. The development laptop's DNS resolver refused the Forge CDN hostname, which prevented the embedded app from opening in Jira. Public DNS resolved the same hostname.

The local Juniper run exercised the same two published layouts with simulated Rovo responses, separate field and office accounts, and twelve fictional originals. In the ChatGPT browser, the officer edited a section heading and a table header, saved, and reopened the draft. The eight-page A4 export retained both edits, the accepted roof-access answer and all ten photographs. Unit and integration verification passed 87 tests. Chromium passed six checks, including a fresh officer opening the complete report, editing a populated table cell and reopening it. Run `npm run dev -- --firm-demo` to repeat this workflow.

Atlassian schedules the new app.rovo manifest requirement for 5 January 2027. The current stable Forge manifest validator (13.10.0) rejects that field. The 2.11.0 deployment passed with the transition warning. [Forge Rovo skill reference](https://developer.atlassian.com/platform/forge/manifest-reference/modules/rovo-skill/)

The focused field and valuation suite exercises exact skill source parity, both deployable Rovo packs, older inspections, firm questions, evidence provenance and one accepted version. The mobile Chromium field test saves an evidence locator, reloads the issue and opens the same skills in Knowledge Brain. The cloud results below record the behavior of their named historical releases.

### Historical development-site checks

**Development release 2.10.0.** On 14 December, VAL-5 recorded one accepted inspection at 4:24:05 p.m. IST and Rovo saved report v1 at 4:24:20 p.m. The open Jira ticket still displayed **Data collection** until a reload showed the saved **Report review** status. With 2.10.0 installed, the live ticket and appraisal panel both showed **Report review**, the submission receipt named inspection v1, and the officer could edit Rovo’s draft. The panel’s **Refresh** action also completed on the live ticket. All 45 unit and integration tests, three browser checks and three cloud installation checks passed. The browser suite covers a lost submission response and a failed Jira view refresh. [Officer review on VAL-5](https://one-atlas-fjtu.atlassian.net/browse/VAL-5)

**Development release 2.9.0.** VAL-5 reopened in **Data collection** with its last check time, **Check data** disabled and **Submit** available. Editing an inspection comment enabled **Check data** and hid **Submit**. Undoing that edit restored the saved pass. The local browser also verified that an unchanged draft with missing photos cannot be checked again until an input changes. All 44 unit and integration tests, both browser checks and the three cloud installation checks passed. [Field draft VAL-5](https://one-atlas-fjtu.atlassian.net/browse/VAL-5)

**Development release 2.8.0.** Jira Automation ran the Appraisal Report Agent against VAL-4’s accepted inspection v1. The run succeeded in 4.22 seconds. The officer’s Review queue opened an editable report v1 with the 1,450 sq ft measurement, the 800 and 650 sq ft floor breakdown, the 130 sq ft extension and references to the inspection exhibits. The report screen returned `VAL-4-v1-draft.pdf`. VAL-4 was in **Report review** for the officer during that run. VAL-2 still displayed its two historical report versions, both download controls and its delivery record. Verification passed 43 unit and integration tests, two local browser checks and three cloud installation checks. [Live case](https://one-atlas-fjtu.atlassian.net/browse/VAL-4) · [Successful Automation run](https://one-atlas-fjtu.atlassian.net/jira/software/projects/VAL/settings/automation#/rule/01a26eb0-7947-7031-91a1-4156a2609c6e/audit-log?auditLogId=676daf62-eb17-4712-9409-f2388f773222)

At that release, milestones 1–4 passed locally. The browser journey fixed field findings at phone width, submitted one inspection, opened the automatically prepared fixture draft as the officer, saved edits, submitted the final PDF and retrieved identical bytes after closure. Integration tests covered duplicate and early agent responses, migration of an accepted case, wrong-case drafts, field-only accounts, stale edits and loss of evidence access.

**Development release 2.6.0** passed 39 unit and integration tests, two browser checks and three cloud installation checks. In Jira, VAL-4 stayed editable after the bank guide flagged missing living room and bedroom photos. Adding both and checking the draft made **Submit** available. Editing the measurement explanation hid **Submit** immediately. Rechecking and submitting produced one accepted inspection with 11 exhibits. Refreshing the case showed **Ready for report** and the locked document. [Open VAL-4](https://one-atlas-fjtu.atlassian.net/browse/VAL-4)

On 13 December 2026, **appraise.ai 2.5.0** passed Forge lint and deployed to development on `one-atlas-fjtu.atlassian.net`. The signed-in run took place in the private **Appraise AI Demo** Jira space. Three installation checks passed for Jira and Confluence, the deployed modules and scopes, and the active storage index. [Open the development workspace](https://one-atlas-fjtu.atlassian.net/jira/software/projects/VAL/apps/27484213-a3e7-4186-aac2-54d8b586a32f/8fd966dd-ecf3-4bc6-a167-35e2be2d8e0b)

| Live check | Observed result |
| --- | --- |
| Intake and dispatch | The project created VAL-2 through the Jira create dialog. The issue panel opened the same case, and Teamwork Graph returned one visible assigned work item for the selected executive. |
| First inspection | Inspection v1 retained nine Jira exhibits and a measured 1,450 sq ft. The review flagged two missing interior photos and a 9.85% difference from the 1,320 sq ft historical case. [Historical case VAL-1](https://one-atlas-fjtu.atlassian.net/browse/VAL-1) |
| Source-grounded review | The Valuation Context Agent identified both findings and linked to VAL-1 and both versioned Confluence pages. [Firm SOP](https://one-atlas-fjtu.atlassian.net/wiki/spaces/AADK/pages/3801090) · [Requester guide](https://one-atlas-fjtu.atlassian.net/wiki/spaces/AADK/pages/4030465) |
| Correction | Jira created an assigned subtask. The field form picked up the two additional native uploads after refresh. Inspection v2 retained 11 exhibits, the reviewer resolved the subtask and explained the 130 sq ft extension, and all seven acceptance criteria passed. [Correction VAL-3](https://one-atlas-fjtu.atlassian.net/browse/VAL-3) |
| Reports and closure | Report v1 was rejected with a reason. Report v2 referenced inspection v2 and the historical measurement. Four review checks, approval of v2 and the simulated delivery receipt preceded closure. Jira displayed **Closed** on the parent and **resolved** on VAL-3. Reopening the report returned a download link named `VAL-2-v2.pdf`. [Case VAL-2](https://one-atlas-fjtu.atlassian.net/browse/VAL-2) |

The development-site run used one authorized participant for the field and office roles. Verifying access with separate real Atlassian accounts remains open for milestone 5. The browser suite exercises distinct accounts locally. The live upload check used Jira's attachment picker and the app's classification controls. The direct field upload control is covered by the local browser and adapter tests. The in-app browser exposed the archived report link but could not confirm a file saved from the hosted iframe. Local Chrome downloaded and parsed the approved PDF. A second browser check reopened the closed case in a sandboxed cross-origin iframe and confirmed the archived download matched the approved bytes.

## Follow-on milestones from the concept brief

| Milestone | Acceptance criteria |
| --- | --- |
| 6 · Mailbox intake | A firm administrator connects a chosen Google or Microsoft mailbox with OAuth. Polling a window twice creates one Jira case per eligible message, preserves attachment provenance and resumes from the last successful cursor. Unclassified requests reach office triage. Revoking access stops ingestion. |
| 7 · Assisted dispatch | The firm records each executive's territory and shift. Dispatch proposes an eligible person with a reason and visible workload. The office can override the proposal. A decline returns the assignment to the office and the third decline escalates it. |
| 8 · Original Word masters | For a client that requires delivery on an issued Word master, verify that the supplied edition, original layout, repeated rows and required signatory fields survive a DOCX round trip. Confluence format selection and editable Jira reports are covered by milestones 1–4. |

The earlier intake workflow captured a request channel and supported an externally prepared report. Mailbox ingestion, territory scheduling and exact Word-master delivery remain separate from the current Jira and Confluence workflow.
