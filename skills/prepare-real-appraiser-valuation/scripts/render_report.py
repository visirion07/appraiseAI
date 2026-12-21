"""Offline rendering of an unsigned report and its review appendix."""
import base64
import html
import io
import json
import re
import shutil
import struct
import subprocess
import tempfile
from pathlib import Path
from xml.sax.saxutils import escape
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo


def local_path(directory, file):
    if not isinstance(file, str) or not file or Path(file).is_absolute():
        raise ValueError("Use a relative file path within the case folder")
    root = Path(directory).resolve()
    path = (root / file).resolve()
    if not path.is_relative_to(root):
        raise ValueError("Exhibit or master path is outside the case folder")
    return path


def image_size(data):
    if data[:8] == b"\x89PNG\r\n\x1a\n" and data[12:16] == b"IHDR":
        w, h = struct.unpack(">II", data[16:24])
        if w and h:
            return "png", w, h
    if data.startswith(b"\xff\xd8"):
        stream = io.BytesIO(data[2:])
        while stream.read(1) == b"\xff":
            marker = stream.read(1)
            while marker == b"\xff":
                marker = stream.read(1)
            if not marker or marker in (b"\xd9", b"\xda"):
                break
            if marker == b"\x01" or 0xD0 <= marker[0] <= 0xD7:
                continue
            length = int.from_bytes(stream.read(2), "big")
            if length < 2:
                break
            segment = stream.read(length - 2)
            if marker[0] in (0xC0, 0xC1, 0xC2, 0xC3) and len(segment) >= 5:
                h, w = struct.unpack(">HH", segment[1:5])
                if w and h:
                    return "jpg", w, h
    raise ValueError("Provide a valid PNG or JPEG page image")


def exhibits(model, record, directory):
    images, index = [], []
    items = record.get("attachments", [])
    if not isinstance(items, list):
        raise ValueError("attachments must be a list")
    for i, item in enumerate(items, 1):
        if not isinstance(item, dict):
            raise ValueError(f"Attachment {i} must include a file, caption and source ID")
        file, caption, source = (item.get(k, "") for k in ("file", "caption", "source"))
        try:
            path = local_path(directory, file)
            if not isinstance(caption, str) or not caption.strip() or not model["evidence"].get(source):
                raise ValueError("Supply a caption and a valid evidence reference")
            if not path.is_file():
                raise ValueError("Referenced file is missing")
            if path.suffix.lower() not in (".png", ".jpg", ".jpeg"):
                state = "Indexed separately. Supply page images to reproduce this exhibit in the report."
                model["review_questions"].append(f"Exhibit {i} — {state}")
            else:
                data = path.read_bytes()
                fmt, w, h = image_size(data)
                images.append((caption, source, fmt, w, h, data))
                state = "Embedded"
        except (ValueError, OSError, struct.error) as err:
            state = "Pending — " + str(err)
            model["review_questions"].append(f"Exhibit {i} — {state}")
        index.append([str(caption), str(source), str(file), state])
    model["attachment_index"] = index
    unavailable = {row[2]:row[3] for row in index if row[3].startswith("Pending")}
    if unavailable:
        entries = [i for section in model["sections"] for i in section["items"] if i["key"]=="exhibits"]
        entries.extend(i for i in model["working"] if i["key"]=="exhibits")
        for entry in entries:
            rows = entry.get("rows",entry.get("value",[]))
            if isinstance(rows,list) and any(any(cell in unavailable for cell in row) for row in rows):
                entry["state"] = "provisional"
                entry["reason"] = "One or more referenced exhibits could not be embedded. See the exhibit index."
    return images


def text_value(value):
    if isinstance(value, list):
        return "\n".join(" | ".join(str(c) for c in row) for row in value)
    return str(value)


