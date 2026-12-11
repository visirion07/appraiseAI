# Selecting, filling and rendering the offline report

## Use the right form

An issued blank for the engagement takes precedence when its requester, branch, program, asset, purpose and revision apply. Record who issued it and where the instruction is in the packet. The bundled catalogue reconstructs sections and fields observed in historical generated reports. Its edition identifies this local reconstruction. Current bank approval, letterhead, exact historical pagination and verbatim certificates require the applicable issued master.

Start with the exact requester label, assignment branch, loan program and property type. Keep the loan purpose separate from the program. Capitalization and extra spaces are normalized. Named parent routes can resolve a documented program such as LIC PVR THREE or Chola SME. HDFC and HDFC BANK LTD share an observed report structure but have distinct sampled property scopes. The Hawa Sadak Axis SME form concerns a non-agricultural unit. The IDFC First example does not establish the IDFC SME format.

If one route matches, use its questions and check the displayed form status. A new branch, purpose-dependent program, unmapped asset, or a printed-name mismatch can require confirmation. An omitted branch is disclosed on an otherwise unique route. Check the form title and source before release. A specific instruction in the case may establish a candidate outside its historical property or branch sample. Record that decision as `template_confirmation` with `form`, `source` and `reason`. The cited dated instruction, checked working or issued-form record needs an entry in its `confirms` list matching the form ID, requester, branch, program and property_type exactly. An unusual property–family confirmation similarly names the selected `report_type` and cites a `confirms` entry with that `report_type` and `property_type`. Never use a known contradictory program. If the supplied requester has no matching form, build the neutral working, then fill a genuinely applicable issued blank if one accompanies the copy. This also supports a new firm or non-bank requester.

## Open a blank without a Case Document

Unzip the [33 editable Word blanks](../assets/requester-word-forms.zip). File names match the form IDs returned by the plan. They contain only reusable labels and placeholders. The catalogue renderer automatically applies the eligible valuation-family sections when it populates a case. If adapting a blank as an issued master, review each conditional section and mark the unused alternative inapplicable in the scoped copy before registering it.

## Run from this skill directory

Python 3.9 or newer can list, plan, calculate and render JSON, HTML and editable Word offline. PDF uses installed LibreOffice or XeLaTeX. The self-contained HTML can also be printed to PDF locally. Use the report script’s absolute path when working from a case directory. Keep customer files in the case directory.

```sh
python3 scripts/report.py list
python3 scripts/report.py blank idbi /tmp/idbi-blank.docx
python3 scripts/report.py plan examples/synthetic-row-house.json
python3 scripts/report.py render examples/synthetic-row-house.json /tmp/valuation-review.json
python3 scripts/report.py render examples/synthetic-row-house.json /tmp/valuation-draft.docx
python3 scripts/report.py render examples/synthetic-row-house.json /tmp/valuation-draft.pdf
```

Replace the example with the working record for the assignment and choose separate output paths. The example uses invented training sources. Its figures, rates and percentages have no application to another case. [Complete synthetic working](../examples/synthetic-row-house.json) · [Field definitions and table columns](../assets/report-fields.json) · [Ordered requester forms and observed scopes](../assets/requester-forms.json)

## Build the working record

| Object | How to populate it |
| --- | --- |
| `case` | Use strings for `reference`, `requester`, `branch`, `program`, `property_type`, `report_type`, `inspection_date`, `effective_date` and `report_date`. A `source` evidence ID on the cover also supplies missing request, branch, asset, purpose and dates fields. Leave an unavailable value empty and flag its effect. Format dates unambiguously. Use Land, Land and Building, or Flat when confirmed. For an unusual property–family pairing, document a `family_confirmation` with the selected `report_type`, a valid scoped `source` and a `reason`. |
| `evidence` | Map an ID to a file name, page or section, date and item or component. Include the actual rule, basis and scope in the working narrative when a decision depends on it. Label a transcribed site observation, an included primary source and an uninspected reference accurately. |
| `evidence_details` | For rates, percentages, adopted figures and master authority, classify each supporting evidence ID. Example: `"E3":{"kind":"market","as_of":"2025-03-25"}`. Supported roles include `case`, `inspection`, `market`, `cost`, `guideline`, `working`, `agreement`, `instruction` and `approved_form`. Use an optional `valid_until` for time-limited authority. Date and scope the evidence to the engagement. |
| `fields` | The form plan gives the named scalar fields, table fields and columns. Additional component IDs can be used as intermediate operands. For dates, ownership, approvals and other material facts, give the source at field level even if text also appears on the engagement cover. Supply original language, qualifiers and units faithfully. |
| `holds` | List objects with affected `fields` and a specific `reason`. Use `["*values"]` for an unresolved asset or engagement identity that affects all conclusions. A hold on an individual quantity, rate or component automatically propagates through its calculations. Use a hold even when a prefilled amount is present. |
| `review_questions` | State the issue, who must resolve it or what evidence is needed, and the figures or sections affected. Include approval, identity, valuation-date, market and form issues. |
| `attachments` | List `{"file":"exhibits/front.jpg","caption":"Front view, inspection date …","source":"E3"}`. Paths are relative to the working record. JPEG and PNG images are embedded in generated forms. Other local files appear in the exhibit index. Supply dated page images for PDF or scanned pages that must appear inline. Record missing or excluded exhibits. |

