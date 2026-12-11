# appraise.ai
## Product concept and end-user workflow

**Positioning:** The knowledge-aware workflow intelligence layer for property valuation firms.

**Core idea:** Jira manages valuation work. appraise.ai brings a firm's institutional knowledge and historical valuation context into that work, helping reviewers and field teams identify discrepancies, missing information and conflicting records.

appraise.ai is not intended to replace existing appraisal software. It connects fragmented firm knowledge to the valuation workflow and makes that knowledge actionable.

---

## 1. The problem

Property valuation firms accumulate valuable knowledge across:

- **Confluence and internal documents:** company SOPs, bank guidelines, inspection standards, report instructions and policies.
- **Jira and operational records:** previous cases, tasks, reviewer comments, corrections, exceptions and workflow history.
- **Historical valuation data:** past property records, measurements, reports and relevant comparisons.
- **People and conversations:** expert judgement, clarifications, unwritten practices and decisions that may not yet be documented.
- **Existing appraisal software:** structured property data, calculations and completed reports.

This knowledge is fragmented. Employees repeatedly search for old instructions, ask experienced colleagues, compare previous reports manually and reconstruct why a decision was made.

### Product opportunity

Create a firm knowledge layer that connects these sources and makes relevant context available at the point of work.

---

## 2. What appraise.ai does

appraise.ai uses firm-specific context to support valuation work at important workflow stages.

It can:

1. Retrieve applicable company procedures and bank-specific requirements.
2. Find relevant historical valuation records.
3. Compare current case information with historical records and documented requirements.
4. Flag missing information, inconsistencies and potential discrepancies.
5. Explain why something was flagged and show the supporting sources.
6. Suggest a next step, such as requesting clarification or creating a correction task.
7. Capture reviewer decisions and feedback for future knowledge improvement, subject to human approval.

The agent assists with analysis. It does not independently decide the correct property value, override firm policy or approve a valuation report.

---

## 3. End-user workflow

### Step 1: A valuation request arrives

An office employee receives a request from a partner bank or an individual property owner.

They create a Jira work item with the available details:

- Client or bank
- Applicant details
- Property address and type
- Valuation purpose
- Assignment details
- Due date
- Relevant reference or loan number

The case enters the **New Request** status.

The firm's existing appraisal software can continue to handle its specialist valuation calculations and reporting functions.

### Step 2: Reviewer prepares the case

The reviewer opens the Jira case and uses the appraise.ai issue panel to run a context check.

The agent retrieves relevant information from configured sources, such as:

- Bank-specific guidelines in Confluence
- Internal SOPs and company policies
- Previous valuation cases and reports
- Historical reviewer corrections and decisions
- Similar property records, where available

The agent returns:

- Applicable firm and bank requirements
- Relevant historical records
- Missing information
- Potential inconsistencies
- Source references
- Suggested next steps

**Illustrative example**

A new assignment lists the built-up area as 1,450 sq. ft. A previous valuation record for the same property lists 1,320 sq. ft.

appraise.ai flags the mismatch, cites the previous case and recommends confirming whether the property has changed or whether the new figure is an error.

The reviewer can create a clarification task, dismiss the flag or record an explanation. The agent does not assume the historical value is correct.

Once the reviewer is satisfied, the case moves to **Ready for Assignment**.

### Step 3: Field executive receives the assignment

The field executive sees assigned cases in Jira and opens the relevant case.

They can access:

- Property and assignment details
- Inspection instructions
- Required evidence
- Bank-specific requirements
- Special notes from the reviewer

They complete the inspection and submit photographs, documents, measurements and observations.

### Step 4: appraise.ai checks submitted evidence

When inspection information is submitted, a workflow trigger starts an evidence check.

The agent compares:

1. The current assignment details.
2. The field executive's submitted information.
3. Relevant firm guidelines and historical records.

It can flag:

- Conflicting property measurements
- Missing required photographs or documents
- Differences from historical records
- Information that conflicts with documented bank or firm requirements
- Incomplete or inconsistent inspection details

Each flag should include an explanation and supporting source references.

The reviewer decides whether the issue is a genuine change, an error, an acceptable exception or something requiring clarification.

### Step 5: Corrections and resubmission

If information needs correction, the reviewer creates a Jira task and assigns it to the field executive.

The field executive updates the submission. The agent can run the check again.

Previous submissions and reviewer decisions should remain traceable.

### Step 6: Report review

After the evidence is accepted, the report is prepared using the firm's existing appraisal software or report process.

appraise.ai helps the reviewer compare the report against:

- Case details
- Submitted inspection evidence
- Bank-specific instructions
- Firm policies
- Relevant historical records

It flags discrepancies and missing information before final approval.

### Step 7: Approval and submission

An authorized person reviews and approves the final report. The case is marked **Submitted** or **Closed**, with the final status and relevant history recorded in Jira.

---

## 4. Jira workflow

Each valuation is represented by one Jira work item. Jira tracks the case, owner, due date, status, tasks and history.

