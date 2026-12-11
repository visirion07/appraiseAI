"""Resolve evidence-backed figures for an unsigned valuation draft."""
from dataclasses import dataclass
from datetime import date
from decimal import Decimal, InvalidOperation, ROUND_DOWN, ROUND_HALF_EVEN, ROUND_HALF_UP, localcontext
import re


AREA_M2 = {"sq.m": Decimal("1"), "sq.ft": Decimal("0.09290304"), "sq.yd": Decimal("0.83612736")}
ROUNDING = {"half_up": ROUND_HALF_UP, "half_even": ROUND_HALF_EVEN, "down": ROUND_DOWN}
MONEY = set("agreement_value market completed as_is land_value construction depreciation net_construction government replacement insurance realizable forced distress proposed".split())
VALUE_BASIS = {"agreement_value":"agreement","market":"market_current","as_is":"market_current",
               "completed":"market_completed","land_value":"market_component","net_construction":"market_current",
               "construction":"market_completed","government":"guideline","replacement":"replacement",
               "insurance":"insurance","realizable":"realizable","forced":"forced","distress":"distress","proposed":"proposed"}
DIRECT_ROLES = {
    "agreement_value":{"agreement"}, "government":{"guideline","working"}, "construction":{"cost","working"},
    "replacement":{"cost","working"}, "insurance":{"working"}, "depreciation":{"working"},
    "realizable":{"working"}, "distress":{"working"}, "forced":{"working"}, "proposed":{"working","instruction"},
}


@dataclass
class Result:
    state: str
    value: object = None
    unit: str = ""
    basis: str = ""
    sources: tuple = ()
    reason: str = ""
    working: str = ""

    def display(self):
        if self.state != "supported" and self.value is None:
            return {"pending": "Pending", "conflict": "Conflicting evidence",
                    "not_applicable": "Not applicable", "provisional": "Provisional"}[self.state] + " — " + self.reason
        if isinstance(self.value, Decimal):
            return (decimal_text(self.value) + " " + self.unit).strip()
        return str(self.value or "")


def decimal_text(value):
    text = format(value, ",f")
    return text.rstrip("0").rstrip(".") if "." in text else text


def unit_name(value):
    names = {"sqft": "sq.ft", "sqyd": "sq.yd", "sqm": "sq.m", "ft2": "sq.ft", "yd2": "sq.yd", "m2": "sq.m"}
    parts = value.split("/", 1)
    normalized = re.sub(r"[.\s]", "", parts[-1].lower()).replace("²", "2")
    parts[-1] = names.get(normalized, parts[-1].strip())
    return "/".join(parts)


