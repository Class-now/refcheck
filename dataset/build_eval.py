"""Build the RefCheck evaluation set (data only; prepared before the checker was written).

Classes:
  real_exact   : a real Crossref record, formatted as a citation string (some without DOI)
  real_error   : a real record with one injected error (year / author / title / DOI / venue)
  fabricated   : a chimera citation (real-looking authors + invented title + real venue +
                 fake DOI on the venue's prefix), checked against Crossref to have no match

Usage: python3 build_eval.py  (writes refs.jsonl, refs.txt, README numbers to stdout)
"""
import json, random, re, time, urllib.parse, urllib.request, difflib, sys, os, html

random.seed(20261127)
UA = "refcheck-eval-builder/0.1 (https://github.com/Class-now/refcheck)"
OUT = os.path.dirname(os.path.abspath(__file__))


def get(url, tries=4):
    for i in range(tries):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": UA})
            with urllib.request.urlopen(req, timeout=40) as r:
                return json.load(r)
        except Exception as e:  # noqa
            err = e
            time.sleep(2 + 3 * i)
    raise err


FILTERS = [
    "type:journal-article,from-pub-date:2005,has-abstract:true",
    "type:journal-article,from-pub-date:2015",
    "type:proceedings-article,from-pub-date:2012",
    "type:book-chapter,from-pub-date:2008",
    "type:journal-article,from-pub-date:1990,until-pub-date:2004",
]


def clean(s):
    s = html.unescape(re.sub(r"<[^>]+>", "", s or ""))
    return re.sub(r"\s+", " ", s).strip()


def usable(w):
    t = clean((w.get("title") or [""])[0])
    au = [a for a in w.get("author", []) if a.get("family")]
    yr = (w.get("issued", {}).get("date-parts") or [[None]])[0][0]
    venue = clean((w.get("container-title") or [""])[0])
    if not (t and au and yr and venue and w.get("DOI")):
        return None
    if len(t) < 20 or len(t) > 220 or not re.search(r"[A-Za-z]", t):
        return None
    return {
        "title": t,
        "authors": [{"family": a["family"], "given": a.get("given", "")} for a in au[:8]],
        "n_authors": len(au),
        "year": int(yr),
        "venue": venue,
        "volume": w.get("volume", ""),
        "issue": w.get("issue", ""),
        "pages": w.get("page", ""),
        "doi": w["DOI"].lower(),
        "type": w.get("type"),
        "publisher": w.get("publisher", ""),
        "prefix": w.get("prefix") or w["DOI"].split("/")[0],
    }


def sample_real(n):
    recs, seen = [], set()
    while len(recs) < n:
        f = random.choice(FILTERS)
        url = "https://api.crossref.org/works?" + urllib.parse.urlencode({"sample": 100, "filter": f})
        for w in get(url)["message"]["items"]:
            r = usable(w)
            if r and r["doi"] not in seen and r["title"].lower() not in seen:
                seen.add(r["doi"]); seen.add(r["title"].lower())
                recs.append(r)
        print("real pool", len(recs), file=sys.stderr)
        time.sleep(1)
    random.shuffle(recs)
    return recs[:n]


# ---------- formatting ----------
def initials(g):
    return " ".join(p[0] + "." for p in re.split(r"[\s\-]+", g) if p)


def fmt_authors_apa(au, n):
    names = [f"{a['family']}, {initials(a['given'])}".strip().rstrip(",") for a in au]
    if n > 7:
        return ", ".join(names[:6]) + ", ... " + names[-1]
    if len(names) == 1:
        return names[0]
    return ", ".join(names[:-1]) + ", & " + names[-1]


def fmt_authors_mla(au, n):
    a0 = au[0]
    first = f"{a0['family']}, {a0['given']}".strip().rstrip(",")
    if n == 1:
        return first
    if n == 2:
        a1 = au[1]
        return f"{first}, and {a1['given']} {a1['family']}".strip()
    return first + ", et al"