Suggested workflow:

1. New Request
2. Case Review
3. Ready for Assignment
4. Assigned
5. Inspection in Progress
6. Evidence Validation
7. Corrections Required
8. Ready for Report
9. Report Review
10. Ready for Submission
11. Submitted / Closed

Not every AI check needs its own Jira status. For example, photo checks and document checks should be validation results within **Evidence Validation**, rather than separate workflow stages.

Workflow transitions and automation can trigger appraise.ai checks at appropriate points. Human review remains required for decisions and approvals.

---

## 5. Custom UI: what we need to build

Build one Forge app with a focused custom interface embedded in Jira. Do not build a separate appraisal application or recreate Jira's standard case-management UI.

### A. Jira issue panel — essential for MVP

This is the primary appraise.ai experience for an individual case.

It should show:

- Context connection status
- Relevant firm knowledge sources
- Discrepancy count and severity
- Missing requirements
- Explanation of each flag
- Source references and links
- Suggested next steps
- Actions to create a correction task, dismiss a flag or mark it reviewed

The panel is where a reviewer inspects and acts on the agent's findings.

### B. Project page or dashboard — useful addition

A firm-wide view can show:

- Cases with unresolved discrepancies
- Cases awaiting review
- Recurring discrepancy patterns
- Connected knowledge sources
- Knowledge gaps or conflicting guidance

This can follow the core issue-panel experience.

### C. Workflow transition UI — optional

Small forms or checks can appear when a user moves a case between statuses.

For example, require the reviewer to acknowledge unresolved discrepancies before moving a report to **Ready for Submission**.

### UI principle

Use Jira for case details, comments, assignments, attachments and workflow transitions. Use the custom appraise.ai UI for the differentiated experience: firm context, discrepancy analysis, evidence and source traceability.

---

## 6. Firm knowledge and data sources

The agent needs access to the firm's knowledge, but different sources require different integration approaches.

| Source | Information | Likely approach |
|---|---|---|
| Confluence | Company SOPs, bank guidelines, policies and inspection standards | Rovo knowledge sources / supported Confluence access |
| Jira | Past cases, reviewer comments, corrections, decisions and workflow history | Jira and Rovo access, subject to permissions |
| Historical valuation records | Previous property details, measurements and reports | Integration or retrieval layer for the firm's data store |
| Existing appraisal software | Current valuation data and completed reports | API or other supported integration, where available |
| Email and shared documents | Bank instructions, clarifications and operational knowledge | Supported connector or explicit ingestion workflow |

**Important:** Do not assume that connecting Confluence and Jira automatically gives the agent access to every historical valuation record or external appraisal system. The integration and permissions for each source must be implemented and tested.

### Knowledge types to connect

- **Institutional knowledge:** bank-specific processes, requirements and exceptions.
- **Procedural knowledge:** how the firm handles different assignment types.
- **Expert knowledge:** documented reviewer judgement and guidance for unusual situations.
- **Historical knowledge:** previous cases, decisions, corrections and their rationale.
- **Operational knowledge:** ownership, dependencies, escalation paths and recurring bottlenecks.

### Knowledge quality and trust

The agent should distinguish between:

- Approved, current firm guidance
- Historical examples
- Reviewer comments or informal suggestions
- Conflicting or outdated sources

A past decision is evidence of what happened, not automatically a rule for what should happen now. When sources conflict or are stale, the agent should surface that uncertainty rather than silently choose one.

---

## 7. Technical architecture

### Jira

- Stores valuation case work items.
- Manages statuses, assignments, due dates, tasks and workflow history.
- Provides workflow transitions and automation triggers.

### Forge

- Hosts the appraise.ai custom issue panel and project page.
- Implements app-specific backend logic and integrations.
- Retrieves case data and writes findings or follow-up tasks to Jira.
- Enforces app permissions and data access.

### Rovo

- Provides the agent experience.
- Retrieves and reasons over configured Jira and Confluence knowledge.
- Runs context-aware discrepancy analysis and produces source-grounded explanations.
- Can be invoked through supported workflow or automation patterns.

### Confluence

- Holds human-readable firm SOPs, bank guidelines, inspection standards and policies.

### Historical data retrieval

- Connects to the firm's historical valuation records or database.
- Retrieves relevant records using property identifiers and available attributes such as location, property type, bank and date.
- Returns source records to the agent for comparison.

### Responsibility split

| Responsibility | Primary owner |
|---|---|
| Case status and transitions | Jira |
| UI and app-specific orchestration | Forge |
| Contextual retrieval and reasoning | Rovo / appraise.ai agent |
| Firm procedures and guidelines | Confluence |
| Historical appraisal records | Firm's existing data store / integration |
| Permissions and approval decisions | Jira and app permission logic, with human reviewers |

Use deterministic code for access control, required-field checks, workflow transitions and approval rules. Use the agent for retrieval, comparison, interpretation and drafting. Do not let the agent independently approve a valuation or change authoritative property data.

