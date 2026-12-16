# appraise.ai for Forge

The Jira work item holds one property inspection, one accepted case document and the officer’s valuation report. The firm publishes its case and report formats in Confluence. Rovo follows the field skill at intake and the valuation skill after acceptance. The **Report** tab holds the editable working document. **Submit report** files a PDF rendered from the officer’s saved content.

| Jira stage | What the team does |
| --- | --- |
| New request | The office enters the engagement, or a connected mailbox routes a screened valuation request to the designated office user. The office completes missing particulars. Enrollment pins the applicable formats and Rovo prepares the visit brief. |
| Assigned | The office dispatches the brief. The assigned executive accepts the inspection or returns it with a reason. |
| Data collection | The executive records the visit, measurements and source register. **Check data** runs deterministic checks. A pass enables **Submit** for that revision. |
| Report review | A successful submission locks one accepted inspection. Rovo prepares the working report. The reviewing officer edits it and selects **Submit report**. |
| Submitted | The office can retrieve the filed PDF and record delivery. |
| Closed | The case retains its accepted inspection, report and delivery receipt. |

Open **VAL-7 → Appraisal case → Report** in the private development project to try the officer’s working document. On this fictional case, Rovo read the two Juniper formats, the executive supplied the required roof-access observation, and the officer saved edits to a heading and a table cell. The issue is in **Report review**. [Open VAL-7](https://one-atlas-fjtu.atlassian.net/browse/VAL-7) · [Firm’s field format](https://one-atlas-fjtu.atlassian.net/wiki/spaces/AADK/pages/4030478) · [Firm’s report format](https://one-atlas-fjtu.atlassian.net/wiki/spaces/AADK/pages/4194305) · [Open the Forge workspace](https://one-atlas-fjtu.atlassian.net/jira/software/projects/VAL/apps/27484213-a3e7-4186-aac2-54d8b586a32f/8fd966dd-ecf3-4bc6-a167-35e2be2d8e0b)

On 16 December, the field executive submitted VAL-8 after supplying **Roof access** and passing **Check data**. Rovo prepared report v1 and Jira moved to **Report review**. [Open VAL-8](https://one-atlas-fjtu.atlassian.net/browse/VAL-8)

The separate-account handoff uses VAL-9. Rovo prepared the field brief, then the office assigned the native Jira ticket to a second field executive. Open **Appraisal case → Case document → Accept and start inspection** as that field executive. The **Open field assignment** button on Overview opens the same tab. After the executive submits the checked case document, the officer receives the ticket in **Report review**. [Open VAL-9](https://one-atlas-fjtu.atlassian.net/browse/VAL-9)

## Run on a laptop

Use Node.js 24 and npm. The local preview uses the same UI, application service, permission checks and workflow as the Forge build. In-memory adapters supply fictional Jira, Confluence, storage and assignment data. Restarting the preview resets its records.

```sh
npm ci
npm run verify
npm run test:browser
npm run dev -- --demo
```

Open the case link printed in the terminal. The seeded case is an editable draft with a failed data check. Select the field executive and open **Case document → Data checks** to see the two missing interior photographs. **Complete fictional inspection** supplies those photographs and a measurement explanation for the 1,450 sq ft observed against the historical 1,320 sq ft. Choose **Check data**, then **Submit**. Switch to the office reviewer, open **Report**, edit a heading or table cell, and choose **Save draft**. Complete the four officer checks and submit the report. The local server supplies a labeled fixture response in place of a live Jira Automation run. To exercise the seven-step setup wizard from an empty project, use `npm run dev`. The server listens on loopback.

To open a completed field handoff directly in the officer’s editable Juniper report, run the second demonstration mode:

```sh
npm run dev -- --firm-demo
```

The printed local URL opens **VAL-7 → Report** as the office reviewer. The source copies match the Juniper field format (4030478) and officer report format (4194305) published for **Meridian Bank / Format pipeline demo**. The field executive accepted roof access via the internal stair and recorded 1,450 sq ft against a 1,320 sq ft historical example. Inspect **Case document** for the checked answer, two written originals and ten fictional photos. In **Report**, edit a populated cell, save, reopen and compare the draft PDF. This fixture runs both real application drafting requests and their receivers against explicitly simulated Rovo responses. All data stays on the loopback preview. [Fictional evidence and source formats](scripts/fixtures/juniper/README.md)

To exercise mailbox intake locally, run `npm run dev -- --mail-demo`, open the printed workspace URL, choose **Mailbox** and select **Poll now** four times. A complete mortgage instruction opens one valuation with its original attachment. A request missing the property details opens one **Office triage** ticket. The lunch invitation is skipped and a second copy of the mortgage instruction points to the first ticket. A fifth poll preserves the two tickets and their originals. The demo uses four fictional messages and fixed Rovo replies. It runs the same evidence validation and duplicate checks as the installed app.

The browser test uses installed Chrome or Chromium. Set `CHROME_PATH` to the executable if it is outside the locations detected by the test. `npm run verify` runs the automated checks, builds the production Custom UI and validates the manifest and backend exports. The real Jira build uses the Forge bridge and the caller's Atlassian identity.

## Install on an Atlassian development site

1. Sign in with the Forge CLI as a contributor to **appraise.ai** in the **Appraise AI** Developer Space. The manifest contains its registered app ID. Use this ID for subsequent deployments and installs. A fresh `forge register` creates a separate app with its own environments and storage.
2. Run `npm run verify`, `forge lint -e development` and `forge deploy -e development`.
3. Run `forge install -e development -p jira -s YOUR-SITE.atlassian.net`. To use Confluence sources, connect Confluence on the same site through Connected Apps or run `forge install -e development -p confluence -s YOUR-SITE.atlassian.net`. [Atlassian multi-app setup](https://developer.atlassian.com/platform/forge/build-an-app-compatible-with-confluence-and-jira/)
4. Open the Jira space that will hold the valuation issues. For a new demo space, the team-managed Kanban template includes Task and Subtask. In the space's tab bar, select **Add to navigation → Apps → appraise.ai → Add to navigation** and open the new tab. A project administrator chooses the work type, correction subtask type, stage mapping, units, property templates, firm sources and people. Assign a field executive and a reviewing officer for acceptance testing. Jira project administrators can configure and review. Each field edit also requires ownership of the active inspection.
5. Enable Jira attachments and use a workflow with reachable mapped statuses. The six current stages can share Jira statuses. Configure the demo project's permissions for creating issues and subtasks, editing due dates, assigning work and transitioning it. The app verifies the current user's access to issues and sources. A failed Jira write appears on the case with a retry action.
6. To open the appraisal panel by default, a Jira administrator can open a ticket, select **View app actions → Appraisal case**, then choose **⋯ → Show for all work items** on the panel. This setting is enabled on the development site.

### Connect the two Rovo drafting steps

Use one Jira Automation rule for both case preparation and report drafting.

1. Choose **Field value changed** for **Labels**. Add a smart-values condition that `{{issue.labels.join(",")}}` contains `appraise-rovo-requested`.
2. Add **Use agent**, select **Appraisal Report Agent** and use this message:

   ```text
   Prepare the pending appraisal document for {{issue.key}}. Read the appraisal drafting task for this issue and use the named skill, pinned firm format and applicable knowledge sources. Return its exact draftReference on the first line and the requested JSON on the following lines.
   ```

3. Add **Save Rovo appraisal draft**. Set the issue key to `{{issue.key}}` and the response to `{{agentResponse}}`. Connect the rule as a project officer who can review the case and read its Confluence sources. Enable the rule. [Atlassian Automation actions](https://support.atlassian.com/cloud-automation/docs/jira-automation-actions/#Use-Rovo-agent)

On enrollment, the task asks for visit instructions and evidence questions. Assignment becomes available when those arrive. On field submission, the task asks for prose keyed to the report’s exact section headings and supplies the accepted evidence and calculated working. The receiver matches each response to the pending issue and version. Existing report-only rules should use the message above.

After installing both products, run `APPRAISE_SITE=YOUR-SITE.atlassian.net npm run test:cloud` with the signed-in Forge CLI. This reads Atlassian's installation records, checks the deployed Jira and Rovo modules and their handlers, and verifies that the appraisal storage index is active. Use the cloud acceptance case below to test the workflow with actual Jira users.

## Configure knowledge and firm formats

In **Configuration → Knowledge sources**, register the published Confluence pages for the firm. The optional SOP and requester guide provide instructions. **Firm document formats** defines what the team collects and what its officer submits.

1. Add a **Field case document** or **Officer report** and enter its numeric Confluence page ID. Each document type can have its own default and specific rules. A blank scope covers the firm. Enter any combination of requester, branch, program and property type to narrow it.
2. At intake, the app compares the scope with the engagement and picks the match with the most specified fields. An equally specific match to a different page requires a more specific rule. The case retains the selected page and published version. Later edits to the template apply to future cases.
3. Leave a document type unconfigured to use the bundled skill for that step. The valuation skill includes 33 observed requester forms and a neutral working document for unresolved routes. The **Knowledge Brain** opens the firm’s sources and the original field template, valuation instructions, form catalogue, field definitions and a clearly identified fictional worked example.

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
- **Historical valuation** can point to a previous appraise.ai case with an accepted inspection, or to an accessible Jira issue containing the following lines in its description. Enter its actual Jira key in the new request or as the configured default.

```text
Property ID: Jaipur / Plot 42
Area type: Built-up area
Area: 1320
Unit: sq ft
Measurement basis: Physical measurement
```

The comparison checks the property identifier, area type, unit and measurement method. A changed or inaccessible source requires review. Archive figures supply historical context. The current reviewer decides whether to accept a discrepancy.

## Run the cloud acceptance case

1. Use **Create valuation → Use fictional request**, confirm the requester and historical issue, and create the real Jira work item. An existing work item of the configured type can also be enrolled from its **Appraisal case** panel.
2. Wait for Rovo’s case brief. Confirm the firm’s visit questions, check a configured field executive’s Teamwork Graph workload and assign the inspection. The graph call reads up to 25 work items visible to the caller and indicates whether more exist. [Teamwork Graph curated queries](https://developer.atlassian.com/platform/teamwork-graph/curated-queries/)
3. As the field executive, accept the visit, record **1,450 sq ft** on the **Physical measurement** basis and upload the photographs. Leave **Living room** and **Bedroom** missing and choose **Check data**. Both missing originals appear in the case document and the draft remains editable. The app accepts original files through the Jira browser bridge or lets the executive classify attachments already on the issue. [Jira bridge](https://developer.atlassian.com/platform/forge/apis-reference/ui-api-bridge/requestJira/)
4. Add the two missing photos, record the floor measurements and explain the extension. Answer any mandatory firm-format questions and choose **Check data** again. A pass makes **Submit** available for that exact draft. An edit to a field, caption or exhibit requires another check. Submission checks current source revisions and evidence, locks one case document and returns the case to the office. **Ask Valuation Context Agent** is available in the case document on a Rovo-enabled site. Existing cases with open correction subtasks finish their review there. [Rovo bridge](https://developer.atlassian.com/platform/forge/apis-reference/ui-api-bridge/rovo/)
5. Open the case as its officer. **Report** opens the full working document linked to the accepted inspection. Edit a heading, format a paragraph and change a table cell. Choose **Save draft**, reopen the report, and confirm the changes persisted. Complete the four officer checks and select **Submit report**. Retrieve the filed PDF and confirm it contains the same amended heading, text and table value.
6. Use **Get report PDF** to download the filed version. Record the delivery recipient, channel and reference after a delivery takes place. Verify delivery and close the case. Confirm that the same PDF downloads after closure.

For judge distribution, verify an installation on a second site, deploy the approved release to production and enable sharing in the developer console. Record the working cloud flow in a public YouTube demo under five minutes. [Forge distribution](https://developer.atlassian.com/platform/forge/distribute-your-apps/#start-sharing-your-app) · [Codegeist submission rules](https://codegeist2026.devpost.com/rules)

## Connect a mailbox

1. **Office intake** lists the people in this Jira project who receive new valuations and assign field visits. As a project administrator, open **Configuration → Team permissions**. Use **Add me** under **Office intake** to include yourself, or find a colleague and choose **Add selected**. Choose **7 Test and activate → Test and activate** to save. In **Valuation workspace → Mailbox**, pick the person who should own tickets created from this mailbox.
2. Register a web OAuth client for the provider. Enable the Gmail API for Google. For Microsoft, register a web app with delegated `Mail.Read`, `User.Read` and `offline_access`. Copy **OAuth redirect URL** from the project's Mailbox tab into the provider registration. Each installation and environment has its own callback. [Google web OAuth](https://developers.google.com/identity/protocols/oauth2/web-server) · [Microsoft authorization code flow](https://learn.microsoft.com/en-us/entra/identity-platform/v2-oauth2-auth-code-flow)
3. Set `APPRAISE_GOOGLE_CLIENT_ID` and encrypted `APPRAISE_GOOGLE_CLIENT_SECRET`, or `APPRAISE_MICROSOFT_CLIENT_ID` and encrypted `APPRAISE_MICROSOFT_CLIENT_SECRET`, in the Forge environment and redeploy. Microsoft uses the common endpoint by default. A single-tenant registration may set `APPRAISE_MICROSOFT_TENANT` to its tenant ID. Use the provider's test users and consent configuration for a development OAuth client. [Forge environment variables](https://developer.atlassian.com/platform/forge/environments-and-versions/)
4. Select a Gmail label ID, an exact Gmail recipient such as `firm+valuation-test@gmail.com`, or a Microsoft folder ID. Select **Connect mailbox** and complete the provider consent. For a plus-address, sign in as its parent Gmail account. Google grants read-only mailbox access and the app checks the delivered recipient before importing the message. [Gmail address variations](https://support.google.com/a/users/answer/9282734?hl=en)
5. Configure the project's Rovo screening flow below. New mailbox sources start at connection time. Reconnecting the same source resumes its saved position. A scheduled worker runs every five minutes. **Poll now** checks one message. **Mailbox → Polling activity** shows pending checks, outcomes and the most recent possible duplicates. **Disconnect mailbox** stops intake, removes the grant and clears that connection's list of held subjects.

### Configure the Rovo mail screening flow

The Jira project administrator creates one Automation flow alongside the firm's existing appraisal drafting flow. The Mailbox screen shows the numeric Jira project ID used by the two actions. VAL's development project ID is `10202`.

1. Open **Space settings → Automation**. Open the screening draft or create a flow. Select **Incoming webhook → No work items from the webhook**. Generate the secret and save the trigger. Copy its URL and secret into **Valuation workspace → Mailbox → Rovo screening flow → Save screening flow**. If Jira displays the URL after saving the draft, reopen the trigger to copy it. The form stores these two values in Forge secret storage. Its **Configured** status confirms they were saved. [Atlassian incoming webhook setup](https://support.atlassian.com/cloud-automation/docs/configure-the-incoming-webhook-trigger-in-atlassian-automation/)
2. Add **Claim mail for Rovo screening**. Enter the project's numeric ID. Connect the action with a Jira account that holds the project's office or administrator role.
3. Add a **smart values condition** comparing `{{createdAppraisalCandidate.available}}` to `true` using **equals**. A run without a waiting message ends at this step.
4. Add **Use agent** and select **Mailbox Valuation Screener**. Leave **Let this agent take actions** off. For the agent instructions enter `Classify this incoming email under your screening instructions. Return the requested JSON. Email sample: {{createdAppraisalCandidate.message}}`.
5. Add **Record Rovo mail decision**, select the same connection and enter the same project ID. Set **Screening reference** to `{{createdAppraisalCandidate.reference}}` and **Agent response** to `{{agentResponse}}`. Turn the flow on. Use the **Audit log** to check the first run after an authorized, matching email arrives. A later poll applies the recorded decision. [Atlassian Forge automation actions](https://developer.atlassian.com/platform/forge/manifest-reference/modules/automation-action/) · [Use agent](https://support.atlassian.com/cloud-automation/docs/tips-to-configure-the-action-use-rovo-agent/)

The webhook carries an empty notification. The claim action provides the matching subject and bounded current email text to the screener. Quoted thread history, provider previews with unknown authorship and attachment contents cannot supply a valuation instruction. The screener's evidence must quote the email. A pending decision, a service interruption or unclear intent leaves the email without a ticket.

| Screening result | What the team sees |
| --- | --- |
| Unrelated message | Mailbox records a skipped count. The original stays in the mailbox. |
| Confirmed duplicate | The intake records the existing Jira key. |
| Possible duplicate | Mailbox holds the message. The administrator can find its subject and date under **Possible duplicates to review** and compare the original instructions. |
| New valuation with missing particulars | A ticket goes to the designated office person for triage. The field document waits for the required facts and a successful duplicate check. |
| New, complete valuation | One office-owned ticket receives the original evidence. The firm’s case format and Rovo drafting flow prepare the field brief. |

The duplicate check is scoped to the Jira project. It compares the requesting firm and reference and checks the applicant, property identifier, address, purpose and engagement details against current and older enrolled cases. A shared address or a shared delivery day alone cannot confirm a duplicate. A different request reference can identify a new engagement for the same property. Conflicting particulars on the same reference require review.

### Set up Gmail for a development site

Google grants `gmail.readonly` across the signed-in Gmail mailbox. **Gmail label** and **Recipient address** control which messages appraise.ai imports. A Gmail label or a `+tag` cannot limit the OAuth grant to part of an account. To keep a personal inbox private, connect a separate valuation mailbox, add its primary address as the Google test user and choose **Gmail label → INBOX** in Jira. Send test requests directly there, or verify it as a forwarding address and create a Gmail filter that forwards only valuation messages. [Google's Gmail permissions](https://developers.google.com/workspace/gmail/api/auth/scopes) · [Forward matching messages](https://support.google.com/mail/answer/10957?hl=en)

1. In Google Cloud, select the project that will own the integration and enable the **Gmail API**. Under **Google Auth Platform → Branding**, choose **Get started** if prompted, enter the app name and supply a support and contact email. [Gmail API in Google Cloud](https://console.cloud.google.com/apis/library/gmail.googleapis.com)
2. Under **Audience**, choose **External**, keep the app in **Testing**, and add the mailbox owner's primary Google address as a test user. In **Data Access → Add or remove scopes**, add `https://www.googleapis.com/auth/gmail.readonly`. [Google consent setup](https://developers.google.com/workspace/guides/configure-oauth-consent)
3. In **Clients → Create client**, choose **Web application**. Give the client a recognizable name, such as **appraise.ai – VAL development**. Under **Authorized redirect URIs**, paste the exact **OAuth redirect URL** from **Mailbox** in Jira. A Jira project administrator can open that screen. Create the client and keep the client ID and secret available locally. [Gmail web authorization](https://developers.google.com/workspace/gmail/api/auth/web-server)
4. In the Forge app directory, run the commands below. The first two prompt for the values privately. The development deployment applies them. [Forge environment variables](https://developer.atlassian.com/platform/forge/cli-reference/variables-set/)

```sh
forge variables set -e development --encrypt APPRAISE_GOOGLE_CLIENT_ID
forge variables set -e development --encrypt APPRAISE_GOOGLE_CLIENT_SECRET
forge deploy -e development
```

5. In **Mailbox**, refresh the status, choose **Google Gmail** and select the **Office assignee**. For a tagged test address, choose **Gmail source → Recipient address**, enter the full tagged address and select **Connect mailbox**. Grant read-only access as the parent Google account. The app checks the delivered recipient before retrieving the body. Send a new fictional instruction to the tag after consent. Select **Poll now**, check the screening flow's audit, then poll again to apply its decision and inspect **Summary**.

Google's **External / Testing** client grants seven days of access for this scope. To continue a development test after expiry, disconnect and reconnect the mailbox. [Google test-user access](https://support.google.com/cloud/answer/15549945?hl=en)

### Send a test valuation request

Use a genuine valuation instruction with these fictional particulars. Labelled fields are accepted directly. The agent can also extract facts it can quote in ordinary prose.

```text
Please prepare a mortgage valuation for the property below.
Request reference: EXAMPLE-2026-42
Requester: Meridian Bank
Applicant: Fictional Homeowner
Property address: 42 Example Road
Property ID: Example / Plot 42
Property type: Independent house
Purpose: Mortgage valuation
Inspection territory: Jaipur West
```

Requester, applicant, address, property ID, an enabled property type and purpose are required for automatic enrollment. Territory is optional. The worker creates the ticket, copies supported original attachments to Jira, records their provenance, and starts Rovo's field case preparation. An incomplete request appears in the office queue as **New request · Office triage**. The office confirms the missing particulars on that same ticket. Unsupported originals and individual files above 10 MiB are identified for office review. Retries reuse the saved provider message and Jira receipts.

## Configure assisted dispatch

In **Configuration → Team permissions**, open **Field territories and shifts**. Set the firm's time zone and each field executive's territories, working days and local hours. **Test and activate** saves the roster. Enter **Inspection territory** on the valuation or at dispatch. The app checks matching executives who are currently on shift and compares their visible Teamwork Graph workloads. The recommendation explains the selection and identifies incomplete or unavailable workloads. The office can choose another configured executive. Jira rechecks a recommended selection when the office assigns it. A decline returns the ticket to the office, and the third decline flags the case for intervention.

## Implementation

- `skills/` contains the two original appraisal skills and reference material from the sibling appraiseAI project. `scripts/build-knowledge.mjs` builds their text-only native Rovo packs and the shared, paginated Knowledge Brain index.
- `src/formats.js` reads and pins the firm’s Confluence formats. `src/field-handoff.js` defines the evidence register, measurements and answers. `src/valuation/` routes requester forms, reconciles source-backed quantities and rates, and assembles the editable report.
- `src/model.js`, `src/workflow.js` and `src/checks.js` handle stages and the receipt for a checked field revision. `src/drafting.js` and `src/report.js` bind both Rovo requests to the case. `src/report-document.js` validates the rich document used by the editor and PDF converter.
- `src/service.js` enforces caller, project, issue, ownership and revision checks. It records pending Jira writes and reconciles retries. The Rovo action calls the same permission-checked case reader.
- `src/store.js` commits the case revision with its new inspection snapshots, audit pages and generated PDF through Forge storage transactions. Jira holds original attachments and correction subtasks.
- `ui/` contains the embedded project page, setup wizard and case panel. `scripts/` contains the build and local preview entry points. The supplied HTML mockup is preserved as the reference design.

Milestone exit criteria and the remaining cloud checks are in [MILESTONES.md](MILESTONES.md).