def sections(model, images):
    yield "title", model["title"]
    yield "paragraph", model["review_status"]
    keys = [("reference","Case reference"), ("requester","Requester"), ("branch","Branch"), ("program","Program"),
            ("property_type","Property type"), ("report_type","Valuation family"), ("effective_date","Effective date")]
    yield "table", (["Engagement", "As supplied"], [[label, model["case"][key]] for key,label in keys if model["case"].get(key)])
    yield "paragraph", f"{model['template_status']} · {model['edition']}"
    for section in model["sections"]:
        yield "heading", section["heading"]
        if section["note"]:
            yield "paragraph", section["note"]
        rows = []
        for field in section["items"]:
            refs = ", ".join(field["sources"])
            if "rows" in field:
                if rows:
                    yield "table", (["Particulars", "Recorded detail"], rows)
                    rows = []
                yield "subheading", field["label"] + (f" [{refs}]" if refs else "")
                yield "table", (field["columns"], field["rows"])
                if field.get("reason"):
                    yield "paragraph", "Review — " + field["reason"]
            else:
                rows.append([field["label"], field["text"] + (f" [{refs}]" if refs else "")])
        if rows:
            yield "table", (["Particulars", "Recorded detail"], rows)
    if model["attachment_index"]:
        yield "heading", "Exhibit index"
        yield "table", (["Caption", "Evidence", "Local file", "Status"], model["attachment_index"])
    for caption, source, fmt, w, h, data in images:
        yield "subheading", f"{caption} [{source}]"
        yield "image", (fmt, w, h, data)
    yield "heading", "Office review appendix"
    yield "paragraph", "Form selection · " + " ".join(model["routing_notes"])
    for note in model["form_guidance"]:
        yield "paragraph", note
    yield "subheading", "Evidence register"
    yield "table", (["ID", "Source and locator"], list(model["evidence"].items()) or [["Pending", "Evidence register is empty"]])
    yield "subheading", "Working and reconciliation"
    work = [[r["key"], text_value(r["value"]), (r["calculation"] or r["basis"] or r["state"]) +
             (" [" + ", ".join(r["sources"]) + "]" if r["sources"] else "")] for r in model["working"] if not isinstance(r["value"],list)]
    if work:
        yield "table", (["Field or component", "Value", "Basis, working and evidence"], work)
    shown = {item["key"] for section in model["sections"] for item in section["items"] if "rows" in item}
    for row in model["working"]:
        if isinstance(row["value"],list) and row["key"] not in shown:
            yield "subheading", row["key"] + " [" + ", ".join(row["sources"]) + "]"
            yield "table", (row["columns"], row["value"])
    if model["review_questions"]:
        yield "subheading", "Decisions and missing evidence"
        for number, issue in enumerate(model["review_questions"], 1):
            yield "paragraph", f"{number}. {issue}"
    yield "paragraph", "Authorized valuer review and signature ____________________    Date __________"


def html_report(blocks):
    esc = lambda value: html.escape(str(value)).replace("\n","<br>")
    out = ['<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Unsigned valuation draft</title><style>',
           '@page{size:A4;margin:18mm}body{max-width:175mm;margin:16mm auto;font:10.5pt/1.4 Arial,sans-serif;color:#1b1b1b}h1{font-size:20pt}h2{font-size:14pt;border-bottom:1px solid #e86c3d}h3{font-size:11pt}h1,h2,h3{break-after:avoid;color:#6e351f}table{width:100%;border-collapse:collapse;margin:5pt 0 12pt;table-layout:fixed}th,td{padding:4pt 6pt;border:1px solid #d6c8bf;text-align:left;vertical-align:top;word-wrap:break-word;white-space:normal}th{background:#fff1ea}thead{display:table-header-group}img{max-width:100%;max-height:185mm}p{margin:4pt 0} @media print{body{margin:0;max-width:none}}',
           '</style></head><body>']
    tags = {"title":"h1","heading":"h2","subheading":"h3","paragraph":"p"}
    for kind, part in blocks:
        if kind in tags:
            out.append(f"<{tags[kind]}>{esc(part)}</{tags[kind]}>")
        elif kind=="table":
            cols, rows = part
            out.append("<table><thead><tr>" + "".join(f"<th>{esc(c)}</th>" for c in cols) + "</tr></thead><tbody>")
            out.extend("<tr>" + "".join(f"<td>{esc(c)}</td>" for c in row) + "</tr>" for row in rows)
            out.append("</tbody></table>")
        else:
            fmt, _, _, data = part
            mime = "jpeg" if fmt=="jpg" else "png"
            out.append('<img alt="Supplied exhibit" src="data:image/' + mime + ';base64,' + base64.b64encode(data).decode() + '">')
    return ("".join(out) + "</body></html>").encode()


W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
REL = "http://schemas.openxmlformats.org/package/2006/relationships"
CT = "http://schemas.openxmlformats.org/package/2006/content-types"
WORD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
PAGE_WIDTH = 9638


def wp(value, style=""):
    txt = '<w:br/>'.join('<w:t xml:space="preserve">' + escape(s) + '</w:t>' for s in str(value).split("\n"))
    properties = f'<w:pPr><w:pStyle w:val="{style}"/></w:pPr>' if style else ''
    return f'<w:p>{properties}<w:r>{txt}</w:r></w:p>'


