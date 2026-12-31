use serde_json::{Value as V, json};
use std::{
    collections::{HashMap, HashSet},
    time::Instant,
};
type Result<T> = std::result::Result<T, String>;
macro_rules! check {
    ($x:expr,$e:expr) => {
        if !($x) {
            return Err($e.into());
        }
    };
}
fn id(v: &V) -> bool {
    v.as_str().is_some_and(|s| {
        s.len() <= 32
            && s.starts_with(|c: char| c.is_ascii_alphabetic())
            && s.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'_')
    })
}
// Renderers use textContent. Keep markup out of the lesson protocol as well,
// without treating every comparison or arrow as an HTML delimiter.
fn plain_text(s: &str) -> bool {
    let lower = s.to_ascii_lowercase();
    if lower.contains("://") || lower.contains("javascript:") {
        return false;
    }
    for (i, _) in lower.match_indices('<') {
        let rest = &lower[i + 1..];
        if rest.starts_with(['!', '?', '/']) {
            return false;
        }
        // A later arrow or comparison need not close a tag (a<b => b>a).
        let tag = rest.split_once('>').is_some_and(|(body, _)| {
            !body.ends_with(['=', '-']) && !body.contains(['&', '|', '<'])
        });
        if rest.starts_with(|c: char| c.is_ascii_alphabetic())
            && (tag
                || ["script", "iframe", "svg", "img", "object", "embed", "style"]
                    .iter()
                    .any(|tag| rest.starts_with(tag)))
        {
            return false;
        }
    }
    let word = |c: char| c.is_ascii_alphanumeric() || c == '_';
    !lower.match_indices("on").any(|(i, _)| {
        let after = &lower[i + 2..];
        !lower[..i].ends_with(word)
            && after.starts_with(word)
            && after.trim_start_matches(word).trim_start().starts_with('=')
    })
}
fn words(v: &V, max: usize) -> bool {
    v.as_str()
        .is_some_and(|s| !s.trim().is_empty() && s.chars().count() <= max && plain_text(s))
}
fn fields(v: &V, keys: &str) -> bool {
    v.is_object()
        && v.as_object()
            .unwrap()
            .keys()
            .all(|k| keys.split_whitespace().any(|s| s == k))
}
fn tone(v: &V) -> bool {
    matches!(v.as_str(), Some("ink" | "amber" | "blue" | "green" | "red"))
}

