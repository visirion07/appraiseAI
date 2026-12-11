"""Fill a supplied, scoped blank Word master while preserving its original package."""
import hashlib
import io
import re
from xml.dom import minidom
from zipfile import ZIP_DEFLATED, ZipFile
from xml.etree import ElementTree

from render_report import local_path, W
from working import Working


TOKEN = re.compile(r"\{\{\s*([a-zA-Z_][\w.:\-]*)\s*\}\}")
NORMAL = lambda s: " ".join(str(s or "").casefold().split())


def replace_text(paragraph, render):
    nodes = [n for n in paragraph.getElementsByTagNameNS(W,"t") if nearest(n,"p") is paragraph]
    spans, text = [], ""
    for node in nodes:
        part = "".join(n.data for n in node.childNodes if n.nodeType==n.TEXT_NODE)
        spans.append((len(text),len(text)+len(part),node,part))
        text += part
    matches = list(TOKEN.finditer(text))
    if "{{" in TOKEN.sub("",text) or "}}" in TOKEN.sub("",text):
        raise ValueError("Malformed master placeholder")
    for start,end,node,part in reversed(spans):
        for match in reversed(matches):
            if match.start() >= end or match.end() <= start:
                continue
            left, right = max(0,match.start()-start), min(end-start,match.end()-start)
            insert = render(match[1]) if match.start() >= start else ""
            part = part[:left]+insert+part[right:]
        while node.firstChild:
            node.removeChild(node.firstChild)
        node.setAttribute("xml:space","preserve")
        node.appendChild(node.ownerDocument.createTextNode(part))


def nearest(node, local):
    parent = node.parentNode
    while parent is not None:
        if parent.nodeType==parent.ELEMENT_NODE and parent.namespaceURI==W and parent.localName==local:
            return parent
        parent=parent.parentNode


