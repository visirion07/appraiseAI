# appraise.ai privacy notice

Effective December 22, 2026 · Appraise AI · Forge evaluation release

Use fictional cases in a test Jira project when evaluating appraise.ai. You can create a request by hand. You do not need to connect your email account or provide real property, identity, banking or loan documents.

## What the app uses

- **People and assignments.** The app uses Atlassian account IDs, project permissions, team roles, office locations and field coverage to assign work and control access. It displays Jira names. Where shift-based routing is configured, it uses shifts and visible Teamwork Graph workload information to suggest assignments.
- **Cases and reports.** Data entered by a team can include names, contact details, property addresses, locations, measurements, photographs, attachments, report text, reviews, delivery references and the history of who took each action. The app uses these records to check an inspection, prepare a report and support review.
- **Knowledge and AI.** When configured, the app reads selected Confluence templates and guidance and linked Jira records. It saves the selected formats and relevant source references with the case. Jira Automation and Rovo can process case details, inspection findings, exhibit descriptions and selected guidance to prepare documents and answer questions. The case team decides which conclusions to adopt.

## Storage and access

Atlassian hosts the app on Forge. Forge storage holds project configuration, case records, inspection versions, document content, filed reports and activity history. Jira holds work items, comments and original attachments. Jira permissions control access to Jira content, and app roles also control access to the case in appraise.ai. Material copied into the case can remain available to the authorized case team even if access to the original page later changes. A downloaded report is a separate copy controlled by the person who downloaded it.

Appraise AI can use Forge app logs to troubleshoot failures when your site allows log access. For example, a failed mailbox poll can log the processing step, a general reason, HTTP status and code locations. Site administrators can review the logs and manage vendor access in Atlassian Administration.

## Optional mailbox access

Where the provider is configured, an administrator can connect a Gmail or Microsoft 365 mailbox using OAuth. The provider grants read and modify permissions across that mailbox. Google's [gmail.modify permission](https://developers.google.com/workspace/gmail/api/auth/scopes) also allows composing and sending messages. The intake workflow does not send mail.

During Gmail sign-in, Google returns a temporary authorization code or a denial to a shared appraise.ai callback hosted on Forge. That callback routes an encrypted response through your browser to the installation that requested access. The response expires within one minute. The shared callback does not store it. Only the requesting installation exchanges the code with Google and saves the resulting mailbox connection.

The app uses the `ready-for-processing` label or category to select mail for intake and adds `processing` after recording the result. It uses provider APIs to read mailbox and message metadata, tagged conversations and supported files. A conversation may contain untagged material. The app selects tagged messages for import.

Sender and recipient information present in imported content, subject lines, message excerpts, identifiers and attachments may become part of a case in Jira and Forge. The app keeps access and refresh tokens in Forge secret storage. Use a dedicated test mailbox with fictional data. Disconnecting in **Mailbox** stops polling and removes the active stored grant. You can also revoke access at the provider. Disconnecting does not remove previously imported records.

## Retention, removal and questions

Closing a case preserves its records and report. The app does not automatically expire individual cases. Your site administrator manages access to Jira and Confluence records and can remove test issues and attachments. Deleting a Jira issue alone does not erase the separate Forge records. After uninstalling the app, Forge-hosted data follows [Atlassian’s data lifecycle](https://developer.atlassian.com/platform/forge/storage-reference/hosted-storage-data-lifecycle/). Jira, Confluence, mailbox content, automation history and downloaded copies have their own retention settings.

For access, correction or removal requests, contact your Atlassian site administrator first. For app support, use [Appraise AI support](https://github.com/visirion07/appraiseAI/issues). Issues are public. Request a private follow-up for a data concern and leave names, addresses, case details, credentials and attachments out of the public issue.