Choose exactly one value representation per field.

- A cited scalar uses `{"text":"Observed at site …","sources":["E2"]}`. A numeric input uses `{"number":"100.25","unit":"sq.yd","basis":"land","sources":["E2"]}`. Use a distinct basis for land, carpet, built-up, saleable, plinth or the relevant approved construction component.
- A repeatable schedule uses `{"rows":[{"cells":[...],"sources":["E2"]}]}`. Follow the exact columns in the plan. Use literal text for evidence descriptions, and `{"ref":"land_value"}` for a computed cell. Repeat rows for every direction, floor, component, comparison or exhibit. A pending referenced amount stays pending in the rendered schedule.
- A computation uses `{"calc":{"op":"area_rate","args":["parcel_area","parcel_rate"]},"sources":["E3"]}`. Supported operations include `area_rate`, `sum`, `subtract` and `percent`. Rates carry units such as `INR/sq.ft` and the matching area basis. Percentages carry `%`, their own evidence, and an explicit mapping such as `"applies_to":[{"output":"forced","base":"market"}]` on the percentage input. A disposal percentage needs an applicable instruction or verified working. A guideline rate cannot serve as a market rate. Optional rounding needs both `rounding` (`half_up`, `half_even` or `down`) and `places` inside `calc`. Include `rounding_source` in the calculation and its sources. The dated instruction or verified working must include a `rounding` list containing the matching `{"output":"market","mode":"half_up","places":0}` rule. Indian-currency words follow the supported amount. Reconcile reported words to figures.
- Give each land interest, unit or separately valued floor a stable `component` ID on its original monetary calculation. Give separate source locators for genuinely different floors with identical areas and rates. Give intermediate monetary schedules a `valuation_basis` such as `market_component` (land common to current and completed scenarios), `market_current`, `market_completed`, `guideline`, `replacement`, `insurance`, `forced`, `distress` or `realizable`. Component and basis determine which monetary rows may be combined. If a value comes directly from an independently checked schedule, supply a currency number, a dated source of the appropriate role with the field ID in its `outputs` list, and an explicit `adoption` reconciliation. Use a material hold for any remaining discrepancy. A prefilled number alone is insufficient.
- A gap uses `{"state":"pending","reason":"Approved plan absent. Adopted floor area is unresolved.","sources":["E1"]}`. Other explicit states are `conflict`, `provisional` and `not_applicable`. Give the reason in each case. An evidence-backed numeric zero remains zero. Financial conclusions require currency amounts. Named outputs on different defined bases stay separate.
- For depth outside the simple operators, retain the approved method, supporting schedule, units, dates and reconciliation in a separate indexed working paper. Carry a sourced supported result only after recomputation. Leave a method-dependent result provisional when the packet cannot support it.

## Fill an issued blank Word master

1. Keep the original blank intact. Work on an unsigned, clean local copy and verify the issuing authority, scope, revision, rubrics, annexures and absence of historical customer data. A populated prior report can establish structure but cannot serve as the blank. Compare every native field against the working record and map additional mandatory fields. Preserve decorations, section breaks, wording and signature spaces.
2. In the working copy, place **literal text placeholders** in editable Word paragraphs, table cells, headers or footers. Examples are `{{case.reference}}`, `{{applicant}}`, `{{market}}` and `{{market_words}}`. Custom scalar working IDs are supported. In one prototype table row use one-based tokens such as `{{row.boundaries.1}}` through `{{row.boundaries.4}}`. Subsequent data rows inherit the prototype row formatting. A declaration or signature remains for the valuer. A bank-supplied PDF, an untagged form, a protected form or a native image slot can be completed on a separate copy by the office using the same reviewed field map.
3. Supply `master` in the working JSON with `file`, `blank: true`, cited authority `source`, `revision`, and the exact `requester`, `branch`, `program`, `property_type`, `report_type` and `purpose` for this engagement. Use an empty program string where the issued form is applicable without a program designation. Record the checked mapped copy in `evidence_details[source]` with `kind: "approved_form"`, the exact `revision`, its effective `as_of` and the `reviewed_blank_sha256` of the verified copy. The hash binds subsequent fills to those reviewed bytes. To obtain it locally after inspection, run `shasum -a 256 approved-mapped.docx` or an equivalent SHA-256 utility. Check static text, headers, footers and embedded images for historical case data before registering it. The filler removes document properties and thumbnails and rejects unsupported hidden or active parts. Run the two commands below. Keep the office working and outstanding decisions with the completed draft.

```sh
python3 scripts/report.py fill-master /case/working.json /case/review/issued-draft.docx
python3 scripts/report.py render /case/working.json /case/review/office-working.json
```

4. Check every page against the issued blank. Inspect repeated floors, unmapped native cells, headings, rounding, printed declarations, and page and exhibit order. Insert required photos, plans and maps into the master’s actual image locations. The master filler preserves its non-text layout and writes an unsigned draft banner. Export the filled Word master itself to PDF with local Word or LibreOffice when its pagination is prescribed. Rendering a catalogue PDF uses the reconstructed layout. Deliver the case packet, working, exhibits and unsigned draft to the human valuer.
