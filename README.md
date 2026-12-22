# appraise.ai for Forge

The Jira work item holds one property inspection, one accepted case document and the valuation report completed by the field executive and reviewed by the office. The firm publishes its case and report formats in Confluence. Rovo follows the field skill at intake and the valuation skill after acceptance. The **Report** tab holds the editable working document. **Submit report** files a PDF rendered from the officer’s saved content.

| Jira stage | What the team does |
| --- | --- |
| New request | The office enters the engagement and marks it ready for processing. A rejected assignment returns here with the reason. |
| Assigned | The app assigns a configured field executive and requests the visit brief. The executive accepts the assignment or returns it to the responsible office account with a reason. |
| Data collection | The executive records the visit, measurements and source register. **Check data** runs deterministic checks. A pass enables **Submit** for that revision. The executive then completes the working report and selects **Send to office for review**. |
| Report review | The assigned officer receives the checked case document and completed report, reviews them and selects **Submit report** to file the PDF. |
| Submitted | The office can retrieve the filed PDF and record delivery. |
| Closed | The case retains its accepted inspection, report and delivery receipt. |

Open **VAL-7 → Appraisal case → Report** in the private development project to try the officer’s working document. On this fictional case, Rovo read the two Juniper formats, the executive supplied the required roof-access observation, and the officer saved edits to a heading and a table cell. The issue is in **Report review**. [Open VAL-7](https://one-atlas-fjtu.atlassian.net/browse/VAL-7) · [Firm’s field format](https://one-atlas-fjtu.atlassian.net/wiki/spaces/AADK/pages/4030478) · [Firm’s report format](https://one-atlas-fjtu.atlassian.net/wiki/spaces/AADK/pages/4194305) · [Open the Forge workspace](https://one-atlas-fjtu.atlassian.net/jira/software/projects/VAL/apps/27484213-a3e7-4186-aac2-54d8b586a32f/8fd966dd-ecf3-4bc6-a167-35e2be2d8e0b)

On 16 December, the field executive submitted VAL-8 after supplying **Roof access** and passing **Check data**. Rovo prepared report v1 and Jira moved to **Report review**. [Open VAL-8](https://one-atlas-fjtu.atlassian.net/browse/VAL-8)

VAL-9 demonstrates a field assignment. If the office changes Jira’s assignee before a visit starts, open **Appraisal case → Case document** and select **Use Jira assignee** to confirm the new field executive. The executive must be on the project’s field team. They can select **Accept and start inspection** from any inspection step to enter **Data collection** and edit the fields. After they submit the checked case document, the officer receives the ticket in **Report review**. [Open VAL-9](https://one-atlas-fjtu.atlassian.net/browse/VAL-9)

## Run on a laptop

Use Node.js 24 and npm. The local preview uses the same UI, application service, permission checks and workflow as the Forge build. In-memory adapters supply fictional Jira, Confluence, storage and assignment data. Restarting the preview resets its records.

```sh
npm ci
npm run verify
npm run test:browser
npm run dev -- --demo
```

Open the case link printed in the terminal. The seeded case is an editable draft with a failed data check. Select the field executive and open **Case document → Data checks** to see the two missing interior photographs. **Complete fictional inspection** supplies those photographs and a measurement explanation for the 1,450 sq ft observed against the historical 1,320 sq ft. Choose **Check data**, then **Submit**. In **Report**, finish the working document, complete the field checks and select **Send to office for review**. Switch to the assigned officer, open **Report**, edit a heading or table cell, and choose **Save draft**. Complete the four officer checks and submit the report. The local server supplies a labeled fixture response in place of a live Jira Automation run. To exercise the seven-step setup wizard from an empty project, use `npm run dev`. The server listens on loopback.

To open a completed field handoff directly in the officer’s editable Juniper report, run the second demonstration mode:

```sh
npm run dev -- --firm-demo
```

The printed local URL opens **VAL-7 → Report** as the office reviewer. The source copies match the Juniper field format (4030478) and officer report format (4194305) published for **Meridian Bank / Format pipeline demo**. The field executive accepted roof access via the internal stair and recorded 1,450 sq ft against a 1,320 sq ft historical example. Inspect **Case document** for the checked answer, two written originals and ten fictional photos. In **Report**, edit a populated cell, save, reopen and compare the draft PDF. This fixture runs both real application drafting requests and their receivers against explicitly simulated Rovo responses. All data stays on the loopback preview. [Fictional evidence and source formats](scripts/fixtures/juniper/README.md)

To exercise office-tagged mail intake locally, run `npm run dev -- --mail-demo`, open the printed workspace and select **Mailbox → Poll now**. A tagged older thread supplies the requester in one email and the address in another. A second thread opens an office triage ticket, and a duplicate points to the first valuation. The untagged reply stays in the fictional mailbox. Inspect **Summary** for the tickets and **Mailbox** for the count of messages marked `processing`. A second poll reuses the original tickets and attachments.

The browser test uses installed Chrome or Chromium. Set `CHROME_PATH` to the executable if it is outside the locations detected by the test. `npm run verify` runs the automated checks, builds the production Custom UI and validates the manifest and backend exports. The real Jira build uses the Forge bridge and the caller's Atlassian identity.

## Install on an Atlassian development site

1. Sign in with the Forge CLI as a contributor to **appraise.ai** in the **Appraise AI** Developer Space. The manifest contains its registered app ID. Use this ID for subsequent deployments and installs. A fresh `forge register` creates a separate app with its own environments and storage.
2. Run `npm run verify`, `forge lint -e development` and `forge deploy -e development`.
3. Run `forge install -e development -p jira -s YOUR-SITE.atlassian.net`. To use Confluence sources, connect Confluence on the same site through Connected Apps or run `forge install -e development -p confluence -s YOUR-SITE.atlassian.net`. [Atlassian multi-app setup](https://developer.atlassian.com/platform/forge/build-an-app-compatible-with-confluence-and-jira/)
4. Open the Jira space that will hold the valuation issues. For a new demo space, the team-managed Kanban template includes Task and Subtask. In the space's tab bar, select **Add to navigation → Apps → appraise.ai → Add to navigation** and open the new tab. A project administrator chooses the work type, correction subtask type, stage mapping, units, property templates, firm sources and people. Assign a field executive and a reviewing officer for acceptance testing. Jira project administrators can configure and review. Each field edit also requires ownership of the active inspection.
5. Enable Jira attachments and use a workflow with reachable mapped statuses. The six current stages can share Jira statuses. Configure the demo project's permissions for creating issues and subtasks, editing due dates, assigning work and transitioning it. The app verifies the current user's access to issues and sources. A failed Jira write appears on the case with a retry action.
6. To open the appraisal panel by default, a Jira administrator can open a ticket, select **View app actions → Appraisal case**, then choose **⋯ → Show for all work items** on the panel. On a site with multiple installations, check the badge first. The shared VAL site shows production by default. The **DEV** panel uses separate case storage and remains available through app actions.

### Connect the two Rovo drafting steps

Use one Jira Automation rule for both case preparation and report drafting. Deploy production with `npm run deploy:production` so the report agent and save action have a **(Prod)** suffix in Jira. Plain development deployments keep the original names.

1. Choose **Field value changed** for **Labels**. Add a smart-values condition that `{{issue.labels.join(",")}}` contains `appraise-rovo-production` for production. For development use `appraise-rovo-requested`, and for staging use `appraise-rovo-staging`. If environments share a project, use a separate flow for each environment and select the matching agent and save action.
2. Add **Use agent**, select **Appraisal Report Agent (Prod)** in production and use this message:

   ```text
   Prepare the pending appraisal document for {{issue.key}}. Read the appraisal drafting task for this issue and use the named skill, pinned firm format and applicable knowledge sources. Return its exact draftReference on the first line and the requested JSON on the following lines. For valuation reports, use plain prose inside each section value. The app adds headings and tables. Omit Markdown formatting.
   ```

3. Add **Save Rovo appraisal draft (Prod)** in production. Set the issue key to `{{issue.key}}` and the response to `{{agentResponse}}`. Connect the rule as a project officer who can review the case and read its Confluence sources. Enable the rule. [Atlassian Automation actions](https://support.atlassian.com/cloud-automation/docs/jira-automation-actions/#Use-Rovo-agent)

On enrollment, the app assigns the visit immediately and requests instructions and evidence questions. The executive can accept or reject while Rovo prepares the brief. On field submission, the task asks for prose keyed to the report’s exact section headings and supplies the accepted evidence and calculated working. The receiver matches each response to the pending issue and version. Existing report-only rules should use the message above.

After connecting both products, run `APPRAISE_SITE=YOUR-SITE.atlassian.net npm run test:cloud` with the signed-in Forge CLI. This checks the development installation by default. Add `APPRAISE_ENVIRONMENT=production` to check the production installation separately. The test confirms that Jira and Confluence share the installation, checks the deployed Jira and Rovo modules and their handlers, and verifies the storage indexes. Use the cloud acceptance case below to test the workflow with actual Jira users.

## Configure knowledge and firm formats

The built-in library works with Jira alone. For custom guidance, a site admin connects Confluence to each appraise.ai installation on the same site. In each Jira project, open **Configuration → Knowledge sources**. Use **Check connection** before entering page IDs and **Check pages** to preview titles and versions with your account. **Test and activate** checks access again and saves the configuration. See the [Confluence walkthrough](docs/submission/judges.md#connect-confluence-optional).

The optional SOP and requester guide provide instructions. **Firm document formats** defines what the team collects and what its officer submits.

1. Add a **Field case document** or **Officer report** and enter its numeric Confluence page ID. Each document type can have its own default and specific rules. A blank scope covers the firm. Enter any combination of requester, branch, program and property type to narrow it.
2. At intake, the app compares the scope with the engagement and picks the match with the most specified fields. An equally specific match to a different page requires a more specific rule. The case retains the selected page and published version. Later edits to the template apply to future cases.
3. Leave a document type unconfigured to use the bundled skill for that step. The valuation skill includes 33 observed requester forms and a neutral working document for unresolved routes. The **Knowledge Brain** opens the firm’s Confluence sources and the original field template, valuation instructions, form catalogue, field definitions and a clearly identified fictional worked example. A property’s linked prior valuation appears in **Appraisal case → Sources**.

Published material used in a case becomes part of its Jira working copy. An authorized case team member can read the saved case and report within their appraisal role. Opening the raw Confluence formats and querying sources through Rovo use the reader’s current Jira and Confluence permissions. Live SOP and requester guidance can affect the field data checks. The archived PDF retains the document the officer filed.

### Author a case format

Use Confluence headings for sections. Write `Required: Roof access` in a paragraph to create a mandatory question. `Optional: Drainage observation` creates an optional question. A table can hold labels in the first column and empty answer cells in the others. A trailing `*` on a label marks it required. Rovo can add supplemental visit questions. The field executive records answers with the sources, limitations and original units. The officer receives those answers with the accepted inspection.

### Author a report format

Use headings for the officer’s section order, ordinary rich text for firm wording, and tables for schedules. The report preserves headings, paragraphs, emphasis, lists and tables. Place a schedule marker in its own paragraph to expand it into an editable table.

| Marker on the Confluence page | Report content |
| --- | --- |
| `{{case.applicant}}`, `{{property}}`, `{{case.reference}}` | Engagement particulars from intake. |
| `{{inspection.area}} {{inspection.unit}}`, `{{measurement basis}}` | Recorded site measurement and its basis. |
| `{{Roof access}}`, `{{formatAnswers.question_key}}` | The answer to a firm question. Its exact key also works when the label matches an official date. |
| `{{section}}` | Rovo’s evidence-based prose under the current heading. |
| `{{table.areas}}`, `{{indications}}`, `{{working}}` | Component areas, supported rate indications and conclusions or outstanding officer decisions. |
| `{{exhibits}}`, `{{photos}}`, `{{format_source}}` | Evidence register, eligible inspection photos and the format source with its pinned version. |

Use a label such as **Applicant** with a blank adjacent table cell to fill a known field. Unsupported values retain a pending entry for the officer. A dated, scoped measurement and eligible rate evidence can support a calculated indication. The officer decides which figures and conclusions to adopt.

### Configure the demonstration sources

Use fictional data on the development site. Record the IDs of the two readable Confluence guidance pages.

- **Firm SOP** can contain inspection instructions in ordinary paragraphs. For the demo, instruct the executive to verify identity, boundaries, access and the measurement basis.
- **Requester guideline** can add evidence categories with one directive per paragraph. For example, `Required photo [Independent house, Apartment]: Living room` and `Required photo [Independent house, Apartment]: Bedroom` apply to the named property types. `Required photo: Approach road` applies to every property covered by the profile. Set the requester profile to **Meridian Bank**. The panel links findings to the applicable page and its version.
- **Historical valuation** is an optional link on an individual request. Enter the key of a previous appraise.ai case with an accepted inspection, or an accessible Jira issue containing the following lines in its description. The project Knowledge Brain shows the firm's registered guidance, formats and the AppraiseAI skills.

```text
Property ID: Jaipur / Plot 42
Area type: Built-up area
Area: 1320
Unit: sq ft
Measurement basis: Physical measurement
```

The comparison checks the property identifier, area type, unit and measurement method. A changed or inaccessible source requires review. Archive figures supply historical context. The current reviewer decides whether to accept a discrepancy.

## Run the cloud acceptance case

1. Use **Create valuation → Use fictional request**, confirm the requester, enter the historical issue key for the demonstration property, and select **Mark ready for processing** to create the Jira work item and assign the case. An existing work item of the configured type can also be enrolled from its **Appraisal case** panel.
2. Check **My assignments** as the assigned field executive. Initial assignment uses the Jira issue ID to distribute cases across the configured field team. To try the rejection path, return the assignment with a reason. The responsible office user can mark it ready again to offer it to the next configured executive.
3. As the field executive, accept the visit, record **1,450 sq ft** on the **Physical measurement** basis and upload the photographs. Leave **Living room** and **Bedroom** missing and choose **Check data**. Both missing originals appear in the case document and the draft remains editable. The app accepts original files through the Jira browser bridge or lets the executive classify attachments already on the issue. [Jira bridge](https://developer.atlassian.com/platform/forge/apis-reference/ui-api-bridge/requestJira/)
4. Add the two missing photos, record the floor measurements and explain the extension. Answer any mandatory firm-format questions and choose **Check data** again. A pass makes **Submit** available for that exact draft. An edit to a field, caption or exhibit requires another check. Submission checks current source revisions and evidence, locks the case document and requests a report draft for the same field executive. **Ask Valuation Context Agent** is available in the case document on a Rovo-enabled site. Existing cases with open correction subtasks finish their review there. [Rovo bridge](https://developer.atlassian.com/platform/forge/apis-reference/ui-api-bridge/rovo/)
5. As the field executive, complete the report, confirm the four field checks and select **Send to office for review**. The app returns both documents to a reviewer at the responsible office, preferring the case’s office owner when eligible. On an earlier flat roster, it uses the firm’s configured reviewing officers. Open the case as the assigned officer. **Report** opens the full working document linked to the accepted inspection. Edit a heading, format a paragraph and change a table cell. Choose **Save draft**, reopen the report, and confirm the changes persisted. Complete the four officer checks and select **Submit report**. Retrieve the filed PDF and confirm it contains the same amended heading, text and table value.
6. Use **Get report PDF** to download the filed version. Record the delivery recipient, channel and reference after a delivery takes place. Verify delivery and close the case. Confirm that the same PDF downloads after closure.

For judge distribution, verify an installation on a second site, deploy the approved release to production and enable sharing in the developer console. Record the working cloud flow in a public YouTube demo under five minutes. [Forge distribution](https://developer.atlassian.com/platform/forge/distribute-your-apps/#start-sharing-your-app) · [Codegeist submission rules](https://codegeist2026.devpost.com/rules)

## Connect a mailbox

The VAL development site runs the tagged mailbox workflow in **4.1.0**. The workspace offers **Google Gmail** and **Aakash Khandelwal** for the first connection. [Open VAL and select Mailbox](https://one-atlas-fjtu.atlassian.net/jira/software/projects/VAL/apps/27484213-a3e7-4186-aac2-54d8b586a32f/8fd966dd-ecf3-4bc6-a167-35e2be2d8e0b)

A person in the office decides when an instruction is ready. They select an email or conversation in Gmail and apply **ready-for-processing**. In Microsoft 365 they apply the category with the same name. Forge checks tagged mail every five minutes. A label applied today can bring in a conversation received earlier.

1. In **Configuration → Team permissions**, register the firm's locations and employees and select **Test and activate**. In **Valuation workspace → Mailbox**, choose the provider for the firm's shared mailbox. Projects still using the earlier flat roster select an office recipient here.
2. Select **Connect mailbox** and authorize the office mailbox with its provider. A connection from the previous read-only workflow needs fresh consent to add **processing**. Gmail finds or creates both labels. In Outlook, create the **ready-for-processing** and **processing** categories in the mailbox if they are missing.
3. In the mailbox, mark a completed instruction **ready-for-processing**. In Gmail, applying a label to a conversation marks the messages currently in that conversation. To include a later reply, apply the label to the reply. [Google's guide to thread labels](https://developers.google.com/workspace/gmail/api/guides/labels)
4. Wait for the five-minute poll or select **Poll now**. The app groups tagged messages from one conversation, collects their particulars and supported originals and checks existing valuations. After Jira records a new intake or confirms an existing match, the app adds **processing** to the exact messages it handled and preserves the **ready-for-processing** tag.
5. Open **Summary** to see the intake ticket. A complete, unique request enters the Rovo case-brief workflow. Missing or conflicting particulars go to **Office triage**. A later tagged reply is recorded on the same ticket with its originals. A possible duplicate stays ready for office review.

On first connection, Gmail checks ready mail received during the previous five minutes and picks up ready-label changes from activation onward. Subsequent runs use Gmail's saved change history. If that history expires, the app checks the outstanding ready-labelled queue so pending work can be recovered. Microsoft checks ready categories changed within each polling window. The saved position catches up after a missed run. A failed write resumes from the saved Jira or provider receipt. [Gmail synchronization](https://developers.google.com/workspace/gmail/api/guides/sync)

### Provider setup for a development site

**Gmail.** In the Google Cloud project, enable the **Gmail API**. Under **Google Auth Platform → Audience**, register the dedicated office mailbox as a test user when using an external client in testing. Under **Data Access**, add `https://www.googleapis.com/auth/gmail.modify`. Under **Clients**, configure a **Web application** and copy the **OAuth redirect URL** shown on the project's **Mailbox** screen into its authorized redirect URIs. Google scopes this permission to the whole connected mailbox. The app uses the ready label to select the messages it imports. A dedicated valuation mailbox keeps other accounts outside the grant. [Gmail scopes](https://developers.google.com/workspace/gmail/api/auth/scopes) · [Google web OAuth](https://developers.google.com/identity/protocols/oauth2/web-server)

**Microsoft 365.** Register a web application with the Mailbox screen's redirect URL. Request delegated `Mail.ReadWrite`, `User.Read` and `offline_access`. The app uses the signed-in mailbox and writes the processing category on the messages it handled. [Microsoft authorization flow](https://learn.microsoft.com/en-us/entra/identity-platform/v2-oauth2-auth-code-flow) · [Microsoft message update](https://learn.microsoft.com/en-us/graph/api/message-update?view=graph-rest-1.0)

In the Forge checkout, set the credentials for the chosen provider and redeploy to the intended environment. For Gmail, the commands below prompt for the values privately. For Microsoft, use `APPRAISE_MICROSOFT_CLIENT_ID` and `APPRAISE_MICROSOFT_CLIENT_SECRET`. [Forge environment variables](https://developer.atlassian.com/platform/forge/environments-and-versions/)

```sh
forge variables set -e development --encrypt APPRAISE_GOOGLE_CLIENT_ID
forge variables set -e development --encrypt APPRAISE_GOOGLE_CLIENT_SECRET
forge deploy -e development
```

### Try one fictional request

Tag the email once these details are in it or spread across the tagged messages in its conversation. The intake parser accepts the labelled fields below. Free-form or incomplete facts remain available to the office on the Jira ticket.

```text
Request reference: EXAMPLE-2026-42
Requester: Meridian Bank
Applicant: Fictional Homeowner
Property address: 42 Example Road
Property ID: Example / Plot 42
Property type: Independent house
Purpose: Mortgage valuation
Inspection territory: Jaipur West
PIN code: 302021
```

Automated enrollment requires a requester, applicant, property address, property identifier, enabled property type and purpose. A requester reference helps distinguish two instructions for the same property. Original files above 10 MiB or unsupported file types go to office review.

## Configure office assignment

In **Configuration → Team permissions**, add one office per location. Find each employee by their Jira name, add them to their office, and select **In office**, **Field executive** or **Both**. Enter field coverage as PIN/ZIP codes or locality names. Use office coordinates for distance routing and office PINs or areas for requests with an address only. An existing firm can select **Set up office locations** to migrate its roster. Cases already opened keep their original assignment workflow.

1. All locations use the same project mailbox. Jira must allow unassigned issues for imported tickets that still need intake details or a location match.
2. When the property and all offices have coordinates, the app selects the office closest by straight-line distance. Otherwise it matches the supplied PIN/ZIP, territory or address against office and employee coverage. A missing or tied match leaves the case in **New request** for manual office selection.
3. Marking the case ready assigns an eligible field or dual-role employee who covers the property at the selected office. Rovo prepares the case document while the executive can accept or reject the assignment. If nobody covers the property, the office can correct the location or select an executive.
4. A firm member with Jira edit access can override the field assignment until the executive accepts it. A rejection returns the case and reason to the responsible office. After acceptance the executive completes the case document and report, then sends both to the office for review.

### Projects using the earlier roster

In **Configuration → Team permissions**, open **Field territories and shifts**. Set the firm's time zone and each field executive's territories, working days and local hours. **Test and activate** saves the roster. Enter **Inspection territory** on the valuation or at dispatch. The app checks matching executives who are currently on shift and compares their visible Teamwork Graph workloads. Ready cases go to an eligible executive on shift. When the roster has no match, the office can correct the territory or select an executive. The recommendation explains the selection and identifies incomplete or unavailable workloads. The office can choose another configured executive. Jira rechecks a recommended selection when the office assigns it. A decline returns the ticket to the office, and the third decline flags the case for intervention.

## Implementation

- `skills/` contains the two original appraisal skills and reference material from the sibling appraiseAI project. `scripts/build-knowledge.mjs` builds their text-only native Rovo packs and the shared, paginated Knowledge Brain index.
- `src/formats.js` reads and pins the firm’s Confluence formats. `src/field-handoff.js` defines the evidence register, measurements and answers. `src/valuation/` routes requester forms, reconciles source-backed quantities and rates, and assembles the editable report.
- `src/model.js`, `src/workflow.js` and `src/checks.js` handle stages and the receipt for a checked field revision. `src/drafting.js` and `src/report.js` bind both Rovo requests to the case. `src/report-document.js` validates the rich document used by the editor and PDF converter.
- `src/service.js` enforces caller, project, issue, ownership and revision checks. It records pending Jira writes and reconciles retries. The Rovo action calls the same permission-checked case reader.
- `src/store.js` commits the case revision with its new inspection snapshots, audit pages and generated PDF through Forge storage transactions. Jira holds original attachments and correction subtasks.
- `ui/` contains the embedded project page, setup wizard and case panel. `scripts/` contains the build and local preview entry points. The supplied HTML mockup is preserved as the reference design.

Milestone exit criteria and the remaining cloud checks are in [MILESTONES.md](MILESTONES.md).