def doc_table(cols, rows):
    n = len(cols)
    widths = [int(PAGE_WIDTH*p) for p in ([0.36,0.64] if n==2 else ([0.21,0.34,0.45] if n==3 else [1/n]*n))]
    borders = ''.join(f'<w:{side} w:val="single" w:sz="4" w:color="B1BEC4"/>' for side in ('top','left','bottom','right','insideH','insideV'))
    out = [f'<w:tbl><w:tblPr><w:tblW w:w="{PAGE_WIDTH}" w:type="dxa"/><w:tblBorders>{borders}</w:tblBorders><w:tblLayout w:type="fixed"/></w:tblPr><w:tblGrid>',
           ''.join(f'<w:gridCol w:w="{w}"/>' for w in widths), '</w:tblGrid>']
    for i, row in enumerate([cols,*rows]):
        out.append('<w:tr>' + ('<w:trPr><w:tblHeader/></w:trPr>' if i==0 else ''))
        for width, cell in zip(widths,row):
            shade = '<w:shd w:fill="E5ECEF"/>' if i==0 else ''
            out.append(f'<w:tc><w:tcPr><w:tcW w:w="{width}" w:type="dxa"/>{shade}</w:tcPr>{wp(cell,"CellHead" if i==0 else "Cell")}</w:tc>')
        out.append('</w:tr>')
    return ''.join(out)+'</w:tbl>'


def drawing(number,w,h):
    scale = min(5600000/w, 5750000/h)
    cx, cy = round(w*scale), round(h*scale)
    return f'''<w:p><w:r><w:drawing><wp:inline xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"><wp:extent cx="{cx}" cy="{cy}"/><wp:docPr id="{number}" name="Exhibit {number}"/><a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:nvPicPr><pic:cNvPr id="0" name="Exhibit"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="img{number}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="{cx}" cy="{cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>'''


def write_part(package, name, data):
    entry = ZipInfo(name, date_time=(1980,1,1,0,0,0))
    entry.compress_type = ZIP_DEFLATED
    package.writestr(entry,data)


def docx_report(blocks):
    body, images = [], []
    style = {"title":"Title","heading":"Heading1","subheading":"Heading2","paragraph":"Normal"}
    for kind,part in blocks:
        if kind in style:
            body.append(wp(part,style[kind]))
        elif kind=="table":
            body.append(doc_table(*part))
        else:
            fmt,w,h,data = part
            images.append((fmt,data))
            body.append(drawing(len(images),w,h))
    section = '<w:sectPr><w:footerReference w:type="default" r:id="footer"/><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1021" w:bottom="1021" w:left="1134" w:right="1134" w:header="500" w:footer="500"/></w:sectPr>'
    styles = []
    for key, sz, bold, space in [('Normal',21,False,75),('Title',38,True,200),('Heading1',29,True,130),('Heading2',23,True,100),('Cell',18,False,40),('CellHead',18,True,40)]:
        keep = '<w:keepNext/>' if key in ('Title','Heading1','Heading2') else ''
        before = 160 if key.startswith('Heading') else 0
        styles.append(f'<w:style w:type="paragraph" w:styleId="{key}"><w:name w:val="{key}"/><w:pPr>{keep}<w:spacing w:before="{before}" w:after="{space}"/></w:pPr><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/>' +
                      ('<w:b/>' if bold else '') + f'<w:sz w:val="{sz}"/></w:rPr></w:style>')
    rels = [(key,typ,file) for key,typ,file in [('styles','styles','styles.xml'),('footer','footer','footer1.xml')]]
    output = io.BytesIO()
    with ZipFile(output,"w",compression=ZIP_DEFLATED) as z:
        for n,(fmt,data) in enumerate(images,1):
            file = f"media/exhibit{n}.{fmt}"
            write_part(z,"word/"+file,data)
            rels.append((f"img{n}","image",file))
        types = '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/><Default Extension="jpg" ContentType="image/jpeg"/>'
        for part,typ in [('document','document.main'),('styles','styles'),('footer1','footer')]:
            types += f'<Override PartName="/word/{part}.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.{typ}+xml"/>'
        write_part(z,"[Content_Types].xml",WORD+f'<Types xmlns="{CT}">{types}</Types>')
        write_part(z,"_rels/.rels",WORD+f'<Relationships xmlns="{REL}"><Relationship Id="document" Type="{R}/officeDocument" Target="word/document.xml"/></Relationships>')
        write_part(z,"word/document.xml",WORD+f'<w:document xmlns:w="{W}" xmlns:r="{R}"><w:body>'+''.join(body)+section+'</w:body></w:document>')
        write_part(z,"word/styles.xml",WORD+f'<w:styles xmlns:w="{W}">'+''.join(styles)+'</w:styles>')
        write_part(z,"word/_rels/document.xml.rels",WORD+f'<Relationships xmlns="{REL}">'+''.join(f'<Relationship Id="{k}" Type="{R}/{typ}" Target="{f}"/>' for k,typ,f in rels)+'</Relationships>')
        write_part(z,"word/footer1.xml",WORD+f'<w:ftr xmlns:w="{W}"><w:p><w:r><w:t>Unsigned valuation draft   ·   </w:t></w:r><w:fldSimple w:instr="PAGE"/></w:p></w:ftr>')
    return output.getvalue()