def fmt(r, style, with_doi):
    vol = r["volume"]; iss = r["issue"]; pg = r["pages"]
    if style == "apa":
        s = f"{fmt_authors_apa(r['authors'], r['n_authors'])} ({r['year']}). {r['title']}. {r['venue']}"
        if vol:
            s += f", {vol}"
            if iss:
                s += f"({iss})"
        if pg:
            s += f", {pg}"
        s += "."
        if with_doi:
            s += f" https://doi.org/{r['doi']}"
    elif style == "mla":
        s = f"{fmt_authors_mla(r['authors'], r['n_authors'])}. \"{r['title']}.\" {r['venue']}"
        if vol:
            s += f", vol. {vol}"
        if iss:
            s += f", no. {iss}"
        s += f", {r['year']}"
        if pg:
            s += f", pp. {pg}"
        s += "."
        if with_doi:
            s += f" doi:{r['doi']}."
    else:  # numeric / IEEE-ish
        names = [f"{initials(a['given'])} {a['family']}".strip() for a in r["authors"][:3]]
        au = ", ".join(names) + (" et al." if r["n_authors"] > 3 else "")
        s = f"{au}, \"{r['title']},\" {r['venue']}"
        if vol:
            s += f", vol. {vol}"
        if iss:
            s += f", no. {iss}"
        if pg:
            s += f", pp. {pg}"
        s += f", {r['year']}."
        if with_doi:
            s += f" DOI: {r['doi']}."
    return s


# ---------- errors ----------
def misspell(name):
    if len(name) < 4:
        return name + "e"
    i = random.randrange(1, len(name) - 1)
    op = random.choice(["swap", "drop", "dup"])
    if op == "swap":
        return name[:i] + name[i + 1] + name[i] + name[i + 2:]
    if op == "drop":
        return name[:i] + name[i + 1:]
    return name[:i] + name[i] + name[i:]


SYN = {"analysis": "assessment", "effect": "impact", "effects": "impacts", "study": "investigation",
       "model": "framework", "using": "with", "based": "driven", "method": "approach",
       "evaluation": "assessment", "role": "function", "new": "novel", "development": "design"}


def mutate_title(t):
    words = t.split()
    for i, w in enumerate(words):
        lw = w.lower().strip(",:;")
        if lw in SYN:
            words[i] = SYN[lw]
            return " ".join(words), f"word '{w}'→'{SYN[lw]}'"
    j = random.randrange(len(words))
    dropped = words.pop(j)
    return " ".join(words), f"dropped word '{dropped}'"


def inject_error(r, venues):
    r = json.loads(json.dumps(r))
    kind = random.choice(["year", "author", "title", "doi", "venue"])
    if kind == "year":
        d = random.choice([-2, -1, 1, 2]); r["year"] += d; note = f"year {r['year']-d}→{r['year']}"
    elif kind == "author":
        old = r["authors"][0]["family"]; r["authors"][0]["family"] = misspell(old); note = f"first author '{old}'→'{r['authors'][0]['family']}'"
    elif kind == "title":
        r["title"], note = mutate_title(r["title"])
    elif kind == "doi":
        old = r["doi"]; digits = [i for i, c in enumerate(old) if c.isdigit() and i > len(r["prefix"])]
        if not digits:
            kind = "year"; r["year"] += 1; note = "year +1"
        else:
            i = random.choice(digits); r["doi"] = old[:i] + str((int(old[i]) + random.randint(1, 8)) % 10) + old[i + 1:]; note = f"doi {old}→{r['doi']}"
    else:
        old = r["venue"]; r["venue"] = random.choice([v for v in venues if v != old]); note = f"venue '{old}'→'{r['venue']}'"
    return r, kind, note