// Resolve copies once. The event stream contains only concrete operations.
fn copies(scene: &V, o: &V) -> Result<Vec<V>> {
    let n = o.as_array().unwrap().len();
    check!((5..=7).contains(&n) && id(&o[1]), "clone arguments");
    let group = o[2].is_array();
    let sources = o[2]
        .as_array()
        .map(Vec::as_slice)
        .unwrap_or(std::slice::from_ref(&o[2]));
    check!(!sources.is_empty() && sources.len() <= 32, "clone count");
    let mut result = Vec::new();
    for source in sources {
        let key = source.as_str().ok_or("clone source")?;
        let mut copy = scene[key].clone();
        check!(copy[0] == "put", "clone source");
        let dest = if group {
            format!("{}_{}", o[1].as_str().unwrap(), key)
        } else {
            o[1].as_str().unwrap().to_owned()
        };
        check!(
            scene[&dest].is_null() && !result.iter().any(|c: &V| c[1] == dest),
            "clone collision"
        );
        copy[1] = json!(dest);
        for k in 3..=4 {
            copy[k] = json!(copy[k].as_f64().unwrap() + o[k].as_f64().ok_or("clone offset")?);
        }
        if !o[5].is_null() {
            copy[7] = o[5].clone()
        }
        if !o[6].is_null() {
            copy[8] = o[6].clone()
        }
        result.push(copy);
    }
    Ok(result)
}
fn validate_put(o: &V, n: usize, assets: &HashSet<String>) -> Result<()> {
    let shape = o[2].as_str().ok_or("shape")?;
    check!(
        (9..=10).contains(&n)
            && tone(&o[8])
            && (o[7] == ""
                || words(
                    &o[7],
                    if matches!(shape, "code" | "terminal") {
                        600
                    } else {
                        100
                    }
                )),
        "put label/tone"
    );
    for k in 3..5 {
        let x = o[k].as_f64().ok_or("position")?;
        let w = o[k + 2].as_f64().ok_or("size")?;
        check!(x >= -512. && w > 0. && x + w <= 512., "grid");
    }
    let opt = &o[9];
    if n == 10 {
        check!(
            fields(
                opt,
                if shape == "image" {
                    "z asset fit"
                } else {
                    "z pose points copy"
                }
            ) && opt
                .get("z")
                .is_none_or(|z| z.as_u64().is_some_and(|x| x <= 255)),
            "layer"
        );
        check!(
            opt.get("pose").is_none_or(
                |p| shape == "person" && matches!(p.as_str(), Some("wave" | "stand" | "cheer"))
            ),
            "pose"
        );
        check!(opt.get("copy").is_none_or(|c| words(c, 200)), "copy");
    }
    match shape {
        "image" => {
            check!(
                opt["asset"].as_str().is_some_and(|a| assets.contains(a)),
                "unregistered asset"
            );
            check!(
                opt.get("fit")
                    .is_none_or(|f| matches!(f.as_str(), Some("contain" | "cover"))),
                "fit"
            );
        }
        "line" | "poly" | "path" | "arc" => {
            let points = opt["points"].as_array().ok_or("points")?;
            let range = match shape {
                "line" => 2..=2,
                "arc" => 3..=3,
                "poly" => 3..=64,
                _ => 2..=64,
            };
            check!(
                range.contains(&points.len())
                    && points
                        .iter()
                        .all(|p| p.as_array().is_some_and(|xy| xy.len() == 2
                            && xy
                                .iter()
                                .all(|v| v.as_f64().is_some_and(|x| (0.0..=1.0).contains(&x))))),
                "local coordinates"
            );
        }
        "box" | "ellipse" | "diamond" | "text" | "emoji" | "window" | "panel" | "card"
        | "badge" | "pill" | "code" | "terminal" | "tabs" | "database" | "stack" | "book"
        | "doc" | "person" | "circle" => check!(opt.get("points").is_none(), "unexpected points"),
        _ => return Err("shape".into()),
    }
    Ok(())
}
#[cfg(test)]
pub fn apply(scene: &mut V, ops: &V) -> Result<bool> {
    resolve(scene, ops, &mut vec![], &HashSet::new())
}
fn resolve(scene: &mut V, ops: &V, out: &mut Vec<V>, assets: &HashSet<String>) -> Result<bool> {
    let a = ops.as_array().ok_or("ops")?;
    check!((1..=32).contains(&a.len()), "ops count");
    for (i, raw) in a.iter().enumerate() {
        let batch = if raw[0] == "clone" {
            copies(scene, raw)?
        } else {
            vec![raw.clone()]
        };
        check!(out.len() + batch.len() <= 32, "expanded count");
        for op in batch {
            out.push(op);
            let o = out.last().unwrap();
            let n = o.as_array().ok_or("operation")?.len();
            let t = o[0].as_str().ok_or("type")?;
            let node = |v: &V| id(v) && scene[v.as_str().unwrap()][0] == "put";
            match t {
                "pause" | "end" => {
                    check!(
                        i + 1 == a.len()
                            && if t == "pause" {
                                n == 3 && words(&o[1], 150) && words(&o[2], 150)
                            } else {
                                n == 2
                                    && o[1].as_array().is_some_and(|x| {
                                        (2..=3).contains(&x.len())
                                            && x.iter().all(|s| words(s, 150))
                                    })
                            },
                        "ending"
                    );
                    return Ok(true);
                }
                "focus" => {
                    check!(
                        n == 3
                            && o[1]
                                .as_array()
                                .is_some_and(|x| !x.is_empty() && x.iter().all(node))
                            && o[2].as_u64().is_some_and(|m| m <= 600),
                        "focus"
                    );
                    continue;
                }
                "put" => validate_put(o, n, assets)?,
                "link" => check!(
                    n == 5
                        && node(&o[2])
                        && node(&o[3])
                        && o[2] != o[3]
                        && matches!(o[4].as_str(), Some("solid" | "dashed")),
                    "link"
                ),
                "say" => check!(
                    n == 5
                        && node(&o[2])
                        && matches!(
                            o[3].as_str(),
                            Some("above" | "below" | "left" | "right" | "inside")
                        )
                        && words(&o[4], 150),
                    "caption"
                ),
                "drop" => {
                    check!(
                        n == 2 && id(&o[1]) && !scene[o[1].as_str().unwrap()].is_null(),
                        "drop"
                    );
                    scene.as_object_mut().unwrap().retain(|_, v| {
                        v[1] != o[1]
                            && !(v[0] == "say" && v[2] == o[1]
                                || v[0] == "link" && (v[2] == o[1] || v[3] == o[1]))
                    });
                    continue;
                }
                _ => return Err("unknown op".into()),
            }
            check!(id(&o[1]), "id");
            let key = o[1].as_str().unwrap();
            check!(scene[key].is_null() || scene[key][0] == t, "type change");
            scene[key] = o.clone();
            check!(scene.as_object().unwrap().len() <= 768, "scene limit");
        }
    }
    Ok(false)
}
pub struct Lesson {
    pub events: Vec<V>,
    scenes: HashMap<usize, V>,
    receipts: HashMap<String, (V, V)>,
    parts: Vec<V>,
    pub job: V,
    pub claim: Option<Instant>,
    pub closed: bool,
    /// Image IDs registered in this session.
    pub assets: HashSet<String>,
    goal: String,
    pub epoch: usize,
    cursor: usize,
    errors: u8,
}
impl Lesson {
    pub fn new(goal: String) -> Self {
        Self {
            events: vec![],
            scenes: HashMap::from([(0, json!({}))]),
            receipts: HashMap::new(),
            parts: vec![],
            job: V::Null,
            claim: None,
            closed: false,
            assets: HashSet::new(),
            goal,
            epoch: 0,
            cursor: 0,
            errors: 0,
        }
    }
    fn event(&mut self, kind: &str, p: V) -> V {
        let e = json!({"v":1,"seq":self.events.len()+1,"rid":self.job["rid"],"epoch":self.epoch,"kind":kind,"payload":p});
        self.events.push(e.clone());
        e
    }
    pub fn action(&mut self, a: V) -> Result<V> {
        check!(
            fields(&a, "v rid base seen kind target text") && a["v"] == 1 && id(&a["rid"]),
            "action"
        );
        let rid = a["rid"].as_str().unwrap().to_owned();
        if let Some((old, r)) = self.receipts.get(&rid) {
            check!(old == &a, "rid conflict");
            return Ok(r.clone());
        }
        let seen = a["seen"].as_u64().ok_or("seen")? as usize;
        let scene = self.scenes.get(&seen).ok_or("resync")?.clone();
        let mut path = vec![];
        let mut k = seen;
        while k > 0 {
            let p = &self.events[k - 1]["payload"];
            if k == seen {
                check!(a["base"] == p["beat"], "base")
            }
            if p["done"] == true {
                let question = self.receipts[p["rid"].as_str().unwrap()].0["text"].clone();
                path.push(json!({"question":question,"ending":p["ops"].as_array().unwrap().last().unwrap()}))
            }
            k = p["parent"].as_u64().unwrap() as usize;
        }
        if seen == 0 {
            check!(a["base"] == "b0", "base")
        }
        let kind = a["kind"].as_str().ok_or("kind")?;
        check!(
            matches!(
                kind,
                "ask" | "start" | "resume" | "next" | "interrupt" | "end"
            ) && (kind != "start" || self.epoch == 0),
            "kind"
        );
        check!(
            if kind == "ask" {
                a["text"]
                    .as_str()
                    .is_some_and(|s| !s.trim().is_empty() && s.chars().count() <= 2000)
                    && (a["target"].is_null() || id(&a["target"]))
            } else {
                a.get("text").is_none() && a.get("target").is_none()
            },
            "question"
        );
        if !self.job.is_null() {
            check!(kind != "next", "busy");
            self.event("superseded", V::Null);
        }
        self.epoch += 1;
        self.cursor = seen;
        self.parts.clear();
        self.claim = None;
        self.errors = 0;
        path.reverse();
        self.job = json!({"rid":rid,"epoch":self.epoch,"beat":format!("b{}",self.epoch),"v":1,"action":a,"scene":scene,"path":path,"goal":self.goal,"lease":super::random()});
        let r = self.event("accepted", a.clone());
        self.receipts.insert(rid, (a.clone(), r.clone()));
        self.closed = kind == "end";
        if self.closed || kind == "interrupt" {
            self.job = V::Null
        }
        Ok(r)
    }
    pub fn take(&mut self) -> V {
        if self.job.is_null() || self.claim.is_some() {
            return V::Null;
        }
        self.claim = Some(Instant::now());
        self.event("claimed", V::Null);
        self.job.clone()
    }
    pub fn emit(&mut self, mut p: V) -> Result<V> {
        check!(
            fields(&p, "v rid epoch beat lease part ops")
                && p["v"] == 1
                && p["epoch"] == self.epoch,
            "stale or invalid"
        );
        let i = p["part"].as_u64().ok_or("part")? as usize;
        if i < self.parts.len() {
            check!(self.parts[i] == p, "part conflict");
            return Ok(json!({"duplicate":true}));
        }
        check!(
            self.claim.is_some_and(|t| t.elapsed().as_secs() < 90)
                && ["rid", "beat", "lease"]
                    .iter()
                    .all(|k| p[*k] == self.job[*k]),
            "lease expired or invalid"
        );
        check!(
            i == self.parts.len() && i < 64,
            format!("expected part {}", self.parts.len())
        );
        let mut scene = self.scenes[&self.cursor].clone();
        let mut resolved = vec![];
        let done = match resolve(&mut scene, &p["ops"], &mut resolved, &self.assets) {
            Ok(x) => x,
            Err(e) => {
                self.errors += 1;
                if self.errors >= 2 {
                    self.event("error", json!(e));
                    self.claim = None;
                    self.job = V::Null
                }
                return Err(e);
            }
        };
        check!(i < 63 || done, "ending required");
        self.parts.push(p.clone());
        p["ops"] = V::Array(resolved);
        p.as_object_mut().unwrap().remove("lease");
        p["parent"] = json!(self.cursor);
        p["done"] = json!(done);
        self.event("patch", p);
        self.cursor = self.events.len();
        self.scenes.insert(self.cursor, scene);
        self.claim = Some(Instant::now());
        if done {
            self.event("committed", json!(self.cursor));
            self.job = V::Null;
            self.claim = None;
        }
        Ok(json!({"seen":self.cursor,"next":i+1,"done":done}))
    }
}

