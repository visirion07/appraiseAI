# Real Appraiser office valuation findings

## Read-only coverage

The in-office credentials opened the **Report Maker** role. **My Cases → Report Creation** has date and status filters and search by Case ID, bank name, bank branch, applicant name, or locality. The all-date **Documents Received** filter returned 161 cases over seven pages with displayed assignment dates from January 2021 to December 2026. The queue contained 121 Row House, 26 Residential Flat, 11 Land, 1 Building, 1 House, and 1 Shop. It showed 34 distinct requester and branch labels, including separate HDFC labels and several LIC program labels. These are visible queue counts for this role. [Real Appraiser](https://krishti.real-appraiser.com/)

Opened nine handoff valuation records and one existing Report Generated valuation. The table groups repeated examples. Opening the editor, viewing tabs and running a comparable search required no save or submit. The checked cases retained their queue statuses. No production documents or reports were edited, generated, or sent during exploration.

| Property type | Requester examples in the editor | Report Type displayed |
| --- | --- | --- |
| Row House | HDFC, LIC PVR THREE. HDB Financial in Report Generated. | Land and Building |
| Building | LIC PVR THREE | Land and Building |
| House | GIC HOUSING FINANCE LIMITED | Land and Building |
| Residential Flat | LIC PVR THREE, IDBI Bank | Flat |
| Shop | HDFC BANK LTD | Flat |
| Land | LIC PVR THREE | Land |

## Opening the valuation and finding its sources

1. In **My Cases → Report Creation**, filter by **Documents Received**, then select **Search**. The pencil opens the valuation editor. The square-pencil opens the case intake form, which shows the requester, branch, Report Type, loan and property identifiers, intake document list, and other case details. Reconcile case identity from the record header and intake form when queue columns are sparse.
2. The valuation editor opens on **Field Data**. **Address Details** places the documented and site address, boundaries, dimensions, and setbacks alongside property identification, access, occupancy, tenure, locality, and approved land use. **Property Details** shows the template-specific measurements and building details. Much of the inspection evidence is initially disabled for editing. There are separate **Edit** controls for Address Details, Property Details, and Broker Details.
3. **Property Images** contains **Agreement Documents** and **Route Map/Site Images**. **Remarks Details** includes **Special remarks for report maker** and selectable boilerplate on area, method, and exceptions. **More Details → OPEN** exposes additional identifiers, tenancy and rental income, floor height, parking, access and service details, and amenities. The source files and site findings need to be reconciled with these fields before making valuation judgments.
4. **Broker Details** shows broker name, contact number, and proposed value range. On the observed Land and Land and Building forms, **Compare Property Rates** opens an archive lookup by distance (0.5, 1, 2, or 5 km) and property type (All or Same as current). A same-type, 2 km search on the Land example returned historical records with Case ID, property, coordinates, rate, total value, and distance. The displayed result columns gave neither a transaction date nor whether a rate came from an executed sale. Treat hits as leads to verify alongside other market evidence.

## What changes in the valuation

| Editor family | Observed inputs, choices, and outputs |
| --- | --- |
| Land | Document and measured area, recorded unit, Guideline / DLC Rate and value, and **Consider For Valuation** choices for the permissible and actual area rows. The form exposes rates and totals by area, realizable and distress percentages, and a proposed valuation field. |
| Land and Building | Document and actual land value rows with a choice of basis. Construction inputs include approved and actual floor areas, stage and completion, age and residual life, floor use, construction rates, and depreciation. Outputs distinguish construction and total property value after completion and as on date, along with depreciation, realizable and distress percentages, and proposed valuation. The office can encounter distinct construction per floor and components such as RCC and shed areas. |
| Flat | Displays carpet, built-up, and saleable measurement, with **Area Type** and **Loading Over Build-up** controls. The valuation shows a selected area basis, market rate and value, separate Insurance and Government Value rows, realizable and distress outputs, and total as per completion. The commercial Shop had the Flat editor, with built-up area populated and carpet and saleable display values empty. |

- **Requester and property type.** HDFC and LIC Row House examples shared core Land and Building inputs. LIC and IDBI Residential Flats shared core Flat inputs. LIC also had a Land example with a different valuation table. **Report Type**, **Property Type**, **Land Approved For**, and observed use are separate. One HDFC Row House case had industrial use and industrial construction components. A label alone gives insufficient evidence of the appropriate area basis or methodology.
- **Purpose and condition.** Record the engagement purpose and requester program along with the branch, use, tenure, occupancy, approvals, completion, and deviations. These can change what evidence is relevant and which values the reviewer needs. The study did not establish program-specific calculation rules, default rates, or default percentages.
- **Prefill and units.** One Documents Received Flat already displayed calculated values, while another had empty area summaries. Land examples included square yards, and Land and Building and Flat examples used square feet. Values and defaults in the case need their own provenance and unit checks. Preset remarks are editable language choices that require supporting evidence.

## Relationship to review and rendering

The editor has **Submit Data** on Documents Received and Report Generated cases. It was inspected in both stages and left untouched. The exact post-submit status, validation, persistence, and approval routing were not verified. The queue separately showed the **Report Generated** stage and filters for **Report Creation In Progress**, **Report Checking In Progress**, and other downstream stages. A magnifier on a generated row opens an existing report preview with an embedded PDF and **Download with FileName**.

The initial output comparisons confirmed distinct headings and sections for HDFC BANK LTD, LIC PVR THREE, HDB Financial, and IndusInd Bank. IndusInd's LAP output has distinct Land and Building and Flat/Shop valuation sections, while the other examples also vary in which government, insurance, realizable, and distress outputs they show and how they arrange evidence. This supports preparing a structured valuation first and using the firm or requester's current template for rendering. The exact generation button, template routing rules, and non-lender layouts remain unverified.

The exploration established the editor structure and examples of its data dependencies. It did not test production input changes, reverse-engineer every computed formula or rounding rule, exhaust historical template combinations, or verify agreement documents for every case. The skill uses case evidence and human review where those gaps affect a valuation. [Prepare a Real Appraiser valuation](../skills/prepare-real-appraiser-valuation/SKILL.md) · [Field case findings](field-case-findings.md)


## Generated-report follow-up

The subsequent read-only study inspected 47 requester/property combinations and distinguished the editor family from the final requester form. It produced a scoped offline form catalogue, a working-record renderer and a separate procedure for an issued blank master. The study records both the confirmed structures and the seven archive gaps. [Requester report findings and coverage matrix](requester-report-findings.md)
