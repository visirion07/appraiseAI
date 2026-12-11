"""Regression checks for lender routing, evidence, monetary bases and offline Word forms."""
import copy
import base64
import hashlib
import io
import json
from pathlib import Path
import sys
import tempfile
import unittest
from xml.etree import ElementTree as ET
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT/"scripts"))
import master
import render_report
import report


class OfflineReports(unittest.TestCase):
    def setUp(self):
        self.record = json.loads((ROOT/"examples/synthetic-row-house.json").read_text())
        self.fields = self.record["fields"]

    def result(self,key):
        return next(r for r in report.build(self.record)["working"] if r["key"]==key)

    def test_units_stage_and_separate_values(self):
        for key,value in {"land_value":"900000","net_construction":"216000","market":"1116000","completed":"1332000",
                          "realizable":"892800","forced":"809100"}.items():
            self.assertEqual(float(self.result(key)["number"]),float(value))
        self.assertEqual(self.result("government")["state"],"pending")
        self.assertIn("900 sq.ft",self.result("land_value")["calculation"])

    def test_real_zero_and_incompatible_area_basis(self):
        self.fields["parcel_rate"]["number"]="0"
        self.assertEqual(self.result("land_value")["number"],"0")
        self.fields["parcel_rate"]["basis"]="carpet"
        self.assertEqual(self.result("market")["state"],"pending")

    def test_wrong_policy_and_rounding(self):
        self.fields["forced_pct"]["applies_to"]=[{"output":"distress","base":"market"}]
        self.assertEqual(self.result("forced")["state"],"pending")
        self.fields["market"]["calc"].update(rounding="down",places=-6)
        self.assertEqual(self.result("market")["state"],"pending")
        self.fields["market"]["calc"]["rounding_source"]="E4"
        self.record["evidence_details"]["E4"]["rounding"]=[{"output":"market","mode":"down","places":-6}]
        self.assertEqual(float(self.result("market")["number"]),1000000)

    def test_dated_rates_and_specific_roles(self):
        self.fields["parcel_rate"]["sources"]=["E6"]
        self.assertEqual(self.result("land_value")["state"],"pending")
        self.fields["parcel_rate"]["sources"]=["E3"]
        self.record["evidence_details"]["E3"]["as_of"]="2025-03-26"
        self.assertEqual(self.result("land_value")["state"],"pending")
        self.fields["market"]={"number":"500","unit":"INR","adoption":"training","sources":["E5"]}
        self.record["evidence_details"]["E5"]["outputs"]=["market"]
        self.assertEqual(self.result("market")["state"],"pending")

    def test_cloned_inputs_and_incompatible_subtotals(self):
        for original in ("parcel_area","parcel_rate","land_value"):
            self.fields[original+"_clone"]=copy.deepcopy(self.fields[original])
        self.fields["land_value_clone"].update(component="another-label",valuation_basis="market_component")
        self.fields["land_value_clone"]["calc"]["args"]=["parcel_area_clone","parcel_rate_clone"]
        self.fields["market"]["calc"]["args"]=["land_value","land_value_clone","net_construction"]
        self.assertEqual(self.result("market")["state"],"pending")
        self.fields["market"]["calc"]["args"]=["net_construction","completed_build"]
        self.assertEqual(self.result("market")["state"],"pending")

    def test_identity_date_and_words(self):
        self.fields["forced_words"]={"text":"Example mismatch","sources":["E1"]}
        self.assertEqual(self.result("forced_words")["state"],"conflict")
        self.fields["identity"]={"state":"pending","reason":"Which parcel is uncertain."}
        self.assertEqual(self.result("market")["state"],"pending")
        del self.fields["identity"]
        del self.record["case"]["effective_date"]
        self.assertEqual(self.result("market")["state"],"pending")

    def test_two_lenders_unknown_and_wrong_family(self):
        self.assertEqual(report.plan(self.record)["form"],"hdfc-standard")
        self.record["case"].update(requester="IDBI Bank",branch="Jaipur")
        self.assertEqual(report.plan(self.record)["form"],"idbi")
        self.record["case"]["requester"]="Unseen requester"
        self.assertEqual(report.plan(self.record)["form"],"working-record")
        self.assertEqual(self.result("market")["state"],"supported")
        self.record["case"].update(requester="HDFC BANK LTD",branch="Vidhyadhar Nagar",property_type="Shop")
        self.record["family_confirmation"]={"source":"E1","reason":"Ordinary intake","report_type":"Land and Building"}
        self.assertEqual(report.plan(self.record)["form"],"working-record")
        self.assertEqual(self.result("market")["state"],"pending")

    def test_mismatched_printed_bank_and_explicit_authority(self):
        case=self.record["case"]
        case.update(requester="Shivalik Small Finance Bank",branch="Jaipur")
        self.assertEqual(report.plan(self.record)["form"],"working-record")
        self.record["template_confirmation"]={"form":"shivalik-manibhavnam","source":"E4","reason":"Mapping verified in exercise instructions"}
        self.record["evidence_details"]["E4"]["confirms"]=[{"form":"shivalik-manibhavnam",
               **{k:case[k] for k in ("requester","program","branch","property_type")}}]
        self.assertEqual(report.plan(self.record)["form"],"shivalik-manibhavnam")

    def test_all_scopes_and_distributed_word_blanks(self):
        with ZipFile(ROOT/"assets/requester-word-forms.zip") as bundle:
            self.assertIsNone(bundle.testzip())
            self.assertEqual(len(bundle.namelist()),len(report.CATALOG["forms"]))
            for form in report.CATALOG["forms"]:
                expected=render_report.docx_report(report.blank_blocks(form))
                content=bundle.read(form["id"]+".docx")
                self.assertEqual(expected,content)
                with ZipFile(io.BytesIO(content)) as doc:
                    self.assertIsNone(doc.testzip())
                    for file in doc.namelist():
                        if file.endswith((".rels",".xml")):
                            ET.fromstring(doc.read(file))
                    self.assertIn(b"{{case.requester}}",doc.read("word/document.xml"))

    def test_local_exhibits_and_missing_files(self):
        with tempfile.TemporaryDirectory() as folder:
            png=base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jabkAAAAASUVORK5CYII=")
            (Path(folder)/"front.png").write_bytes(png)
            self.record["attachments"]=[{"file":"front.png","caption":"Synthetic front view","source":"E2"},
                                        {"file":"missing.jpg","caption":"Second view","source":"E2"}]
            model=report.build(self.record)
            data=render_report.render(model,self.record,folder,".docx")
            self.assertEqual(model["attachment_index"][0][3],"Embedded")
            self.assertTrue(model["attachment_index"][1][3].startswith("Pending"))
            self.assertEqual(next(f for f in model["working"] if f["key"]=="exhibits")["state"],"provisional")
            with ZipFile(io.BytesIO(data)) as z:
                self.assertEqual(z.read("word/media/exhibit1.png"),png)
                self.assertIn(b"relationships/image",z.read("word/_rels/document.xml.rels"))
            with self.assertRaises(ValueError):render_report.local_path(folder,"../outside.png")

    def test_scoped_master_repeating_rows_and_hash(self):
        with tempfile.TemporaryDirectory() as folder:
            path=Path(folder)/"master.docx"
            raw=render_report.docx_report([("title","Issued training form"),("paragraph","{{market_words}}"),
                    ("table",(["Item","Evidence"],[["{{row.sources.1}}","{{row.sources.2}}"]]))])
            path.write_bytes(raw)
            self.record["master"]={k:self.record["case"][k] for k in ("requester","branch","program","property_type","report_type","purpose")}
            self.record["master"].update(file=path.name,source="M",blank=True,revision="training-1")
            self.record["evidence"]["M"]="Synthetic approved blank, revision training-1"
            self.record["evidence_details"]["M"]={"as_of":"2025-03-24","kind":"approved_form","revision":"training-1",
                                                   "reviewed_blank_sha256":hashlib.sha256(raw).hexdigest()}
            def fill():
                return master.fill(self.record,folder,report.FIELDS,report.build(self.record))
            with ZipFile(io.BytesIO(fill())) as output:
                text=" ".join(ET.fromstring(output.read("word/document.xml")).itertext())
            for expected in ("UNSIGNED","Eleven lakh sixteen thousand","Request and case copy","Guideline extract"):
                self.assertIn(expected,text)
            self.record["master"]["report_type"]="Flat"
            with self.assertRaises(ValueError):fill()
            self.record["master"]["report_type"]="Land and Building"
            self.record["evidence_details"]["M"]["reviewed_blank_sha256"]="0"*64
            with self.assertRaises(ValueError):fill()


if __name__=="__main__":
    unittest.main()