# ---------- fabricated ----------
TOPICS = [
    ("large language models", "citation accuracy"), ("microplastics", "freshwater invertebrates"),
    ("remote work", "employee well-being"), ("graph neural networks", "traffic forecasting"),
    ("gut microbiota", "sleep quality"), ("second language acquisition", "pronunciation feedback"),
    ("urban heat islands", "green roofs"), ("blockchain", "supply chain transparency"),
    ("CRISPR screening", "drug resistance"), ("social media use", "adolescent self-esteem"),
    ("federated learning", "medical imaging"), ("carbon pricing", "industrial emissions"),
    ("perovskite solar cells", "thermal stability"), ("mindfulness training", "test anxiety"),
    ("autonomous vehicles", "pedestrian trust"), ("coral bleaching", "heat stress"),
    ("machine translation", "low-resource languages"), ("antibiotic stewardship", "primary care"),
    ("explainable AI", "credit scoring"), ("aging populations", "rural healthcare access"),
    ("lithium-ion batteries", "fast charging degradation"), ("misinformation", "fact-checking labels"),
    ("Japanese loanwords", "semantic change"), ("wastewater surveillance", "viral outbreaks"),
    ("reinforcement learning", "robotic grasping"), ("minimum wage", "small business employment"),
    ("music therapy", "dementia agitation"), ("soil carbon", "no-till farming"),
    ("vision transformers", "satellite imagery"), ("telemedicine", "diabetes management"),
]
TEMPLATES = [
    "The impact of {a} on {b}: A systematic review and meta-analysis",
    "Revisiting {a} and {b}: Evidence from a longitudinal cohort",
    "{A} as a predictor of {b}: A multi-site study",
    "Towards robust {a} for {b}",
    "Understanding the relationship between {a} and {b}: A mixed-methods approach",
    "A comparative analysis of {a} interventions for {b}",
    "{A} and {b}: New evidence from a randomized controlled trial",
    "Rethinking {b} in the age of {a}",
]


def fake_title(a, b):
    t = random.choice(TEMPLATES)
    return t.format(a=a, b=b, A=a[0].upper() + a[1:])


BROAD = [  # (venue, doi pattern) — real journals and their real DOI shapes
    ("PLOS ONE", lambda y: f"10.1371/journal.pone.{random.randint(200000, 330000):07d}"),
    ("Scientific Reports", lambda y: f"10.1038/s41598-0{y % 100:02d}-{random.randint(10000, 99999)}-{random.randint(0, 9)}"),
    ("IEEE Access", lambda y: f"10.1109/ACCESS.{y}.{random.randint(3000000, 3500000)}"),
    ("Sustainability", lambda y: f"10.3390/su{y % 100:02d}{random.randint(10000, 24999)}"),
    ("Frontiers in Psychology", lambda y: f"10.3389/fpsyg.{y}.{random.randint(1000000, 1599999)}"),
    ("BMJ Open", lambda y: f"10.1136/bmjopen-{y}-{random.randint(40000, 99999):06d}"),
    ("Nature Communications", lambda y: f"10.1038/s41467-0{y % 100:02d}-{random.randint(10000, 49999)}-{random.randint(0, 9)}"),
    ("Journal of Cleaner Production", lambda y: f"10.1016/j.jclepro.{y}.{random.randint(100000, 149999)}"),
    ("Computers in Human Behavior", lambda y: f"10.1016/j.chb.{y}.{random.randint(100000, 109999)}"),
    ("Environmental Science & Technology", lambda y: f"10.1021/acs.est.{y % 100}c{random.randint(1000, 9999):05d}"),
    ("Applied Sciences", lambda y: f"10.3390/app{y % 100:02d}{random.randint(10000, 24999)}"),
    ("Heliyon", lambda y: f"10.1016/j.heliyon.{y}.e{random.randint(10000, 39999):05d}"),
]


def crossref_best(title, author=None):
    q = {"query.bibliographic": title, "rows": 3}
    if author:
        q["query.author"] = author
    items = get("https://api.crossref.org/works?" + urllib.parse.urlencode(q))["message"]["items"]
    best = 0.0
    for w in items:
        t = clean((w.get("title") or [""])[0]).lower()
        best = max(best, difflib.SequenceMatcher(None, t, title.lower()).ratio())
    return best