#[test]
fn drawing_contract() {
    let mut s = json!({});
    apply(&mut s,&json!([["put","roof","poly",0,1,2,2,"","amber",{"points":[[0,1],[0.5,0],[1,1]],"z":2}],["put","wall","panel",0,3,2,3,"","ink"],["clone","other",["roof","wall"],4,0],["clone","extra","wall",8,0,"Home","blue"]])).unwrap();
    assert_eq!(s["other_roof"][3], 4.0);
    assert_eq!(s["extra"][7], "Home");
    apply(
        &mut s,
        &json!([[
            "put", "wide", "box", -512, -512, 1024, 1024, "World", "blue"
        ]]),
    )
    .unwrap();
    for op in [
        json!(["clone", "outside", "wide", 0, -1]),
        json!(["clone", "wall", "roof", 1, 0]),
        json!(["clone", "copy", "wall", 511, 0]),
        json!(["clone", "x", "missing", 0, 0]),
        json!(["put","x","path",1,1,1,1,"","ink",{"points":[[0,0],[1,2]]}]),
        json!(["put", "x", "emoji", 1, 1, 1, 1, "<svg>", "ink"]),
        json!(["put","x","person",1,1,1,1,"","ink",{"z":-1}]),
    ] {
        assert!(apply(&mut s, &json!([op])).is_err());
    }
}