def currency_words(amount):
    if amount < 0 or amount != amount.quantize(Decimal("0.01")) or amount >= Decimal("1e15"):
        raise ValueError("INR words require a nonnegative, approved rupee/paise amount below 10^15")
    ones = "zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen".split()
    tens = ["", "", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"]

    def spell(n):
        for scale, name in ((10000000, "crore"), (100000, "lakh"), (1000, "thousand"), (100, "hundred")):
            if n >= scale:
                return spell(n // scale) + " " + name + (" " + spell(n % scale) if n % scale else "")
        if n < 20:
            return ones[n]
        return tens[n // 10] + (" " + ones[n % 10] if n % 10 else "")

    rupees, paise = divmod(int(amount * 100), 100)
    return (spell(rupees) + (" rupee" if rupees == 1 else " rupees") +
            (" and " + spell(paise) + (" paisa" if paise == 1 else " paise") if paise else "") + " only").capitalize()


class Working:
    def __init__(self, record, fields):
        self.facts = record.get("fields", {})
        self.evidence = record.get("evidence", {})
        self.fields = fields
        self.evidence_details = record.get("evidence_details",{})
        self.effective_date = record.get("case",{}).get("effective_date","")
        if not isinstance(self.facts, dict) or not isinstance(self.evidence, dict):
            raise ValueError("fields and evidence must be objects")
        self.facts = dict(self.facts)
        case = record.get("case",{})
        source = case.get("source")
        if isinstance(source,str) and self.evidence.get(source):
            cover = {"request":case.get("reference"),"purpose":case.get("purpose"),"asset":case.get("property_type"),
                     "branch":", ".join(str(case[k]) for k in ("requester","branch","program") if case.get(k)),
                     "dates":", ".join(k.replace("_"," ")+" "+str(case[k]) for k in ("inspection_date","effective_date","report_date") if case.get(k))}
            for key, value in cover.items():
                if value:
                    self.facts.setdefault(key,{"text":str(value),"sources":[source]})
        if "exhibits" not in self.facts and record.get("attachments"):
            exhibit_rows = []
            for i, item in enumerate(record["attachments"],1):
                if isinstance(item,dict):
                    exhibit_rows.append({"cells":[str(i),item.get("caption",""),item.get("file","")],
                                         "sources":[item["source"]] if item.get("source") else []})
            if exhibit_rows:
                self.facts["exhibits"] = {"rows":exhibit_rows}
        self.holds = {}
        for hold in record.get("holds", []):
            if not isinstance(hold,dict) or not isinstance(hold.get("reason"),str) or not hold["reason"].strip():
                raise ValueError("Give each hold a reason and affected field IDs")
            keys = hold.get("fields")
            if not isinstance(keys,list) or not keys or not all(isinstance(k,str) for k in keys):
                raise ValueError("List the affected fields for each hold")
            affected = (MONEY if "*values" in keys else set()) | (set(keys)-{"*values"})
            for k in affected:
                self.holds.setdefault(k,[]).append(hold["reason"])
        self.cache = {}
        self.visiting = set()

    def get(self, key):
        if key in self.cache:
            return self.cache[key]
        if key in self.visiting:
            return Result("pending", reason=f"Circular calculation involving {key}")
        self.visiting.add(key)
        try:
            with localcontext() as context:
                context.prec = 40
                result = self.resolve(key)
        except (ValueError, TypeError, ArithmeticError, KeyError) as err:
            result = Result("pending", reason=str(err))
        finally:
            self.visiting.remove(key)
        self.cache[key] = result
        return result

    def refs(self, item, required=True):
        refs = item.get("sources", [])
        if not isinstance(refs, list) or any(not isinstance(ref, str) or not isinstance(self.evidence.get(ref), str) or not self.evidence[ref].strip() for ref in refs):
            raise ValueError("Supply valid evidence IDs with file and location")
        if required and not refs:
            raise ValueError("Evidence or policy location is missing")
        return tuple(dict.fromkeys(refs))

    def qualified(self, refs, kinds, as_of=None):
        try:
            cutoff = date.fromisoformat(as_of or self.effective_date)
        except (TypeError,ValueError):
            return False
        for ref in refs:
            detail = self.evidence_details.get(ref,{})
            if not isinstance(detail,dict) or detail.get("kind") not in kinds:
                continue
            try:
                start = date.fromisoformat(detail.get("as_of",""))
                end = date.fromisoformat(detail["valid_until"]) if detail.get("valid_until") else date.max
            except (TypeError,ValueError):
                continue
            if start <= cutoff <= end:
                return True
        return False

    def resolve(self, key):
        item = self.facts.get(key)
        if key == "certification":
            return Result("pending", reason="Reserved for the authorized valuer after review")
        if key in self.holds:
            return Result("pending", reason=" / ".join(self.holds[key]))
        if key in ("market_words", "realizable_words", "forced_words"):
            base = self.get(key.removesuffix("_words"))
            if base.state == "supported" and base.unit == "INR" and isinstance(base.value, Decimal):
                words = currency_words(base.value)
                if item is not None and (not isinstance(item,dict) or str(item.get("text","")).strip().casefold() != words.casefold()):
                    return Result("conflict", reason="Supplied words disagree with the supported figure. Computed words: " + words, sources=base.sources)
                return Result("supported", words, sources=base.sources, working="Indian currency words from " + key.removesuffix("_words"))
            return Result("pending", reason="A supported INR figure is needed for the words line")
        if item is None:
            return Result("pending", reason="Missing from the supplied working record")
        if not isinstance(item, dict):
            raise ValueError("Each field must record its value or reason and evidence")
        state = item.get("state", "supported")
        if state not in ("supported", "pending", "conflict", "provisional", "not_applicable"):
            raise ValueError("Unknown field status")
        refs = self.refs(item, required=state=="supported" and "rows" not in item)
        if state != "supported":
            if not str(item.get("reason", "")).strip():
                raise ValueError("State the reason and affected input")
            return Result(state, sources=refs, reason=str(item["reason"]))
        if sum(k in item for k in ("text", "number", "rows", "calc")) != 1:
            raise ValueError("Specify exactly one of text, number, rows, or calc")
        if isinstance(self.fields.get(key), dict) and "rows" not in item:
            raise ValueError("The form requires an evidence table with its declared columns")
        if key in MONEY and "number" not in item and "calc" not in item:
            raise ValueError("A value conclusion needs a numeric currency amount or supported calculation")
        if "calc" in item:
            result = self.calculate(key,item["calc"], refs)
            if result.state == "supported" and key in MONEY:
                self.check_amount(result.value,result.unit)
            return result
        if "rows" in item:
            return self.table(key, item["rows"], refs)
        if "number" in item:
            try:
                value = Decimal(str(item["number"]))
            except InvalidOperation as err:
                raise ValueError("Invalid decimal amount") from err
            if not value.is_finite() or abs(value.adjusted()) > 100:
                raise ValueError("Expected a finite decimal of practical size")
            unit = unit_name(str(item.get("unit", "")))
            if not unit:
                raise ValueError("Numeric input is missing its unit or currency")
            if (unit in AREA_M2 or "/" in unit) and value < 0:
                raise ValueError("Area and rate must be nonnegative")
            if key in MONEY:
                self.check_amount(value,unit)
                required = DIRECT_ROLES.get(key,{"market","working"})
                scoped = [ref for ref in refs if key in self.evidence_details.get(ref,{}).get("outputs",[])]
                if not str(item.get("adoption","")).strip() or not self.qualified(scoped,required):
                    raise ValueError("Cite the dated supporting schedule or instruction and record the reconciliation for a directly adopted figure")
            if "/" in unit and not self.qualified(refs,{"market","cost","guideline","working"}):
                raise ValueError("Adopted rate needs dated, applicable market, cost, guideline or verified working evidence")
            return Result(state, value, unit, str(item.get("basis", "")).strip().casefold(), refs)
        if not isinstance(item["text"], str) or not item["text"].strip():
            raise ValueError("Text field is empty")
        return Result(state, item["text"], sources=refs)

    @staticmethod
    def check_amount(value, unit):
        if not re.fullmatch("[A-Z]{3}",unit) or value < 0:
            raise ValueError("A value conclusion needs a nonnegative amount in a currency")

    def table(self, key, rows, refs):
        spec = self.fields.get(key)
        if not isinstance(spec, dict) or not isinstance(rows, list) or not rows:
            raise ValueError("Supply evidence rows for the declared table")
        output, collected, issues = [], list(refs), []
        for i, row in enumerate(rows, 1):
            cells = row.get("cells") if isinstance(row, dict) else None
            if not isinstance(cells, list) or len(cells) != len(spec["columns"]):
                raise ValueError(f"Row {i} needs {len(spec['columns'])} cells")
            row_refs = self.refs(row, required=not refs)
            collected.extend(row_refs)
            current = []
            for cell in cells:
                if isinstance(cell, dict) and isinstance(cell.get("ref"), str):
                    part = self.get(cell["ref"])
                    current.append(part.display())
                    collected.extend(part.sources)
                    if part.state not in ("supported", "not_applicable"):
                        issues.append(f"row {i}, {cell['ref']}")
                elif isinstance(cell, str) and cell.strip():
                    current.append(cell)
                else:
                    current.append("Pending")
                    issues.append(f"row {i}, column {len(current)}")
            output.append(current)
        return Result("provisional" if issues else "supported", output, sources=tuple(dict.fromkeys(collected)), reason=", ".join(issues))

    def calculate(self, key, calc, refs):
        if not isinstance(calc, dict):
            raise ValueError("Invalid calculation")
        args, op = calc.get("args"), calc.get("op")
        if not isinstance(args, list) or not args or not all(isinstance(k, str) for k in args):
            raise ValueError("Supply calculation input field IDs")
        if len(set(args)) != len(args):
            raise ValueError("Duplicate input in a calculation")
        parts = [self.get(k) for k in args]
        sources = tuple(dict.fromkeys([*refs, *(s for p in parts for s in p.sources)]))
        blocked = [f"{k} ({p.reason or p.state})" for k,p in zip(args,parts) if p.state != "supported"]
        if blocked:
            return Result("pending", sources=sources, reason="Depends on " + ", ".join(blocked))
        if not all(isinstance(p.value, Decimal) for p in parts):
            raise ValueError("Calculations require numeric inputs")
        a = parts[0]
        unit, basis = a.unit, a.basis
        if op in ("area_rate", "percent", "subtract"):
            if len(parts) != 2:
                raise ValueError(f"{op} requires two inputs")
            b = parts[1]
        if op == "area_rate":
            currency, sep, denom = b.unit.partition("/")
            if a.unit not in AREA_M2 or not sep or denom not in AREA_M2 or not re.fullmatch("[A-Z]{3}", currency):
                raise ValueError("Area and a currency-per-area rate are required")
            if not a.basis or a.basis != b.basis:
                raise ValueError("Area and rate bases differ or are missing")
            if a.value < 0 or b.value < 0:
                raise ValueError("Area and rate must be nonnegative")
            valuation = self.value_basis(key)
            if valuation:
                kinds = ({"guideline","working"} if valuation=="guideline" else
                         {"cost","working"} if key in ("construction","replacement","insurance") else
                         {"market","working"})
                if not self.qualified(b.sources,kinds):
                    raise ValueError("Rate evidence belongs to a different valuation schedule or date")
            converted = a.value * AREA_M2[a.unit] / AREA_M2[denom]
            value = converted * b.value
            unit = currency
        elif op == "percent":
            if b.unit != "%" or not (0 <= b.value <= 100):
                raise ValueError("Percentage must be a supported value from 0 to 100")
            factor = self.facts.get(args[1],{})
            if {"output":key,"base":args[0]} not in factor.get("applies_to",[]):
                raise ValueError("Percentage evidence does not name this output and input base")
            allowed = {"instruction","working"} if key in ("realizable","distress","forced","insurance") else {"inspection","cost","instruction","working"}
            if not self.qualified(b.sources,allowed):
                raise ValueError("Document the applicable percentage authority and date for this output")
            value = a.value * b.value / 100
        elif op in ("sum", "subtract"):
            if any(p.unit != unit for p in parts):
                raise ValueError("Inputs must have the same unit or currency")
            if (unit in AREA_M2 or "/" in unit) and (not basis or any(p.basis != basis for p in parts)):
                raise ValueError("Quantities on different or unspecified area bases cannot be combined")
            if re.fullmatch("[A-Z]{3}",unit):
                bases = {self.value_basis(k) for k in args}
                target = self.value_basis(key)
                if "" in bases or not target:
                    raise ValueError("Identify the valuation_basis of each monetary subtotal and its total")
                distinct = bases - {"market_component"}
                if len(distinct)>1 or (distinct and target not in distinct) or ("market_component" in bases and target not in ("market_component","market_current","market_completed")):
                    raise ValueError("Monetary schedules have incompatible valuation bases")
                basis = target
            if op == "sum":
                counted = set()
                for arg in args:
                    components = self.additive_components(arg)
                    if counted & components:
                        raise ValueError("Overlapping parcel, floor or component in the total")
                    counted.update(components)
            value = sum(p.value for p in parts) if op == "sum" else a.value - b.value
        else:
            raise ValueError(f"Unsupported calculation {op!r}")
        if "places" in calc or "rounding" in calc:
            places = calc.get("places")
            if type(places) is not int or not -6 <= places <= 8 or calc.get("rounding") not in ROUNDING:
                raise ValueError("Supply rounding mode and decimal places together")
            authority = calc.get("rounding_source")
            rule = {"output":key,"mode":calc["rounding"],"places":places}
            if (not isinstance(authority,str) or authority not in refs or
                    not self.qualified([authority],{"instruction","working"}) or
                    rule not in self.evidence_details[authority].get("rounding",[])):
                raise ValueError("Rounding needs a dated instruction naming this output, mode and decimal places")
            value = value.quantize(Decimal(1).scaleb(-places), rounding=ROUNDING[calc["rounding"]])
        details = f"{op}(" + ", ".join(f"{k}={p.display()}" for k,p in zip(args,parts)) + ")"
        if op=="area_rate":
            details += f", {a.basis} area {decimal_text(converted)} {denom} × {b.display()}"
        if "rounding" in calc:
            details += f", {calc['rounding']} to {calc['places']} decimal places"
        return Result("supported", value, unit, basis, sources, working=details)

    def value_basis(self,key):
        item = self.facts.get(key,{})
        explicit = item.get("valuation_basis","") if isinstance(item,dict) else ""
        if key in VALUE_BASIS and explicit and explicit != VALUE_BASIS[key]:
            raise ValueError(f"Valuation basis conflicts with the definition of {key}")
        return VALUE_BASIS.get(key,explicit)

    def additive_components(self,key):
        item = self.facts.get(key,{})
        calc = item.get("calc",{}) if isinstance(item,dict) else {}
        result = {("field",key)}
        if item.get("component"):
            result.add(("component",str(item["component"])))
        op = calc.get("op")
        args = calc.get("args",[])
        if op=="sum":
            for child in args:
                result.update(self.additive_components(child))
        elif op in ("subtract","percent"):
            result.update(self.additive_components(args[0]))
        elif op=="area_rate":
            result.add(("quantity and rate",*args))
            # Distinct field IDs may transcribe the same area and rate from the same lines.
            # Different floors with the same figures need distinct source locators.
            parts = [self.get(arg) for arg in args]
            result.add(("source quantity and rate",*((part.value,part.unit,part.basis,tuple(sorted(part.sources))) for part in parts)))
        elif "number" in item:
            part = self.get(key)
            result.add(("source amount",part.value,part.unit,tuple(sorted(part.sources))))
        return result
