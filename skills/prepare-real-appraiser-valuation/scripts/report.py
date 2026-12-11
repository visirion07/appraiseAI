#!/usr/bin/env python3
"""Select and populate an offline requester form from a valuation working record."""
import argparse
from datetime import date
from decimal import Decimal
import json
import os
from pathlib import Path
import sys
import tempfile
from zipfile import ZIP_DEFLATED, ZipFile

from working import Working


ASSETS = Path(__file__).resolve().parents[1] / "assets"
FIELDS = json.loads((ASSETS / "report-fields.json").read_text(encoding="utf-8"))
CATALOG = json.loads((ASSETS / "requester-forms.json").read_text(encoding="utf-8"))
NEUTRAL = {
    "id":"working-record", "title":"Property valuation working record", "labels":{}, "guidance":[],
    "sections":[["Engagement", ["request","branch","purpose","dates","applicant","owner","asset"]],
                ["Documents and physical verification", ["address_doc","address_site","sources","approvals","boundaries","areas","floors","deviations","field_remarks"]],
                ["Valuation working", ["method","area_reason","comparables","rate_reason","land_work","building_work","unit_work","govt_work"]],
                ["Value conclusions for review", ["as_is","completed","market","government","realizable","distress","forced","replacement","insurance","proposed","limitations"]],
                ["Exhibits", ["exhibits"]]]
}


def norm(s):
    return " ".join(str(s or "").casefold().split())


def confirmed_scope(record, decision, scope):
    ref = decision.get("source")
    if not isinstance(ref,str) or not str(decision.get("reason","")).strip() or not record.get("evidence",{}).get(ref):
        return False
    detail = record.get("evidence_details",{}).get(ref,{})
    if not isinstance(detail,dict) or scope not in detail.get("confirms",[]):
        return False
    return Working(record,FIELDS).qualified([ref],{"instruction","working","approved_form"},record["case"].get("report_date"))


def family_problem(record):
    case = record["case"]
    family = norm(case.get("report_type"))
    if family not in ("flat","land","land and building"):
        return "Confirm the valuation family and applicable component schedules."
    standard = {"land":"land","residential flat":"flat","shop":"flat","row house":"land and building",
                "house":"land and building","building":"land and building","institution":"land and building"}
    expected = standard.get(norm(case.get("property_type")))
    decision = record.get("family_confirmation",{})
    scope = {"report_type":case.get("report_type"),"property_type":case.get("property_type")}
    if expected and family != expected and not (norm(decision.get("report_type"))==family and confirmed_scope(record,decision,scope)):
        return "The recorded family differs from the observed property pairing. Confirm the asset, components and valuation basis."
    return ""


def choose(record):
    case = record["case"]
    requester, program, branch, prop = (norm(case.get(k)) for k in ("requester","program","branch","property_type"))
    candidates, suitable, reasons, confirmable = [], [], [], set()
    for form in CATALOG["forms"]:
        for route in form["routes"]:
            exact = bool(requester) and requester == norm(route["requester"])
            parent = bool(requester) and requester == norm(route["parent"])
            if not (exact or parent):
                continue
            programs = [norm(p) for p in route["programs"]]
            if parent and program and program not in programs:
                continue
            if form not in candidates:
                candidates.append(form)
            conditions = []
            if parent and not program:
                conditions.append("program is missing")
            if program and program not in programs:
                conditions.append("the supplied program is outside the observed route")
            if programs and not program and exact and not any(p in requester for p in programs):
                conditions.append("confirm the program printed in the specimen")
            if branch and branch != norm(route["branch"]):
                conditions.append("branch differs from the observed assignment branch")
            if not prop or prop not in map(norm,route["properties"]):
                conditions.append("property type is missing or outside the observed combination")
            if form.get("confirmation"):
                conditions.append(form["confirmation"])
            if not program or not programs or program in programs:
                confirmable.add(form["id"])
            if not conditions:
                suitable.append(form)
            else:
                reasons.extend(conditions)
    confirmed = record.get("template_confirmation", {})
    if candidates and family_problem(record):
        return NEUTRAL, "family confirmation pending", [family_problem(record), "Candidate forms: " + ", ".join(f["id"] for f in candidates)]
    if confirmed:
        for form in candidates:
            scope = {"form":form["id"],"requester":case.get("requester"),"branch":case.get("branch"),
                     "program":case.get("program",""),"property_type":case.get("property_type")}
            if (form["id"] in confirmable and form["id"] == confirmed.get("form") and
                    confirmed_scope(record,confirmed,scope)):
                return form, "case-confirmed working form", [str(confirmed["reason"])]
        reasons.append("template confirmation needs a matching requester, cited evidence and a reason")
    if len({f["id"] for f in suitable}) == 1:
        notes = ["Observed report structure. Check the applicable issue or revision before release."]
        if not branch:
            notes.append("The assignment branch was omitted. Confirm branch applicability.")
        return suitable[0], "observed working form", notes
    if not candidates:
        return NEUTRAL, "unmapped requester", ["No matching requester form in this edition."]
    reason = ", ".join(dict.fromkeys(reasons)) or "multiple matching forms"
    return NEUTRAL, "form confirmation pending", [reason, "Candidate forms: " + ", ".join(f["id"] for f in candidates)]