#[test]
fn labels_and_captions_are_plain_text() {
    for (sample, valid) in [
        ("staging -> main (a > b)", true),
        ("x => x < 3", true),
        ("a<b", true),
        ("a<b => b>a", true),
        ("<script>alert(1)</script>", false),
        ("<IFRAME", false),
        ("<svg", false),
        ("<img", false),
        ("<b>bold</b>", false),
        ("onLoad = run", false),
        ("onerror=run", false),
        ("JAVASCRIPT:alert(1)", false),
    ] {
        for (label, caption) in [(sample, "Note"), ("Label", sample)] {
            let ops = json!([
                ["put", "a", "box", 0, 0, 4, 2, label, "blue"],
                ["say", "n", "a", "below", caption]
            ]);
            assert_eq!(apply(&mut json!({}), &ops).is_ok(), valid, "{sample}");
        }
    }
}

#[test]
fn copy_values_are_short_plain_text_on_drawn_shapes() {
    let assets = HashSet::from(["frame".to_owned()]);
    let accepts = |shape: &str, options: V| {
        let ops = json!([["put", "a", shape, 0, 0, 4, 2, "Run", "ink", options]]);
        resolve(&mut json!({}), &ops, &mut vec![], &assets).is_ok()
    };
    for shape in ["box", "code", "terminal", "badge", "text", "person"] {
        assert!(accepts(shape, json!({"copy": "cargo test --locked"})));
    }
    assert!(accepts(
        "line",
        json!({"points": [[0, 0], [1, 1]], "copy": "x"})
    ));
    assert!(accepts("code", json!({"copy": "é".repeat(200)})));
    for value in [
        json!(""),
        json!("   "),
        json!("é".repeat(201)),
        json!("<script>"),
        json!(7),
        V::Null,
    ] {
        assert!(!accepts("code", json!({"copy": value})), "{value}");
    }
    assert!(accepts("image", json!({"asset": "frame"})));
    assert!(!accepts("image", json!({"asset": "frame", "copy": "x"})));
}