TEX_ESCAPE = dict(zip('\\{}%$&#_^~', [r'\textbackslash{}',r'\{',r'\}',r'\%',r'\$',r'\&',r'\#',r'\_',r'\textasciicircum{}',r'\textasciitilde{}']))


def tex(value):
    value = str(value).replace("\n"," ")
    return ''.join(TEX_ESCAPE.get(c,c) for c in value)


def pdf_report(blocks):
    with tempfile.TemporaryDirectory() as directory:
        folder = Path(directory)
        office = shutil.which("soffice") or shutil.which("libreoffice")
        if office:
            (folder/"report.docx").write_bytes(docx_report(blocks))
            args = [office, "-env:UserInstallation="+(folder/"profile").as_uri(), "--headless","--convert-to","pdf","--outdir",str(folder),"report.docx"]
        else:
            engine = shutil.which("xelatex")
            if not engine:
                raise ValueError("PDF needs local LibreOffice or XeLaTeX. The standalone HTML also supports Print to PDF.")
            out = [r"""\documentclass[10pt,a4paper]{article}
\usepackage[margin=18mm,footskip=10mm]{geometry}
\usepackage{fontspec,longtable,array,xcolor,colortbl,graphicx,fancyhdr,needspace}
\IfFontExistsTF{Arial}{\setsansfont{Arial}}{\setsansfont{lmsans10-regular.otf}}\renewcommand{\familydefault}{\sfdefault}
\pagestyle{fancy}\fancyhf{}\fancyfoot[L]{\footnotesize Unsigned valuation draft}\fancyfoot[R]{\thepage}
\renewcommand{\headrulewidth}{0pt}\setlength{\parindent}{0pt}\setlength{\parskip}{3pt}
\setlength{\tabcolsep}{3pt}\setlength{\LTpre}{2pt}\setlength{\LTpost}{5pt}
\renewcommand{\arraystretch}{1.18}\emergencystretch=2em\raggedbottom\sloppy
\begin{document}"""]
            styles = {"title":r"\LARGE\bfseries","heading":r"\Large\bfseries","subheading":r"\normalsize\bfseries"}
            for i,(kind,part) in enumerate(blocks):
                if kind in styles:
                    out.append(r'\Needspace{4\baselineskip}\par\medskip{'+styles[kind]+' '+tex(part)+r'\par}')
                elif kind=="paragraph":
                    out.append(tex(part)+r'\par')
                elif kind=="table":
                    cols,rows = part
                    n=len(cols)
                    widths = [0.36,0.64] if n==2 else ([0.21,0.34,0.45] if n==3 else [1/n]*n)
                    spec=''.join('>{\\raggedright\\arraybackslash}p{\\dimexpr '+f'{w:.6f}'+r'\linewidth-2\tabcolsep\relax}' for w in widths)
                    out.append(r'{\small\begin{longtable}{'+spec+'}')
                    out.append(r'\rowcolor[HTML]{FFF1EA}'+ ' & '.join(r'\textbf{'+tex(c)+'}' for c in cols)+ r' \\ \endhead')
                    out.extend(' & '.join(tex(c) for c in row)+r' \\ \hline' for row in rows)
                    out.append(r'\end{longtable}}')
                else:
                    fmt,_,_,data=part
                    file=f"exhibit{i}.{fmt}"
                    (folder/file).write_bytes(data)
                    out.append(r'\includegraphics[width=.94\linewidth,height=.65\textheight,keepaspectratio]{'+file+r'}\par')
            (folder/"report.tex").write_text("\n".join([*out,r"\end{document}"]),encoding="utf-8")
            args = [engine,"-no-shell-escape","-halt-on-error","-interaction=batchmode","report.tex"]
        worked = subprocess.run(args,cwd=folder,stdout=subprocess.PIPE,stderr=subprocess.STDOUT,timeout=120)
        pdf = folder/"report.pdf"
        if worked.returncode or not pdf.is_file():
            raise RuntimeError("Local PDF conversion failed. Check local fonts and converter installation, or print the generated HTML to PDF.")
        log = folder/"report.log"
        if log.is_file() and "Missing character:" in log.read_text(errors="replace"):
            raise ValueError("The PDF font lacks a character used in this case. Print the HTML or use Word or LibreOffice with a suitable font.")
        return pdf.read_bytes()


def render(model, record, directory, suffix):
    images = exhibits(model,record,directory)
    if suffix==".json":
        return (json.dumps(model,indent=2,ensure_ascii=False)+"\n").encode()
    blocks = list(sections(model,images))
    functions = {".html":html_report, ".docx":docx_report, ".pdf":pdf_report}
    if suffix not in functions:
        raise ValueError("Choose a .docx, .pdf, .html or .json output")
    return functions[suffix](blocks)