def doi_exists(doi):
    try:
        get("https://api.crossref.org/works/" + urllib.parse.quote(doi), tries=1)
        return True
    except Exception:
        return False


def main():
    N_EXACT, N_ERR, N_FAKE = 100, 40, 60
    pool = sample_real(N_EXACT + N_ERR + 60)
    exact, err, donors = pool[:N_EXACT], pool[N_EXACT:N_EXACT + N_ERR], pool[N_EXACT + N_ERR:]
    venues = sorted({r["venue"] for r in pool})
    rows = []
    for r in exact:
        style = random.choice(["apa", "apa", "mla", "ieee"]); with_doi = random.random() < 0.6
        rows.append({"label": "real_exact", "citation": fmt(r, style, with_doi), "style": style,
                     "has_doi": with_doi, "truth": r})
    for r in err:
        bad, kind, note = inject_error(r, venues)
        style = random.choice(["apa", "apa", "mla", "ieee"])
        with_doi = True if kind == "doi" else random.random() < 0.5
        rows.append({"label": "real_error", "error_kind": kind, "error_note": note,
                     "citation": fmt(bad, style, with_doi), "style": style, "has_doi": with_doi, "truth": r})
    made = 0; topics = TOPICS[:]
    random.shuffle(topics)
    ti = 0
    while made < N_FAKE:
        a, b = topics[ti % len(topics)]; ti += 1
        d1, d2 = random.sample(donors + exact, 2)
        title = fake_title(a, b)
        n_au = random.choice([1, 2, 3, 3, 4, 5])
        authors = (d1["authors"][:2] + d2["authors"])[:n_au]
        yr = random.randint(2014, 2025)
        tier = "hard" if made % 2 == 0 else "chimera"
        if tier == "hard":
            venue, pat = random.choice(BROAD); doi = pat(yr)
        else:
            jd = [d for d in donors + exact if d["type"] == "journal-article" and not re.search(r"(19|20)\d\d", d["venue"])]
            d2 = random.choice(jd); venue = d2["venue"]
            doi = f"{d2['prefix']}/{''.join(random.choice('abcdefghjkmnpqrstuvwxyz0123456789') for _ in range(4))}.{yr}.{random.randint(10000, 99999)}"
        fake = {"title": title, "authors": authors, "n_authors": n_au, "year": yr, "venue": venue,
                "volume": str(random.randint(3, 60)), "issue": str(random.randint(1, 12)),
                "pages": f"{(p:=random.randint(10, 900))}-{p + random.randint(8, 25)}",
                "doi": doi, "type": "journal-article", "prefix": doi.split("/")[0], "tier": tier}
        sim = crossref_best(title, authors[0]["family"])
        if sim >= 0.8 or doi_exists(fake["doi"]):
            print("skip (too close to a real record)", sim, title, file=sys.stderr)
            continue
        style = random.choice(["apa", "apa", "mla", "ieee"]); with_doi = random.random() < 0.6
        rows.append({"label": "fabricated", "citation": fmt(fake, style, with_doi), "style": style,
                     "has_doi": with_doi, "truth": fake, "max_crossref_title_similarity": round(sim, 3)})
        made += 1
        time.sleep(0.5)
    random.shuffle(rows)
    for i, r in enumerate(rows, 1):
        r["id"] = f"R{i:03d}"
    with open(os.path.join(OUT, "refs.jsonl"), "w") as f:
        for r in rows:
            f.write(json.dumps({"id": r.pop("id"), **r}, ensure_ascii=False) + "\n")
    with open(os.path.join(OUT, "refs.txt"), "w") as f:
        for line in open(os.path.join(OUT, "refs.jsonl")):
            f.write(json.loads(line)["citation"] + "\n")
    from collections import Counter
    c = Counter(json.loads(l)["label"] for l in open(os.path.join(OUT, "refs.jsonl")))
    print(json.dumps(c), len(venues))


if __name__ == "__main__":
    main()
