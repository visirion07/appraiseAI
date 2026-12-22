# Test appraise.ai in Jira

Walk one fictional valuation from a bank request to a filed PDF. Deliberately leave out one photograph to see how the field executive can catch a gap before leaving the site.

**You'll need** a Jira Cloud test site with Rovo agents and Jira Automation enabled. A site admin installs the app. One project admin can play the office, field and reviewer roles. Use your own Atlassian login. There is no separate app password, API key or mailbox to connect.

**For the quickest test**, use the built-in library and skip Confluence setup. The field checklists, report forms and missing-photo check work in Jira alone. Enable the [Rovo rule](#2-enable-the-rovo-rule-before-creating-a-case) before intake. To see your own guidance in Knowledge Brain, follow [Connect Confluence](#connect-confluence-optional).

## 1. Install and set up one office

1. Open the [appraise.ai installation page](https://visirion07.github.io/appraiseAI/install/) and select **Get app → Choose a site**. Select a test site you administer, review the permissions and click **Install**. Jira is required. Confluence is optional. Use a team-managed Kanban project with Task and Subtask, attachments enabled, and permission to create, edit, assign and transition work items. Make sure you can be assigned a Task.
2. In the project's tab bar, select **Add to navigation → Apps → appraise.ai → Add to navigation**. Open **appraise.ai** and allow access if prompted. A new project opens **Configuration**.
3. Use **Continue** through these screens, then select **Test and activate**.

| Screen | Values for this test |
| --- | --- |
| Firm details | Enter `Northstar Property Valuations` and select `sq ft`. |
| Jira project | Choose **Task** for valuations and **Subtask** for corrections. |
| Workflow | Map **New request** to To Do. Map **Assigned**, **Data collection** and **Report review** to In Progress. Map **Submitted** and **Closed** to Done. Use equivalent statuses if yours have different names. |
| Knowledge sources | Look for **Built-in library ready**. Leave the page IDs and firm formats blank and select **Continue**. A disconnected Confluence status is expected on a Jira-only install. |
| Inspection templates | Enter `Meridian Bank` as the requester profile and enable **Vacant land**. |
| Team permissions | Search your name with **Find users** and select yourself in **Person to add**. Choose **Add office**, name it `Jaipur` and enter `Jaipur, 302021` in **Office PINs or areas**. Click **Add selected employee**, select **Both** and enter `Jaipur, 302021` in **Field coverage**. Under **Reviewing officers**, click **Add me**. |

## 2. Enable the Rovo rule before creating a case

This one rule prepares both the inspection brief and the report. It runs twice during the walkthrough. Without it you can explore the workspace and create a request, but the inspection will wait for its brief.

In the Jira project's **Settings → Automation**, create a rule from scratch. Use the reviewing officer's account for the agent and app connections.

1. Choose the **Field value changed** trigger, select **Labels** and allow any change.
2. Add a smart values condition. Set the first value to `{{issue.labels.join(",")}}`, choose **contains**, and set the second value to `appraise-rovo-production`.
3. Add **Use agent**, select **Appraisal Report Agent (Prod)** and paste the following message.

   ```text
   Prepare the pending appraisal document for {{issue.key}}. Read the appraisal drafting task for this issue and use the named skill, pinned firm format and applicable knowledge sources. Return its exact draftReference on the first line and the requested JSON on the following lines. For valuation reports, use plain prose inside each section value. The app adds headings and tables. Omit Markdown formatting.
   ```

4. Search for **Save Rovo appraisal draft** and add it immediately after the agent. Choose **(Prod)** if Jira lists multiple environments. Jira may omit the suffix in the search results. If prompted, select **Connect** with the reviewing officer's account. Keep **Jira case key** as `{{issue.key}}` and **Rovo draft** as `{{agentResponse}}`. Save and turn on the rule.

## 3. Create a request by hand

Open **appraise.ai → Create valuation → Use fictional request**. Keep the sample address and reference. Select **Bank portal**, **Vacant land** and valuation family **Land**. Enter `Jaipur` for the territory and `302021` for the PIN. Set the scope to `Land only. Exclude improvements.` and the inspection instructions to `Confirm measurements at the site.` Leave the historical Jira issue blank.

Select **Mark ready for processing**. Confirm **Create** in Jira's work item dialog. The new case should be assigned to you. Open **Case document → Accept and start inspection**. Once the Rovo brief arrives, complete these fields.

| Step | Fictional values |
| --- | --- |
| Visit verification | Today, **Full access**, `Owner`, `42, Vaishali Nagar, Jaipur`. Check **Property identity verified**. |
| Property and site | Plot `42`, access `30 ft public road`. Enter north `Plot 43`, south `Public road`, east `Plot 44`, west `Plot 41`. |
| Measurements | Select **sq ft**. Enter length `40`, width `30`, plot area `1200` and **Physical measurement**. |
| Documents and observations | Enter `Fictional plan seen` and `Boundaries match the fictional plan.` Complete any required questions shown in the brief using fictional information. |

## 4. Catch a missing photograph

Save these three synthetic images locally. They are test files from the sample property. The valuation scope covers the land only.

[Approach road](../../scripts/fixtures/juniper/photos/approach-road.jpg) · [Boundary / measurement](../../scripts/fixtures/juniper/photos/boundary.jpg) · [Front elevation](../../scripts/fixtures/juniper/photos/front-elevation.jpg)

1. In **Photographs**, use **Upload photo** under the first two matching categories. Leave **Front elevation** empty.
2. Select **Check data**. Look for **Required photographs missing**. **Submit** stays unavailable. Select **Ask Valuation Context Agent** to ask which evidence is missing and see the source.
3. Add the front elevation, resolve any remaining findings, then select **Check data → Submit**. Rovo now prepares an editable report from the submitted inspection.

If the file picker doesn't open, save the inspection draft. Open the Jira work item and choose **Add attachment → Upload** to attach the three files. Return to the case and select **Refresh**. In **Photographs**, use **Use Jira attachment** to match each file to its category. Leave the front elevation unassigned until after the first check.

## 5. Review and file the PDF

Open **Report**. Read the draft, edit a paragraph and complete the four field checks. Choose **Send to office for review**. Reopen the case from **Review queue** if needed. As the officer, review the edits and exhibits, complete the four officer checks and select **Submit report**. Choose **Get report PDF v1 → Download report v1**. Check the PDF for your edit. **Activity** records the handoffs. Filing a report does not email a bank.

## Optional email intake

Use **Create valuation** for the full walkthrough on a new site. Gmail is optional. To try email intake without granting mailbox access, follow **Test without Gmail access** below.

Google lists the OAuth app as **In production**. Google has yet to verify the restricted Gmail permission, so users may see an [unverified app warning](https://support.google.com/cloud/answer/15549945?hl=en) or encounter sign-in restrictions.

Each Jira installation has its own [Forge callback URL](https://developer.atlassian.com/platform/forge/runtime-reference/web-trigger-api/). The demo site's callback is registered. For any other site, the app owner must first register the exact **Mailbox → OAuth redirect URL** on the production Google OAuth client. **OAuth client configured** only confirms that Forge has the client credentials.

On a registered site, a project admin can select **Mailbox → Google Gmail → Connect mailbox**. Use a dedicated test mailbox with fictional data and review the [privacy policy](https://visirion07.github.io/appraiseAI/privacy.html) before granting access. Return to Jira and select **Refresh mailbox status**. Use a fresh reference for this fictional request.

```text
Request reference: MB-MAIL-042
Requester: Meridian Bank
Applicant: Fictional Homeowner
Property address: 42 Example Road, Jaipur
Property ID: Jaipur / Plot 42 Mail Demo
Property type: Vacant land
Purpose: Mortgage valuation
Inspection territory: Jaipur
PIN code: 302021
```

Apply the Gmail label `ready-for-processing` to the example after connecting. Choose **Poll now** in Jira or wait for the five-minute poll. Check **Summary** for the new work item and Gmail for the added `processing` label. Polling again should reuse the same intake. Choose **Disconnect mailbox** to stop polling.

**Test without Gmail access.** Download [the source ZIP](https://github.com/visirion07/appraiseAI/archive/refs/heads/main.zip), unzip it, and use Node.js 24 with npm in the folder containing `package.json`. Run `npm ci`, then `npm run dev -- --mail-demo`. Open the printed local URL and choose **Mailbox → Poll now**. Check **Summary** for imported work and poll again to see duplicate handling. This local preview simulates the mailbox, Jira and Rovo.

## Connect Confluence (optional)

1. A site admin can connect Confluence during installation. To connect it later, open [Atlassian Administration](https://admin.atlassian.com/), select the site where Jira is installed and open **Connected apps → appraise.ai → View app details**. Connect Confluence on that site. Each installation needs its own connection. [Atlassian's installation guide](https://support.atlassian.com/organization-administration/docs/installing-and-managing-app-access/)
2. On that site's Confluence, publish a fictional procedure such as “Record all four boundaries and who was present at the visit.” Give the tester and the Jira Automation connection account permission to view it. Copy the number after `/pages/` from the published page URL. Your test site has its own pages and IDs.
3. In **Configuration → Knowledge sources**, select **Check connection** with the fields blank. Enter the number in **Firm SOP page ID**. For bank-specific guidance, add a second published page in **Requester guideline page ID**. It applies to the requester named under **Inspection templates**.
4. Select **Check pages** and confirm each title and version. If a page is unavailable, check the site connection, ID and view permissions. Select **Test and activate** to save, then open **Knowledge Brain** to see the excerpts. Create a new case to use the new guidance. Existing cases keep the source IDs selected at intake.

For a custom inspection form, publish a separate page with headings and a paragraph such as `Required: Plot boundary material`. Under **Firm document formats**, add a **Field case document** with its numeric page ID. Check the pages and activate again.

## Troubleshooting

- **Using the built-in library** means the project has no linked Confluence pages. Expand **Read the field and valuation knowledge sources** to browse the library, or choose **Set up Confluence** as a project admin.
- **Waiting for Rovo** after two minutes? Check the rule's audit log, its Labels condition, both actions and the reviewing officer's permissions. After fixing the rule, refresh and use **Retry case preparation** or **Retry drafting**. If **Use agent** is missing, check your site's Rovo and Automation access.
- **Jira update pending** means a Jira operation needs attention. Check assignment, attachment and workflow permissions, then select **Retry Jira update** on the existing case. Reuse that case to avoid duplicate requests.