---

## 8. Marketplace installation and onboarding

The Marketplace is the distribution channel. A valuation firm discovers appraise.ai, installs it into its Atlassian site and configures it for its own knowledge and workflow.

### Installation journey

1. **Discover appraise.ai:** An administrator finds the app in Atlassian Marketplace and reviews its description, features, pricing and permissions.
2. **Install:** The administrator selects the installation option and approves the requested permissions.
3. **Choose the Jira project:** The administrator selects the project used for valuation cases or creates a dedicated project.
4. **Connect knowledge sources:** Configure the relevant Confluence spaces and identify where historical valuation records are stored.
5. **Configure workflow:** Set up or map the valuation workflow statuses and transitions.
6. **Set permissions:** Define who can view cases, see knowledge sources, run checks, review discrepancies and approve reports.
7. **Test the context:** Run a sample case to verify that the agent retrieves the expected guidelines and historical records.
8. **Start using appraise.ai:** Employees create and process valuation cases in Jira, with appraise.ai analysis available in the issue panel.

The setup wizard, source configuration and validation experience are part of the Forge app that we build. They are not automatically provided by Marketplace.

Marketplace publication and installation requirements, Forge capabilities, Rovo availability and required permissions must be checked against the current Atlassian developer documentation before implementation.

---

## 9. Codegeist MVP scope

The MVP should demonstrate one end-to-end scenario that makes the knowledge layer tangible.

### Build

1. A Jira project with a valuation workflow.
2. A Forge issue panel for appraise.ai.
3. One Rovo-powered agent or supported agent workflow for context-aware discrepancy analysis.
4. A small Confluence knowledge base containing sample firm SOPs and one bank's guidelines.
5. A small historical valuation dataset with previous property records and reports.
6. A trigger that runs a check when the case reaches the relevant workflow stage.
7. A discrepancy result with explanation and source references.
8. Reviewer actions to create a correction task, dismiss a flag or mark it reviewed.
9. A recheck after corrected information is submitted.

### Demonstration scenario

1. Admin installs appraise.ai and connects sample Confluence knowledge.
2. Office employee creates a valuation case in Jira.
3. Reviewer runs a context check.
4. Agent retrieves relevant firm guidelines and historical valuation records.
5. Agent flags a mismatch with supporting sources.
6. Reviewer creates a correction task.
7. Field executive updates the information.
8. Agent rechecks the case.
9. Reviewer accepts the evidence and advances the workflow.

### Defer

- Full appraisal software replacement
- Automated property valuation or independent valuation conclusions
- Multiple bank integrations
- Large-scale email ingestion
- Complex external property-data integrations
- Offline-first field inspection app
- Advanced photo analysis
- Multiple specialized agents
- Automatic report submission or approval

---

## 10. Product positioning

### Name

**appraise.ai**

### Category

Atlassian Apps for Specialized Industries.

### Product description

appraise.ai connects a property valuation firm's institutional knowledge, historical valuation records and operational workflows. Built into Jira, it gives valuation teams and AI agents the context to identify discrepancies, surface relevant requirements and review work with traceable evidence.

### Short tagline

**Your firm's valuation knowledge, working inside every case.**

### Core differentiator

Existing appraisal software manages valuation data and reporting. appraise.ai focuses on the firm's accumulated knowledge: the bank-specific instructions, internal practices, historical decisions and expert feedback that are often scattered across systems and people.

It brings that context into the workflow at the moment a reviewer or field executive needs it.

---

## 11. Key product principles

1. **Context must be traceable.** Every important flag should link to the source or records that informed it.
2. **Historical does not mean authoritative.** A previous valuation can reveal a discrepancy, but it does not prove the current value is wrong.
3. **People retain decision authority.** The agent flags, explains and recommends. Reviewers decide and approve.
4. **Permissions follow the source.** The app must respect firm, project and document access rules.
5. **Conflicts should be visible.** Outdated or contradictory guidance should be surfaced, not silently resolved.
6. **The workflow stays in Jira.** Users should not need to switch to a separate app to understand or resolve a discrepancy.
7. **Existing appraisal tools remain in place.** appraise.ai complements the firm's specialist systems rather than replacing them.

---

## 12. Open implementation questions

- Which Forge Jira module and UI extension point should host the issue panel?
- Which supported Rovo agent invocation pattern fits workflow-triggered analysis?
- How will the agent receive the current case fields, attachments and submitted inspection data?
- Where will historical valuation records live, and what APIs or retrieval mechanism are available?
- How will source permissions be enforced when retrieving historical reports?
- How will the app distinguish current approved guidance from historical or informal comments?
- How will analysis results be stored, versioned and associated with a specific case submission?
- Which checks should block a workflow transition, and which should only warn the reviewer?
- What Marketplace permissions, Rovo entitlements and site-admin configuration will be required?

These questions should be validated against current Atlassian Forge, Jira, Rovo and Marketplace documentation before implementation.
