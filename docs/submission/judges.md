# Test appraise.ai on your own Jira Cloud site

[Install appraise.ai for judging](https://visirion07.github.io/appraiseAI/install/?codegeist=2026) · [Marketplace listing](https://marketplace.atlassian.com/apps/1697604554) · [Rovo rule](#3-enable-the-rovo-rule) · [Sample request](#4-create-a-valuation-without-email) · [Sample email](#7-test-gmail-intake-optional) · [Confluence pages](#8-connect-confluence-to-knowledge-brain-optional) · [Troubleshooting](#troubleshooting)

Use the **Codegeist installation** above for the test. The Marketplace link is a separate listing. Follow one fictional bank request from assignment to a filed PDF. Leave out one photograph to see how a field executive can catch a gap before leaving the property.

**Steps 1–6** use your own Jira Cloud site with Rovo agents and Jira Automation enabled. A site admin installs the app. One project admin can play the office manager, field executive and reviewing officer. Use your own Atlassian login and fictional data. You can complete the walkthrough without access to our site, a separate app password, an API key, Gmail or Confluence.

**If a setup agent is helping**, give it steps 1–3 and, if you want custom guidance, step 8. Use the project, account and page IDs from your own site. Leave permission approvals to the admin. Enable the Rovo rule before creating the first case.

<a name="1-install-and-set-up-one-office"></a>

## 1. Install and open the app

1. As a site admin, open the [Codegeist installation page](https://visirion07.github.io/appraiseAI/install/?codegeist=2026) and select **Get app → Choose a site**. Choose your test site, review the permissions and click **Install** for Jira. Connect Confluence on the same site if you plan to try step 8.
2. Create or open a team-managed Kanban project. Jira may call it a **space**. Enable **Task**, **Subtask** and attachments. Use a project admin account that can create, edit, assign and transition work items, upload attachments and be assigned a Task.
3. In the project's tab bar, select **Add to navigation → Apps → appraise.ai → Add to navigation**. Open **appraise.ai** and allow access if prompted. A new project opens **Set up appraise.ai**.

## 2. Set up one office

Select **Continue** after each screen.

| Screen | Values for this test |
| --- | --- |
| Firm details | Enter `Northstar Property Valuations` and select `sq ft`. |
| Jira project | Choose **Task** for valuations and **Subtask** for corrections. |
| Workflow | Map **New request** to **To Do**. Map **Assigned**, **Data collection** and **Report review** to **In Progress**. Map **Submitted** and **Closed** to **Done**. Use equivalent statuses if yours have different names. |
| Knowledge sources | Confirm **Built-in library ready**. Leave page IDs and firm formats blank for the first run. A disconnected Confluence status is expected on a Jira-only installation. To include your own guidance in the first case, follow [step 8](#8-connect-confluence-to-knowledge-brain-optional) before intake. |
| Inspection templates | Enter `Meridian Bank` in **Requester profile** and enable **Vacant land**. |

On **Team permissions**, use the same Jira account for all three roles.

1. Enter your name in **Find a Jira user**, click **Find users** and select yourself in **Person to add**.
2. Click **Add office**. Enter `Jaipur` in **Office location** and `Jaipur, 302021` in **Office PINs or areas**. Leave **Office coordinates** blank.
3. Click **Add selected employee**. Set **Employee role** to **Both** and enter `Jaipur, 302021` in **Field coverage**.
4. Under **Reviewing officers**, click **Add me**. Select **Continue**, review the setup summary and click **Test and activate**. The valuation workspace should open.

<a name="2-enable-the-rovo-rule-before-creating-a-case"></a>

## 3. Enable the Rovo rule

Create one rule in this project **before intake**. It runs twice, first to draft a visit brief at assignment and later to draft the report after inspection. Without the rule, the case waits for its brief.

Open **Project settings → Automation → Create rule** and start from scratch. Use the reviewing officer's account for both the agent and app connections.

1. Choose the **Field value changed** trigger, select **Labels** and allow any change.
2. Add a **Smart values condition**. Set the first value to `{{issue.labels.join(",")}}`, choose **contains**, and set the second value to `appraise-rovo-production`.
3. Add **Use agent** and select **Appraisal Report Agent (Prod)**. Copy the following message exactly, including the braces.

   ```text
   Prepare the pending appraisal document for {{issue.key}}. Read the appraisal drafting task for this issue and use the named skill, pinned firm format and applicable knowledge sources. Return its exact draftReference on the first line and the requested JSON on the following lines. For valuation reports, use plain prose inside each section value. The app adds headings and tables. Omit Markdown formatting.
   ```

4. Immediately after **Use agent**, add **Save Rovo appraisal draft**. Choose the production action if multiple environments appear. Jira may omit **(Prod)** in search results. Select **Connect** if prompted.
5. Set **Jira case key** to `{{issue.key}}` and **Rovo draft** to `{{agentResponse}}`. Name the rule `Prepare appraisal documents`, save it and turn it on.

<a name="3-create-a-request-by-hand"></a>

## 4. Create a valuation without email

Select **appraise.ai → Create valuation → Use fictional request**. Check the prefilled fields and change them to match this sample, including the property type and inspection instructions.

```text
Requester / bank: Meridian Bank
Request reference: MB-DEMO-024
Applicant: Ananya Example
Property identifier: Jaipur / Plot 42
Property address: 42, Vaishali Nagar, Jaipur
Inspection territory: Jaipur
Property PIN / ZIP code: 302021
Property type: Vacant land
Valuation family: Land
Valuation purpose: Mortgage valuation
Request source: Bank portal
Asset scope and exclusions: Land only. Exclude improvements.
Inspection instructions: Confirm measurements at the site.
```

1. Leave **Historical Jira issue key** blank. For repeat tests, use a new request reference and property identifier.
2. Select **Mark ready for processing**, then **Create** in Jira's work item dialog.
3. Open **My assignments** and select the new case. Expect **Assigned** with your name. You can also open the **Appraisal case** panel on the new Jira work item.
4. Open **Case document**, review the Rovo brief and select **Accept and start inspection**.

<a name="4-catch-a-missing-photograph"></a>

## 5. Check the inspection and ask Rovo

Enter these fictional observations. Answer any extra questions in the brief.

| Step | Fictional values |
| --- | --- |
| Visit verification | Choose today's date and **Full access**. Enter `Owner` for the person present and `42, Vaishali Nagar, Jaipur` for the address at site. Check **Property identity verified**. |
| Property and site | Enter plot `42` and access via a `30 ft public road`. Enter north `Plot 43`, south `Public road`, east `Plot 44` and west `Plot 41`. |
| Measurements | Select **sq ft**. Enter plot length `40` and plot width `30`. Enter the observed area of `1200` in **Plot area**. Select **Physical measurement**. |
| Documents and observations | Enter `Fictional plan seen` for documents and `Boundaries match the fictional plan.` for observations. |

Save these three public sample JPEGs locally or use three distinct, non-sensitive test photos. The sample images are synthetic. The valuation covers the land only.

[Approach road](https://raw.githubusercontent.com/visirion07/appraiseAI/main/scripts/fixtures/juniper/photos/approach-road.jpg) · [Boundary / measurement](https://raw.githubusercontent.com/visirion07/appraiseAI/main/scripts/fixtures/juniper/photos/boundary.jpg) · [Front elevation](https://raw.githubusercontent.com/visirion07/appraiseAI/main/scripts/fixtures/juniper/photos/front-elevation.jpg)

1. In **Photographs**, use **Upload photo** for **Approach road** and **Boundary / measurement**. Leave **Front elevation** empty.
2. Select **Check data**. Expect **Required photographs missing**. The **Submit** action should be unavailable.
3. Select **Ask Valuation Context Agent**. Ask “What evidence is missing on this case, and which source requires it?” Review the cited sources.
4. Add **Front elevation**, resolve any remaining findings and select **Check data → Submit**. The Appraisal Report Agent prepares an editable report from the submitted inspection.

**If upload fails**, select **Save draft**. Open the Jira work item and choose **Add attachment → Upload**. Return to appraise.ai, select **Refresh** and choose **Use Jira attachment** for each category. Keep **Front elevation** unassigned for the first check.

<a name="5-review-and-file-the-pdf"></a>

## 6. Review and file the PDF

1. As the field executive, open **Report**. Add `Boundaries checked.` to a paragraph and select **Save draft**. Complete the four field checks and choose **Send to office for review**.
2. As the reviewing officer, open **Review queue → the same case → Report**. Confirm the field edit, review the exhibits and add `Officer reviewed the exhibits.` Select **Save draft**, complete the four officer checks and choose **Submit report**.
3. Choose **Get report PDF v1 → Download report v1** or **Open attached PDF**. Check the PDF for both edits and all three exhibits. Open **Activity** to verify the handoffs. Filing the report does not email a bank.

<a name="optional-email-intake"></a>

## 7. Test Gmail intake (optional)

**Codegeist testers can skip this step.** This installation uses [manual intake in step 4](#4-create-a-valuation-without-email). Live Gmail is not configured for this copy. To preview mailbox intake, use the [local simulation](#test-without-gmail-access). The example below applies only to a separately configured installation.

### Connect a test mailbox

1. In **appraise.ai → Mailbox**, copy the **OAuth redirect URL**. Each Jira installation has its own [Forge callback URL](https://developer.atlassian.com/platform/forge/runtime-reference/web-trigger-api/). Privately send our team only that URL so we can register it on the production Google OAuth client. Never send passwords or tokens. **OAuth client configured** only confirms that Forge has the client credentials.
2. Once the callback is registered, a project admin selects **Mailbox → Google Gmail → Connect mailbox**. Review the [privacy policy](https://visirion07.github.io/appraiseAI/privacy.html) and the Gmail read/modify permission. Authorize only a test account containing fictional mail.
3. Return to Jira and select **Refresh mailbox status**. Confirm the mailbox is connected.

The Google OAuth app is in production. Google may still show an [unverified app warning](https://support.google.com/cloud/answer/15549945?hl=en) or restrict sign-in for the Gmail permission. If registration is pending or access is blocked, continue with the manual case or the local simulation below.

### Send a sample email

Send the following message to the connected inbox, either directly or as an inline forward. Use the first line as the subject and the remaining lines as the message body.

```text
Subject: Valuation request MB-MAIL-043

Request reference: MB-MAIL-043
Requester: Meridian Bank
Applicant: Fictional Homeowner
Property address: 43 Example Road, Jaipur 302021
Property ID: Jaipur / Plot 43 Mail Demo
Property type: Vacant land
Valuation family: Land
Purpose: Mortgage valuation
Inspection territory: Jaipur
PIN code: 302021
```

1. Create the Gmail label `ready-for-processing` if needed and apply it to the received message. In Jira, select **Mailbox → Poll now** or wait for the five-minute poll.
2. Check **Summary** for one assigned case and Gmail for the added `processing` label. Poll again. The same message should not create a duplicate case.
3. To test a missing field, send a **new thread** with a new subject, reference and property ID. For example, use `MB-MAIL-044` in the subject and reference and `Jaipur / Plot 44 Mail Demo` as the property ID. Omit the entire `Purpose` line. Apply the same Gmail label and poll again.
4. Open **Review queue** and select the ticket marked **Waiting for office input**. Check that the other fields are populated. Enter `Mortgage valuation` in **Valuation purpose** and select **Mark ready for processing** on that ticket.
5. Select **Mailbox → Disconnect mailbox** when finished.

### Test without Gmail access

For a local simulation of mailbox intake, download [the source ZIP](https://github.com/visirion07/appraiseAI/archive/refs/heads/main.zip), unzip it and open the folder containing `package.json`. With Node.js 24 and npm installed, run these commands.

```sh
npm ci
npm run dev -- --mail-demo
```

Open the printed local URL and choose **Mailbox → Poll now**. Check **Summary** for imported work and poll again to see duplicate handling. This local preview simulates the mailbox, Jira and Rovo.

<a name="connect-confluence-optional"></a>

## 8. Connect Confluence to Knowledge Brain (optional)

A site admin can connect Confluence during installation. To connect later, open [Atlassian Administration](https://admin.atlassian.com/), select the site where Jira is installed and choose **Connected apps → appraise.ai → View app details**. Connect Confluence on that site. Each installation needs its own connection. See [Atlassian's installation guide](https://support.atlassian.com/organization-administration/docs/installing-and-managing-app-access/).

### Publish four sample pages

Create four separate pages in Confluence on that same site. Use the title after each letter and paste the text below it into the page body as editable text. Grant the tester and the Jira Automation connection account view access. Publish each page and copy the numeric ID after `/pages/` in its URL.

#### A. Northstar | Site visit SOP

```text
Verify the plot number with the owner. Record attendance, road width, all four boundaries and measurement method. Photograph the approach, frontage and boundary before leaving.
```

#### B. Meridian Bank | Vacant land guidance

```text
Report land only in sq ft. State the plot dimensions and road access. Exclude improvements. Flag conflicting measurements for officer review. Do not invent a market rate.
```

#### C. Meridian Bank | Inspection form

```text
Site observations
Required: Plot boundary material
```

Apply **Heading 2** to `Site observations`. Keep the line beginning with `Required:` as its own normal paragraph. This creates a required inspection question.

#### D. Meridian Bank | Officer report

```text
Applicant: {{applicant}}
Property: {{property}}
Inspection findings
{{section}}
```

Apply **Heading 2** to `Inspection findings`. Keep the other lines as separate normal paragraphs with the double braces intact. The app fills in the applicant and address, and Rovo supplies the findings under the heading.

### Map the pages in Jira

1. In **Configuration → Knowledge sources**, select **Check connection** while the page fields are blank.
2. Enter page A's ID in **Firm SOP page ID** and page B's ID in **Requester guideline page ID**. The requester profile from step 2 should be `Meridian Bank`.
3. Under **Firm document formats**, click **Add document format** twice. Use the two rows below. Leave **Branch** and **Program** blank for both.

   | Document type | Format page ID | Requester | Property type |
   | --- | --- | --- | --- |
   | Field case document | Page C's numeric ID | Meridian Bank | Vacant land |
   | Officer report | Page D's numeric ID | Meridian Bank | Vacant land |

4. Select **Check pages** and confirm the four titles and versions. If a page is unavailable, check the site connection, page ID, publication status and view permissions. Choose **Test and activate** to save, then open **Knowledge Brain** to review the sources.
5. Create a fresh case using [step 4](#4-create-a-valuation-without-email) with a new reference and property identifier. Existing cases retain the sources and format versions selected at intake. Enter `Brick wall` for **Plot boundary material** during inspection. After submission, check that **Inspection findings** appears in the report.

## Troubleshooting

| Symptom | What to check |
| --- | --- |
| **Using the built-in library** | The project has no linked Confluence pages. Expand **Read the field and valuation knowledge sources** to browse the library or choose **Set up Confluence** as a project admin. |
| **Waiting for Rovo** for more than two minutes | Open the rule's Automation audit log. Check the **Labels** condition, **Use agent**, **Save Rovo appraisal draft** and the reviewing officer's permissions. Fix the rule, refresh the case and select **Retry case preparation** or **Retry drafting**. |
| **Use agent** is missing | Check that Rovo agents and Jira Automation are enabled and accessible to the account on your site. |
| The case is unassigned | In **Team permissions**, check that the employee role is **Both** and that the office and field coverage include `Jaipur, 302021`. Confirm the case PIN is `302021` and the user can be assigned a Task. |
| **Jira update pending** | Check assignment, attachment and workflow transition permissions. Choose **Retry Jira update** on the same ticket to avoid creating a duplicate. |
