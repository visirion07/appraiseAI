# Real Appraiser field case findings

## Review coverage

The credentials supplied for field-agent viewing signed in with the **Case Admin** role. The read-only review covered the intake screen, agency queues, and completed field documents visible to that role. [Real Appraiser](https://krishti.real-appraiser.com/) · [Workflow context](context.md)

- **Initial case queue.** Reviewed all 204 rows across nine pages. The snapshot contained 60 Assigned, 1 Accepted, 6 Physical Verification In Progress, 2 Documents Received, and 135 Report Generated cases. Six property types appeared in the queue.
- **Historical field handoff queue.** Applied **ALL → Documents Received → Search** and reviewed all 190 rows across eight pages. The rows spanned February 2019 to December 2026 and exposed a Field Data view. Opened a completed field document for each of the seven property types in this queue.
- **Full archive.** The unfiltered **ALL** search displayed 89,790 cases. The record-level findings below come from the two queues and the documents reviewed within them.

## Creating and assigning a case

The office starts at **My Cases → Create Case → Data**. The form marks **Applicant Name**, **Property Type**, **Bank / Others**, **Bank Branch / Others**, and **Report Type** as required. The form also captures the applicant and owner, complete property address, locality and PIN code, requester reference, site contact, approved land use, tenure, purpose, and loan type. **More Details** exposes additional requester contact and land identifiers, including survey and CTS numbers.

**Property Type**, **Land Approved For**, and **Report Type** are independent fields. Existing Row House cases included Industrial approved land use. An existing Shop used the Flat template. The intake dropdown includes 17 property types, and the historical Documents Received queue supplied examples for seven. Template selection for a new case should use the engagement details and the options available for that case.

**Document Received / Others** lists documents supplied at intake. The screen uses `^` to separate list entries. There are dedicated inputs for document boundaries and dimensions by direction, and for front, left, right, and rear setbacks. **Field Staff** and **Report Maker** are separate assignments. The intake **Image Upload** tab on an existing case exposes an **Agreement Document** control.

## Field Data by report type

| Property type | Documents Received rows | Report type in the example | Measurements shown |
| --- | ---: | --- | --- |
| Building | 11 | Land and Building | Land area, setbacks, construction details, and floor data |
| House | 1 | Land and Building | Land area, setbacks, construction details, and floor data |
| Institution | 1 | Land and Building | Land area, setbacks, construction details, and floor data |
| Land | 14 | Land | Documented area, measured area, boundaries, and dimensions |
| Residential Flat | 31 | Flat | Floor and carpet, built-up, and saleable areas |
| Row House | 131 | Land and Building | Land area, setbacks, construction details, and floor data |
| Shop | 1 | Flat | Floor and carpet, built-up, and saleable areas |

**Field Data** records the address as per document and the actual address at the site. It also records the landmark, approach road, property identification, occupancy, person met, and documented versus actual boundaries and dimensions. Templates expose different measurement sections. **Special remarks for report maker** carries observations the office needs for the report. The **Property Images** tab includes **Agreement Documents** and **Route Map/Site Images**.

## Status and office handoff

1. **Assigned.** The office assigns the intake case to a Field Engineer. The queue displayed the assignee and role. Case Admin could open the existing intake record through the pencil action.
2. **Accepted → Physical Verification In Progress.** The field engineer accepts the assignment and performs the inspection. Both statuses appeared in the queue. The historical status filter includes **Rejected By Field Staff** for assignments that return to the office for reassignment. The field engineer’s exact action controls were outside the verified Case Admin view.
3. **Documents Received.** The field engineer’s submission is the handoff to the office, as specified in the workflow context. In the queue, the eye action opens the completed **Field Data** and **Property Images**. The viewed examples had **Submit Data** disabled for Case Admin at this stage. [Workflow context](context.md)
4. **Report Creation In Progress → Report Generated.** The observed report-creation rows were assigned to a **Report Maker**. Generated cases exposed a separate report preview. Report submission and later office review were outside this task.

## Reusable skill

The skill covers intake, assignment, template-specific field evidence, and verification of the **Documents Received** handoff. [Create a Real Appraiser field case](../skills/create-real-appraiser-field-case/SKILL.md)


The later review of generated reports identified field handoff details that vary by requester, including local references, plan and site comparisons, per-floor occupancy, insurance evidence and geo-stamped exhibits. These are now available in the portable Case Document and the office form plan. [Requester report findings](requester-report-findings.md) · [Portable Case Document](../skills/create-real-appraiser-field-case/assets/case-document.md)