def slots(form, record):
    family = norm(record["case"].get("report_type"))
    for heading, keys in form["sections"]:
        applicable = form.get("conditional", {}).get(heading)
        if applicable and family not in ("flat","land","land and building"):
            yield heading, [], "Pending confirmation of the applicable valuation family"
        elif applicable and family not in map(norm, applicable):
            yield heading, [], "Inapplicable to the recorded report family"
        else:
            yield heading, keys, ""


def label(form, key):
    spec = FIELDS[key]
    return form.get("labels", {}).get(key, spec["label"] if isinstance(spec,dict) else spec)


def plan(record):
    form, status, notes = choose(record)
    return {"form": form["id"], "title": form["title"], "status": status, "notes": notes,
            "edition": CATALOG["edition"], "instructions": form["guidance"],
            "sections": [{"heading": heading, "status": skip or "applicable",
                          "fields": [{"key": k, "label": label(form,k), **({"columns":FIELDS[k]["columns"]} if isinstance(FIELDS[k],dict) else {})} for k in keys]}
                         for heading, keys, skip in slots(form,record)]}


def blank_blocks(form):
    yield "title",form["title"]
    yield "paragraph",f"Reconstructed working form · {CATALOG['edition']} · {form['id']}"
    yield "table",(["Engagement","As instructed"],[[key.replace("_"," ").capitalize(),"{{case."+key+"}}"]
                   for key in ("reference","requester","branch","program","property_type","report_type","effective_date")])
    for heading,keys in form["sections"]:
        yield "heading",heading
        if heading in form.get("conditional",{}):
            yield "paragraph","Applicable valuation family: " + " / ".join(form["conditional"][heading])
        rows = []
        for key in keys:
            name = label(form,key)
            if isinstance(FIELDS[key],dict):
                if rows:
                    yield "table",(["Particulars","Recorded detail"],rows)
                    rows = []
                yield "subheading",name
                columns = FIELDS[key]["columns"]
                yield "table",(columns,[["{{row."+key+"."+str(i)+"}}" for i in range(1,len(columns)+1)]])
            else:
                rows.append([name,"{{"+key+"}}"])
        if rows:
            yield "table",(["Particulars","Recorded detail"],rows)
    yield "paragraph","Authorized valuer review and signature ____________________    Date __________"


