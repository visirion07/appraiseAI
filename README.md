# appraise.ai for Forge

The Jira work item holds one property inspection, one accepted case document and the officer’s valuation report. The firm publishes its case and report formats in Confluence. Rovo follows the field skill at intake and the valuation skill after acceptance. The **Report** tab holds the editable working document. **Submit report** files a PDF rendered from the officer’s saved content.

| Jira stage | What the team does |
| --- | --- |
| New request | The office enters the engagement. The app selects and pins the applicable formats. Rovo prepares the visit brief. |
| Assigned | The office dispatches the brief. The assigned executive accepts the inspection or returns it with a reason. |
| Data collection | The executive records the visit, measurements and source register. **Check data** runs deterministic checks. A pass enables **Submit** for that revision. |
| Report review | A successful submission locks one accepted inspection. Rovo prepares the working report. The reviewing officer edits it and selects **Submit report**. |
| Submitted | The office can retrieve the filed PDF and record delivery. |
| Closed | The case retains its accepted inspection, report and delivery receipt. |

Open **VAL-7 → Appraisal case → Report** in the private development project to try the officer’s working document. On this fictional case, Rovo read the two Juniper formats, the executive supplied the required roof-access observation, and the officer saved edits to a heading and a table cell. The issue is in **Report review**. [Open VAL-7](https://one-atlas-fjtu.atlassian.net/browse/VAL-7) · [Firm’s field format](https://one-atlas-fjtu.atlassian.net/wiki/spaces/AADK/pages/4030478) · [Firm’s report format](https://one-atlas-fjtu.atlassian.net/wiki/spaces/AADK/pages/4194305) · [Open the Forge workspace](https://one-atlas-fjtu.atlassian.net/jira/software/projects/VAL/apps/27484213-a3e7-4186-aac2-54d8b586a32f/8fd966dd-ecf3-4bc6-a167-35e2be2d8e0b)

Open **VAL-8 → Appraisal case → Case document** to try the field stage. It is in **Data collection** with eleven fictional exhibits and one outstanding required answer. In **6 Documents and observations**, fill in **Roof access** and choose **Check data**. A pass makes **Submit** available. Submitting advances this practice case to officer review. [Open VAL-8](https://one-atlas-fjtu.atlassian.net/browse/VAL-8)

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

## Implementation

- `skills/` contains the two original appraisal skills and reference material from the sibling appraiseAI project. `scripts/build-knowledge.mjs` builds their text-only native Rovo packs and the shared, paginated Knowledge Brain index.
- `src/formats.js` reads and pins the firm’s Confluence formats. `src/field-handoff.js` defines the evidence register, measurements and answers. `src/valuation/` routes requester forms, reconciles source-backed quantities and rates, and assembles the editable report.
- `src/model.js`, `src/workflow.js` and `src/checks.js` handle stages and the receipt for a checked field revision. `src/drafting.js` and `src/report.js` bind both Rovo requests to the case. `src/report-document.js` validates the rich document used by the editor and PDF converter.
- `src/service.js` enforces caller, project, issue, ownership and revision checks. It records pending Jira writes and reconciles retries. The Rovo action calls the same permission-checked case reader.
- `src/store.js` commits the case revision with its new inspection snapshots, audit pages and generated PDF through Forge storage transactions. Jira holds original attachments and correction subtasks.
- `ui/` contains the embedded project page, setup wizard and case panel. `scripts/` contains the build and local preview entry points. The supplied HTML mockup is preserved as the reference design.

Milestone exit criteria and the remaining cloud checks are in [MILESTONES.md](MILESTONES.md).
