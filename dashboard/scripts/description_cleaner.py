"""Clean noisy City of Austin permit descriptions and chunk them into consolidated scope tags."""

from __future__ import annotations

import re
from typing import Iterable

# Ordered boilerplate prefixes/suffixes commonly found in City of Austin AMANDA / Socrata descriptions.
_PREFIX_PATTERNS = [
    re.compile(r"^\s*(?:REV(?:ISION)?\s*#?\s*\d+|BLDG\.?\s*\d+|LOT\s*\d+)\s*[-–:;]?\s*", re.I),
    re.compile(r"^\s*\*+[^*]+\*+\s*", re.I),
    re.compile(r"^\s*(?:expedited|express)\s*(?:review)?\s*[-–:]\s*", re.I),
    re.compile(r"^\s*(?:secondary|master)?\s*(?:mechanical|electrical|plumbing)\s+contractor\s*[-–:]\s*", re.I),
    re.compile(r"^\s*etj\s*[-–:]\s*", re.I),
    re.compile(r"^\s*bldg\.?\s*\d+(?:\s*;\s*units?\s*[\d\s&,-]+)?\s*[-–:]\s*", re.I),
]

_INLINE_REVIEW_PATTERNS = [
    re.compile(
        r"\be-?plan(?:\s+review)?\s*[-–:\s]+\s*(?:(?:residential|commercial|expedited|express)\s+)*review\s*[-–:]?\s*(?:\[\s*approved\s*\]\s*)?",
        re.I,
    ),
    re.compile(r"\be-?plan(?:\s+review)?\s*[-–:]\s*(?:\[\s*approved\s*\]\s*)?", re.I),
    re.compile(r"\[\s*approved\s*\]\s*", re.I),
]

_NOISE_PATTERNS = [
    re.compile(r"\bREVISION\s*#?\s*\d+\b.*$", re.I | re.S),
    re.compile(r"\*{2,}[^*]*\*{2,}", re.I),
    re.compile(r"\*{2,}\s*(?:AFD|REVIEWED).*$", re.I | re.S),
    re.compile(r"\(\s*(?:THIS PERMIT|separate permit)\s*\)", re.I),
    re.compile(r"\b(?:SP|C\d+)-\d{4}-\d+[A-Z]?\b"),
    re.compile(r"\bFFE\s*:\s*[\d.]+\b", re.I),
]

_TAG_RULES: list[tuple[str, re.Pattern[str]]] = [
    ("New Mixed-Use Multifamily", re.compile(r"mixed[- ]?use.*multi[- ]?family|multi[- ]?family.*mixed[- ]?use", re.I)),
    ("New Duplex / Condo", re.compile(r"\b(?:duplex|two[- ]?family|two[- ]?unit|2[- ]?unit|condo|condominium|townhouse|townhome)\b", re.I)),
    ("New Multifamily", re.compile(r"\b(?:multi[- ]?family|apartments?|three[- ]?unit|3[- ]?unit|4[- ]?unit|\d+[- ]?story.*multi)\b", re.I)),
    ("New Single-Family Residence", re.compile(r"\b(?:single[- ]?family|sfr|sfh|sf\s*res|single\s+family\s+dwelling)\b|\d+[- ]?story.*\b(?:bedroom|bath|residence|dwelling)\b", re.I)),
    ("Interior Remodel", re.compile(r"\binterior\s*(?:remodel|renovation|alteration)|\bremodel\s+(?:labs?|office|kitchen|bath|existing)|(?:kitchen|bathroom)\s+remodel", re.I)),
    ("Exterior / Structural Remodel", re.compile(r"\b(?:exterior\s*remodel|addition\s+and\s+remodel|size[- ]?for[- ]?size\s+replace|window.*replace)\b", re.I)),
    ("Commercial Finish-Out", re.compile(r"\b(?:finish[- ]?out|spec\s+suite|tenant\s+improvement|office\s+suite)\b", re.I)),
    ("Shell Building", re.compile(r"\b(?:retail\s+shell|shell\s+(?:building|space)|shell)\b", re.I)),
    ("Parking Garage", re.compile(r"\b(?:parking\s+garage|podium\s+parking)\b", re.I)),
    ("Food & Beverage / Retail", re.compile(r"\b(?:restaurant|brewery|food\s+(?:sales|prep)|convenience\s+store|kitchen\s+hood|retail)\b", re.I)),
    ("EV / Solar / Battery", re.compile(r"\b(?:ev\b|electric\s+vehicle|charg(?:er|ing)|rooftop\s+solar|solar\s+system|photovoltaic|battery|auxiliary\s+power)\b", re.I)),
    ("Electrical Service Upgrade", re.compile(r"\b(?:service\s+upgrade|subpanel|meter\s+loop|backfed\s+breaker|electrical)\b", re.I)),
    ("ADU / Accessory Structure", re.compile(r"\b(?:adu|accessory\s+(?:dwelling|to\s+primary)|casita|guest\s+house|pergola|pavilion|boat\s+dock|detached\s+garage|cabana|barn)\b", re.I)),
    ("Pool & Spa", re.compile(r"\b(?:swimming\s+pool|inground\s+pool|in[- ]?ground.*pool|pool/spa|pool\s+with\b|\bpool\b)\b", re.I)),
    ("HVAC / Mechanical", re.compile(r"\b(?:hvac|air\s+conditioning|condenser|furnace|ductwork|mechanical)\b", re.I)),
    ("Water Heater / Plumbing", re.compile(r"\b(?:water\s+heater|plumbing|sewer|gas\s+line|irrigation|backflow)\b", re.I)),
    ("Driveway / Curb / Sidewalk", re.compile(r"\b(?:driveway|curb\s*&\s*gutter|sidewalk|approach)\b", re.I)),
    ("Demolition", re.compile(r"\b(?:demolition|interior\s+non[- ]?structural\s+demo|\bdemo\b)\b", re.I)),
]