def build(record):
    form, status, notes = choose(record)
    section_list, issues, consumed = [], [], set()
    case = record["case"]
    family_issue = family_problem(record)
    run = dict(record)
    holds = list(record.get("holds",[]))
    if family_issue:
        holds.append({"fields":["*values"],"reason":family_issue})
    try:
        date.fromisoformat(case.get("effective_date",""))
    except (TypeError,ValueError):
        holds.append({"fields":["*values"],"reason":"Supply the effective valuation date in YYYY-MM-DD and match the adopted evidence to that date."})
    facts = record.get("fields",{})
    if not any(isinstance(facts.get(k),dict) and facts[k].get("state","supported")=="supported" and
               facts[k].get("text") and isinstance(facts[k].get("sources"),list) and facts[k]["sources"] and
               all(isinstance(ref,str) and record.get("evidence",{}).get(ref) for ref in facts[k]["sources"]) for k in ("identity","identification")):
        holds.append({"fields":["*values"],"reason":"Confirm the inspected asset against the documents with a cited identity or identification finding."})
    for key in ("identity","identification","address_doc","address_site","asset"):
        item = record.get("fields",{}).get(key,{})
        states = ("conflict","pending","provisional","not_applicable") if key in ("identity","identification","asset") else ("conflict",)
        if isinstance(item,dict) and item.get("state") in states:
            holds.append({"fields":["*values"],"reason":f"Resolve the asset identity in {key} before adopting conclusions: " + str(item.get("reason","missing evidence"))})
    run["holds"] = holds
    working = Working(run,FIELDS)
    issues.extend(h["reason"] for h in holds)
    if not case.get("branch"):
        issues.append("Confirm the assignment branch and form applicability.")
    if form is NEUTRAL:
        issues.extend(notes)
    for heading, keys, skip in slots(form,record):
        items = []
        for key in keys:
            result = working.get(key)
            if key in form.get("minimum_rows", {}) and (not isinstance(result.value,list) or len(result.value)<form["minimum_rows"][key]):
                issues.append(f"{label(form,key)} requires {form['minimum_rows'][key]} entries in the observed form.")
            if result.state not in ("supported","not_applicable"):
                issues.append(f"{label(form,key)} — {result.reason}")
            consumed.add(key)
            item = {"key":key, "label":label(form,key), "state":result.state, "sources":list(result.sources)}
            if isinstance(result.value,list):
                item.update(columns=FIELDS[key]["columns"], rows=result.value)
                if result.reason:
                    item["reason"] = result.reason
            else:
                item["text"] = result.display()
            items.append(item)
        section_list.append({"heading":heading, "items":items, "note":skip})
    trail = []
    for key in sorted(working.facts):
        if key == "certification":
            continue
        r = working.get(key)
        if r.state not in ("supported","not_applicable") and key not in consumed:
            issues.append(f"{key} — {r.reason}")
        entry = working.facts[key]
        attributes = {}
        if isinstance(entry,dict):
            attributes = {k:entry[k] for k in ("calc","component","valuation_basis","adoption","applies_to") if k in entry}
            if isinstance(r.value,list):
                row_refs = []
                for row in entry["rows"]:
                    ids = [*entry.get("sources",[]),*row.get("sources",[])]
                    for cell in row["cells"]:
                        if isinstance(cell,dict) and isinstance(cell.get("ref"),str):
                            ids.extend(working.get(cell["ref"]).sources)
                    row_refs.append(list(dict.fromkeys(ids)))
                attributes["row_sources"] = row_refs
        trail.append({"key":key,"state":r.state,"value":r.value if isinstance(r.value,list) else r.display(),
                      "unit":r.unit,"basis":r.basis,"sources":list(r.sources),"calculation":r.working,"reason":r.reason,
                      **attributes, **({"number":format(r.value,"f")} if isinstance(r.value,Decimal) else {}),
                      **({"columns":FIELDS[key]["columns"]} if isinstance(r.value,list) else {})})
    for issue in record.get("review_questions", []):
        if isinstance(issue,str) and issue.strip():
            issues.append(issue)
    return {"case":record["case"],"form":form["id"],"title":form["title"],"edition":CATALOG["edition"],
            "template_status":status,"routing_notes":notes,"review_status":"Unsigned draft for human review",
            "sections":section_list,"form_guidance":form["guidance"],"working":trail,
            "evidence":working.evidence,"evidence_details":working.evidence_details,"holds":holds,"review_questions":list(dict.fromkeys(issues))}


