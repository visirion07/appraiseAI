# appraise.ai for Forge

A Jira project page and issue panel for a property valuation firm. The assigned field executive checks a draft against the inspection brief, Jira originals, Confluence guidance and historical measurements. A passing draft can be submitted once. Acceptance requests a report from the Appraisal Report Agent in Rovo. The responsible officer edits the narrative and submits the reviewed PDF in Jira. The office can record actual delivery and close the case.

The private **Appraise AI Demo** workspace (`VAL`) contains an editable Rovo report in **VAL-4** and an archived report in **VAL-2**. In the project workspace choose **Review queue → VAL-4** to review the draft. **Case document** shows the locked inspection that supplied its measurements and exhibits. [Open the Forge workspace](https://one-atlas-fjtu.atlassian.net/jira/software/projects/VAL/apps/27484213-a3e7-4186-aac2-54d8b586a32f/8fd966dd-ecf3-4bc6-a167-35e2be2d8e0b) · [Officer review VAL-4](https://one-atlas-fjtu.atlassian.net/browse/VAL-4) · [Closed case VAL-2](https://one-atlas-fjtu.atlassian.net/browse/VAL-2)

## Run on a laptop

Use Node.js 24 and npm. The local preview uses the same UI, application service, permission checks and workflow as the Forge build. In-memory adapters supply fictional Jira, Confluence, storage and assignment data. Restarting the preview resets its records.

```sh
npm ci
npm run verify
npm run test:browser
npm run dev -- --demo
```

Open the case link printed in the terminal. The seeded case is an editable draft with a failed data check. Select the field executive and open **Case document → Data checks** to see the two missing interior photographs. **Complete fictional inspection** supplies those photographs and a measurement explanation for the 1,450 sq ft observed against the historical 1,320 sq ft. Choose **Check data**, then **Submit**. Choose the office reviewer to edit the narrative, complete its four checks and submit the report. The local server supplies a labeled fixture response in place of a live Jira Automation run. To exercise the seven-step setup wizard from an empty project, use `npm run dev`. The server listens on loopback.

The browser test uses installed Chrome or Chromium. Set `CHROME_PATH` to the executable if it is outside the locations detected by the test. `npm run verify` runs the automated checks, builds the production Custom UI and validates the manifest and backend exports. The real Jira build uses the Forge bridge and the caller's Atlassian identity.

## Install on an Atlassian development site

1. Sign in with the Forge CLI as a contributor to **appraise.ai** in the **Appraise AI** Developer Space. The manifest contains its registered app ID. Use this ID for subsequent deployments and installs. A fresh `forge register` creates a separate app with its own environments and storage.
2. Run `npm run verify`, `forge lint -e development` and `forge deploy -e development`.
3. Run `forge install -e development -p jira -s YOUR-SITE.atlassian.net`. To use Confluence sources, connect Confluence on the same site through Connected Apps or run `forge install -e development -p confluence -s YOUR-SITE.atlassian.net`. [Atlassian multi-app setup](https://developer.atlassian.com/platform/forge/build-an-app-compatible-with-confluence-and-jira/)
4. Open the Jira space that will hold the valuation issues. For a new demo space, the team-managed Kanban template includes Task and Subtask. In the space's tab bar, select **Add to navigation → Apps → appraise.ai → Add to navigation** and open the new tab. A project administrator chooses the work type, correction subtask type, stage mapping, units, property templates, firm sources and people. Assign a field executive and a reviewing officer for acceptance testing. Jira project administrators can configure and review. Each field edit also requires ownership of the active inspection.
5. Enable Jira attachments and use a workflow with reachable mapped statuses. The six current stages can share Jira statuses. Configure the demo project's permissions for creating issues and subtasks, editing due dates, assigning work and transitioning it. The app verifies the current user's access to issues and sources. A failed Jira write appears on the case with a retry action.
6. To open the appraisal panel by default, a Jira administrator can open a ticket, select **View app actions → Appraisal case**, then choose **⋯ → Show for all work items** on the panel. This setting is enabled on the development site.

For automatic reports, create one project Automation flow. Use **Field value changed** on **Labels** and a **{{smart values}} condition** checking that `{{issue.labels.join(",")}}` contains `appraise-rovo-requested`. Add **Use agent**, choose **Appraisal Report Agent** and enter “Draft the appraisal report for {{issue.key}} using its accepted inspection. Return the draft reference on the first line, then the narrative.” Add **Save Rovo appraisal draft** with `{{issue.key}}` and `{{agentResponse}}`. Connect both actions as a user who can review cases in that project and enable the flow. The agent reads the locked inspection. The receiver saves its response once even when Jira repeats an event. [Atlassian Automation actions](https://support.atlassian.com/cloud-automation/docs/jira-automation-actions/#Use-Rovo-agent)

After installing both products, run `APPRAISE_SITE=YOUR-SITE.atlassian.net npm run test:cloud` with the signed-in Forge CLI. This reads Atlassian's installation records, checks the deployed Jira and Rovo modules and their handlers, and verifies that the appraisal storage index is active. Use the cloud acceptance case below to test the workflow with actual Jira users.

## Configure the demonstration sources

Use fictional data on the development site. Record the IDs of two readable Confluence pages in **Configuration → Knowledge sources**.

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
2. Check a configured field executive's Teamwork Graph workload and assign the inspection. The graph call reads up to 25 work items visible to the caller and indicates whether more exist. [Teamwork Graph curated queries](https://developer.atlassian.com/platform/teamwork-graph/curated-queries/)
3. As the field executive, accept the visit, record **1,450 sq ft** on the **Physical measurement** basis and upload the photographs. Leave **Living room** and **Bedroom** missing and choose **Check data**. Both missing originals appear in the case document and the draft remains editable. The app accepts original files through the Jira browser bridge or lets the executive classify attachments already on the issue. [Jira bridge](https://developer.atlassian.com/platform/forge/apis-reference/ui-api-bridge/requestJira/)
4. Add the two missing photos, record the floor measurements and explain the extension. Choose **Check data** again. A pass makes **Submit** available for that exact draft. An edit to a field, caption or exhibit requires another check. Submission checks current source revisions and evidence, locks one case document and returns the case to the office. **Ask Valuation Context Agent** is available in the case document on a Rovo-enabled site. Existing cases with open correction subtasks finish their review there. [Rovo bridge](https://developer.atlassian.com/platform/forge/apis-reference/ui-api-bridge/rovo/)
5. Open the case as its officer. **Report review** opens the Rovo draft linked to the accepted inspection. Edit **Report narrative**, choose **Save edits**, then reopen it and confirm the change persisted. Complete the four officer checks and choose **Submit report** to file the final PDF in Jira. The same officer reviews and submits it.
6. Use **Get report PDF** to download the filed version. Record the delivery recipient, channel and reference after a delivery takes place. Verify delivery and close the case. Confirm that the same PDF downloads after closure.

For judge distribution, verify an installation on a second site, deploy the approved release to production and enable sharing in the developer console. Record the working cloud flow in a public YouTube demo under five minutes. [Forge distribution](https://developer.atlassian.com/platform/forge/distribute-your-apps/#start-sharing-your-app) · [Codegeist submission rules](https://codegeist2026.devpost.com/rules)

## Implementation

- `src/model.js` and `src/workflow.js` define templates, permissions and case stages. `src/report.js` binds the Rovo draft and officer submission to the accepted inspection. `src/checks.js` validates field data and ties each pass to its source revisions.
- `src/service.js` enforces caller, project, issue, ownership and revision checks. It records pending Jira writes and reconciles retries. The Rovo action calls the same permission-checked case reader.
- `src/store.js` commits the case revision with its new inspection snapshots, audit pages and generated PDF through Forge storage transactions. Jira holds original attachments and correction subtasks.
- `ui/` contains the embedded project page, setup wizard and case panel. `scripts/` contains the build and local preview entry points. The supplied HTML mockup is preserved as the reference design.

Milestone exit criteria and the remaining cloud checks are in [MILESTONES.md](MILESTONES.md).