_LEAD_VERBS = re.compile(
    r"^(?:new\s+construction\s+of\s+(?:a|an|the)?\s*|construction\s+of\s+(?:a|an|the)?\s*|installation\s+of\s+|install\s+|replacement\s+of\s+(?:an\s+existing\s+)?|replace\s+)",
    re.I,
)


def clean_description_text(raw: str | None, max_len: int = 160) -> str:
    """Strip City of Austin review boilerplate (`ePlan:`, `Express:`, revision notes) and normalize spacing."""
    if not raw:
        return ""
    text = " ".join(str(raw).replace("\r", " ").replace("\n", " ").split())
    for pat in _INLINE_REVIEW_PATTERNS:
        text = pat.sub("", text)
    for _ in range(2):
        for pat in _PREFIX_PATTERNS:
            text = pat.sub("", text)
    for pat in _NOISE_PATTERNS:
        text = pat.sub(" ", text)

    text = " ".join(text.split()).strip(" -–:;,.")
    if len(text) > max_len:
        text = text[: max_len - 1].rsplit(" ", 1)[0].rstrip(" ,;:-") + "…"
    return text


def _fallback_chunk_label(cleaned: str) -> str:
    """Produce a concise 2-4 word fallback phrase when no canonical scope rule matched."""
    stripped = _LEAD_VERBS.sub("", cleaned).strip()
    stripped = re.sub(r"\([^)]*\)|\[[^\]]*\]", "", stripped)
    words = [
        w.strip(".,;:-/")
        for w in stripped.split()
        if w.strip(".,;:-/") and not re.fullmatch(r"[\d./xX'\"-]+", w.strip(".,;:-/"))
    ]
    alpha_words = [w for w in words if re.search(r"[a-zA-Z]{2,}", w)]
    if len(alpha_words) < 2:
        return ""
    return " ".join(alpha_words[:4]).title()


def extract_consolidated_tags(
    cleaned_snippets: Iterable[str],
    *,
    work_class: str | None = None,
    max_tags: int = 5,
) -> list[str]:
    """Chunk cleaned permit descriptions into concise, canonical scope tags."""
    tags: list[str] = []
    seen: set[str] = set()

    for snippet in cleaned_snippets:
        if not snippet:
            continue
        matched_any = False
        for tag_label, pattern in _TAG_RULES:
            if pattern.search(snippet):
                matched_any = True
                if tag_label not in seen:
                    seen.add(tag_label)
                    tags.append(tag_label)
                    if len(tags) >= max_tags:
                        return tags
        if not matched_any:
            fallback = _fallback_chunk_label(snippet)
            if fallback and fallback not in seen:
                seen.add(fallback)
                tags.append(fallback)
                if len(tags) >= max_tags:
                    return tags

    if not tags and work_class:
        wc = work_class.strip()
        if wc and wc.lower() != "unspecified":
            tags.append(wc)

    return tags


def enrich_permit_location_row(row: dict) -> dict:
    """Clean `consolidated_descriptions` and attach `cleaned_descriptions` + `consolidated_tags`."""
    raw_blob = row.get("consolidated_descriptions")
    cleaned_list: list[str] = []
    seen_lower: set[str] = set()

    if isinstance(raw_blob, str) and raw_blob.strip():
        for part in raw_blob.split(" | "):
            cleaned = clean_description_text(part)
            if cleaned and cleaned.lower() not in seen_lower:
                seen_lower.add(cleaned.lower())
                cleaned_list.append(cleaned)

    tags = extract_consolidated_tags(cleaned_list, work_class=row.get("work_class"))
    row["cleaned_descriptions"] = cleaned_list
    row["consolidated_descriptions"] = " | ".join(cleaned_list) if cleaned_list else None
    row["consolidated_tags"] = tags
    return row