def load(path):
    record = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(record,dict) or not isinstance(record.get("case"),dict):
        raise ValueError("Expected a working record with a case object")
    for key in ("fields","evidence","evidence_details","master","template_confirmation","family_confirmation"):
        if key in record and not isinstance(record[key],dict):
            raise ValueError(f"{key} must be an object")
    for key in ("review_questions","holds","attachments"):
        if key in record and not isinstance(record[key],list):
            raise ValueError(f"{key} must be a list")
    if any(not isinstance(k,str) or not k.strip() or not isinstance(v,str) or not v.strip() for k,v in record.get("evidence",{}).items()):
        raise ValueError("Each evidence ID needs a text source locator")
    return record


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command",required=True)
    commands.add_parser("list",help="List the observed requester and property combinations")
    show = commands.add_parser("plan",help="List ordered slots and required table columns for this case")
    show.add_argument("input",type=Path)
    render = commands.add_parser("render",help="Render an unsigned DOCX, PDF, HTML or review JSON")
    render.add_argument("input",type=Path)
    render.add_argument("output",type=Path)
    master = commands.add_parser("fill-master",help="Populate an issued, mapped blank DOCX from the same reviewed working")
    master.add_argument("input",type=Path)
    master.add_argument("output",type=Path)
    blank = commands.add_parser("blank",help="Export a reusable reconstructed Word blank, or all blanks as a ZIP")
    blank.add_argument("form",help="Catalogue form ID or all")
    blank.add_argument("output",type=Path)
    args = parser.parse_args()
    if args.command=="list":
        for f in CATALOG["forms"]:
            for r in f["routes"]:
                program = ", ".join(r["programs"]) or "No separate program observed"
                print(f"{f['id']} | {r['requester']} | {r['branch']} | {program} | {', '.join(r['properties'])}")
        return
    if args.command=="blank":
        import render_report
        from io import BytesIO
        forms = [f for f in CATALOG["forms"] if f["id"]==args.form or args.form=="all"]
        suffix = ".zip" if args.form=="all" else ".docx"
        if not forms or args.output.suffix.lower()!=suffix:
            raise ValueError("Use a listed form ID with .docx, or all with .zip")
        if args.form=="all":
            output = BytesIO()
            with ZipFile(output,"w",compression=ZIP_DEFLATED) as pack:
                for form in forms:
                    render_report.write_part(pack,form["id"]+".docx",render_report.docx_report(blank_blocks(form)))
            data = output.getvalue()
        else:
            data = render_report.docx_report(blank_blocks(forms[0]))
        write_output(args.output,data)
        print(f"{len(forms)} reconstructed blank form(s) | {args.output}")
        return
    record = load(args.input)
    if args.command=="plan":
        print(json.dumps(plan(record),ensure_ascii=False,indent=2))
        return
    import render_report
    dest = args.output.resolve()
    inputs = [args.input.resolve()]
    for item in record.get("attachments",[]):
        if isinstance(item,dict) and item.get("file"):
            inputs.append((args.input.parent/item["file"]).resolve())
    if record.get("master",{}).get("file"):
        inputs.append((args.input.parent/record["master"]["file"]).resolve())
    if dest in inputs:
        raise ValueError("Choose an output distinct from the case and its attachments")
    model = build(record)
    if args.command == "fill-master":
        import master as word_master
        if dest.suffix.lower()!=".docx":
            raise ValueError("Choose a .docx output for the supplied master")
        data = word_master.fill(record,args.input.parent,FIELDS,model)
    else:
        data = render_report.render(model,record,args.input.parent,dest.suffix.lower())
    write_output(dest,data)
    print(f"{model['form']} | {model['template_status']} | {len(model['review_questions'])} review items | {dest}")


def write_output(dest,data):
    dest.parent.mkdir(parents=True,exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=dest.parent,delete=False) as temp:
        temporary = Path(temp.name)
        try:
            temp.write(data)
            temp.flush()
            os.fsync(temp.fileno())
        except BaseException:
            temporary.unlink(missing_ok=True)
            raise
    try:
        os.replace(temporary,dest)
    finally:
        temporary.unlink(missing_ok=True)


if __name__ == "__main__":
    try:
        main()
    except (ValueError, OSError, RuntimeError) as exc:
        sys.exit(str(exc))