def fill(record, directory, fields, reviewed):
    spec = record.get("master",{})
    case = record["case"]
    for key in ("requester","branch","program","property_type","report_type","purpose"):
        if key not in spec or NORMAL(spec[key])!=NORMAL(case.get(key)):
            raise ValueError(f"Master scope differs from the case or omits {key}")
        if key!="program" and not NORMAL(spec[key]):
            raise ValueError(f"The approved master needs an established {key}")
    evidence = record.get("evidence",{})
    if not (spec.get("blank") is True and spec.get("revision") and evidence.get(spec.get("source"))):
        raise ValueError("The approved blank master needs an issue or revision and a cited authority")
    path = local_path(directory,spec.get("file"))
    if path.suffix.lower()!=".docx":
        raise ValueError("Supply a blank .docx master")
    working = Working({**record,"holds":reviewed["holds"]},fields)
    source = spec["source"]
    details = working.evidence_details.get(source,{})
    if not working.qualified([source],{"approved_form"},case.get("report_date")) or details.get("revision")!=spec["revision"]:
        raise ValueError("Identify the applicable issued master and revision in the dated evidence register")
    raw = path.read_bytes()
    if hashlib.sha256(raw).hexdigest()!=details.get("reviewed_blank_sha256"):
        raise ValueError("Master differs from the independently reviewed and fingerprinted blank")
    reviewed_values = {item["key"]:item for item in reviewed["working"]}
    for section in reviewed["sections"]:
        for item in section["items"]:
            if "text" in item:
                reviewed_values[item["key"]] = dict(value=item["text"],state=item["state"])
    used = set()

    def render(name):
        used.add(name)
        if name=="draft":
            return "UNSIGNED DRAFT FOR HUMAN REVIEW"
        if name.startswith("case."):
            key = name[5:]
            if key not in {"requester","branch","program","property_type","report_type","reference","effective_date","inspection_date","report_date","purpose"}:
                raise ValueError(f"Unknown case placeholder {name!r}")
            return str(case.get(key) or "Pending")
        if name not in fields and name not in working.facts:
            raise ValueError(f"Unknown master field {name!r}")
        if isinstance(fields.get(name),dict):
            raise ValueError(f"Use repeating table row tokens for {name}")
        if name=="certification":
            return "Reserved for the authorized valuer"
        if name.endswith("_words") and name[:-6] in reviewed_values and reviewed_values[name[:-6]]["state"]!="supported":
            return "Pending — underlying figure needs review"
        return str(reviewed_values[name]["value"]) if name in reviewed_values else working.get(name).display()

    def patch(raw, is_body):
        doc = minidom.parseString(raw)
        original_paragraphs = list(doc.getElementsByTagNameNS(W,"p"))
        for row in list(doc.getElementsByTagNameNS(W,"tr")):
            contents = "".join(n.firstChild.data if n.firstChild else "" for n in row.getElementsByTagNameNS(W,"t") if nearest(n,"tr") is row)
            table_names = {m[1].split(".")[1] for m in TOKEN.finditer(contents) if re.fullmatch(r"row\.[a-z_]+\.\d+",m[1])}
            if not table_names:
                continue
            if len(table_names)!=1:
                raise ValueError("Use one data table per repeating Word row")
            name = table_names.pop()
            if not isinstance(fields.get(name),dict):
                raise ValueError(f"Unknown repeating table {name}")
            source = reviewed_values.get(name,{})
            columns = fields[name]["columns"]
            mapped = {int(m[1].split(".")[2]) for m in TOKEN.finditer(contents) if m[1].startswith(f"row.{name}.")}
            if not mapped or min(mapped)<1 or max(mapped)>len(columns):
                raise ValueError(f"Invalid column number for {name}")
            values = source.get("value")
            if not isinstance(values,list):
                values = [[str(values or working.get(name).display())]*len(columns)]
            used.add(name)
            for cells in values:
                clone=row.cloneNode(True)
                def row_value(token):
                    if token.startswith("row."+name+"."):
                        return str(cells[int(token.split(".")[2])-1])
                    return render(token)
                for paragraph in clone.getElementsByTagNameNS(W,"p"):
                    replace_text(paragraph,row_value)
                row.parentNode.insertBefore(clone,row)
            row.parentNode.removeChild(row)
        for paragraph in original_paragraphs:
            parent = paragraph
            while parent.parentNode is not None:
                parent = parent.parentNode
            if parent is doc:
                replace_text(paragraph,render)
        if is_body:
            body=doc.getElementsByTagNameNS(W,"body")[0]
            p=doc.createElementNS(W,"w:p")
            run=doc.createElementNS(W,"w:r")
            label=doc.createElementNS(W,"w:t")
            label.appendChild(doc.createTextNode("UNSIGNED DRAFT FOR HUMAN REVIEW · Master " + str(spec["revision"])))
            run.appendChild(label)
            p.appendChild(run)
            body.insertBefore(p,body.firstChild)
        return doc.toxml(encoding="utf-8")

    output=io.BytesIO()
    with ZipFile(io.BytesIO(raw)) as original, ZipFile(output,"w",compression=ZIP_DEFLATED) as dest:
        names=original.namelist()
        allowed = re.compile(r'^(?:\[Content_Types\]\.xml|_rels/\.rels|docProps/(?:core\.xml|app\.xml|thumbnail\.(?:png|jpe?g))|word/(?:document\.xml|(?:header|footer)\d+\.xml|(?:settings|styles|stylesWithEffects|numbering|webSettings|fontTable)\.xml|theme/theme\d+\.xml|_rels/(?:document|(?:header|footer)\d+|numbering|fontTable)\.xml\.rels|media/[\w. -]+\.(?:png|jpe?g|gif|emf|wmf|svg)|fonts/[\w.-]+\.odttf))$',re.I)
        if len(set(names))!=len(names) or any(not n.endswith("/") and not allowed.fullmatch(n) for n in names):
            raise ValueError("Use a clean Word master. Unsupported package parts, annotations, embedded documents or custom data were found.")
        if "word/document.xml" not in names:
            raise ValueError("Invalid Word master")
        for info in original.infolist():
            data=original.read(info)
            if info.is_dir() or info.filename.lower().startswith("docprops/thumbnail."):
                continue
            if info.filename in ("docProps/core.xml","docProps/app.xml"):
                root=ElementTree.fromstring(data)
                root.clear()
                data=ElementTree.tostring(root,encoding="utf-8",xml_declaration=True)
            if info.filename.endswith(".rels"):
                root=ElementTree.fromstring(data)
                for rel in list(root):
                    if rel.get("TargetMode")=="External":
                        raise ValueError("Use an offline master with local relationships")
                    if rel.get("Type","").endswith("/thumbnail"):
                        root.remove(rel)
                data=ElementTree.tostring(root,encoding="utf-8",xml_declaration=True)
            if info.filename=="[Content_Types].xml":
                root=ElementTree.fromstring(data)
                for elem in list(root):
                    if elem.get("PartName","").lower().startswith("/docprops/thumbnail."):
                        root.remove(elem)
                data=ElementTree.tostring(root,encoding="utf-8",xml_declaration=True)
            if re.fullmatch(r"word/(document|header\d+|footer\d+)\.xml",info.filename):
                if re.search(rb'<w:(ins|del|moveFrom|moveTo|vanish|webHidden|dataBinding|mailMerge)\b',data):
                    raise ValueError("Resolve tracked changes, hidden text and data bindings in the blank master")
                data=patch(data,info.filename=="word/document.xml")
            dest.writestr(info,data)
    if not any(k in fields or k in working.facts for k in used):
        raise ValueError("Map the blank master to valuation fields before filling it")
    return output.getvalue()
