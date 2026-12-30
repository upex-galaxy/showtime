//! Images registered for one session. The browser only ever names an opaque ID,
//! which is looked up here and never turned into a path by itself.
use serde_json::{Value as V, json};
use std::{
    fs,
    hash::{DefaultHasher, Hasher},
    path::PathBuf,
};

pub const MAX_BYTES: usize = 10 * 1024 * 1024;
const MAX_SIDE: usize = 8192;
const MAX_PIXELS: usize = 40_000_000;
const MAX_COUNT: usize = 64;
const MAX_TOTAL: usize = 200 * 1024 * 1024;

struct Asset {
    id: String,
    hash: u64,
    mime: &'static str,
    width: usize,
    height: usize,
    bytes: usize,
}

/// The type comes from the leading bytes alone. SVG can carry script and has no
/// entry here.
fn mime(data: &[u8]) -> Option<&'static str> {
    if data.starts_with(b"\x89PNG\r\n\x1a\n") {
        Some("image/png")
    } else if data.starts_with(b"\xff\xd8\xff") {
        Some("image/jpeg")
    } else if data.starts_with(b"GIF87a") || data.starts_with(b"GIF89a") {
        Some("image/gif")
    } else if data.starts_with(b"RIFF") && data.get(8..12) == Some(b"WEBP") {
        Some("image/webp")
    } else {
        None
    }
}

fn inspect(data: &[u8]) -> Result<(&'static str, usize, usize), String> {
    if data.len() > MAX_BYTES {
        return Err("image exceeds 10 MB".into());
    }
    let mime = mime(data).ok_or("only PNG, JPEG, WebP and GIF images are accepted")?;
    let size = imagesize::blob_size(data).map_err(|_| "unreadable image header")?;
    let (w, h) = (size.width, size.height);
    if w == 0 || h == 0 {
        return Err("empty image".into());
    }
    if w > MAX_SIDE || h > MAX_SIDE || w.saturating_mul(h) > MAX_PIXELS {
        return Err("image exceeds 8192 px per side or 40 megapixels".into());
    }
    Ok((mime, w, h))
}

pub struct Assets {
    dir: PathBuf,
    items: Vec<Asset>,
    total: usize,
}

impl Assets {
    pub fn new(session: &std::path::Path) -> Self {
        Self {
            dir: session.join("assets"),
            items: vec![],
            total: 0,
        }
    }
    fn describe(a: &Asset) -> V {
        json!({"asset":a.id,"mime":a.mime,"width":a.width,"height":a.height,"bytes":a.bytes})
    }
    /// Copy the bytes into the session, reusing the entry for identical content.
    pub fn add(&mut self, data: &[u8], id: String) -> Result<V, String> {
        let (mime, width, height) = inspect(data)?;
        let mut hasher = DefaultHasher::new();
        hasher.write(data);
        let hash = hasher.finish();
        if let Some(known) = self.items.iter().find(|a| {
            a.hash == hash
                && a.bytes == data.len()
                && fs::read(self.dir.join(&a.id)).is_ok_and(|old| old == data)
        }) {
            return Ok(Self::describe(known));
        }
        if self.items.len() >= MAX_COUNT || self.total + data.len() > MAX_TOTAL {
            return Err("session image limit reached (64 images, 200 MB)".into());
        }
        fs::create_dir_all(&self.dir)
            .and_then(|()| fs::write(self.dir.join(&id), data))
            .map_err(|_| "cannot store image")?;
        self.total += data.len();
        self.items.push(Asset {
            id,
            hash,
            mime,
            width,
            height,
            bytes: data.len(),
        });
        Ok(Self::describe(self.items.last().unwrap()))
    }
    pub fn open(&self, id: &str) -> Option<(fs::File, &'static str)> {
        let asset = self.items.iter().find(|a| a.id == id)?;
        Some((fs::File::open(self.dir.join(&asset.id)).ok()?, asset.mime))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn png(width: u32, height: u32) -> Vec<u8> {
        let mut data = b"\x89PNG\r\n\x1a\n\0\0\0\x0dIHDR".to_vec();
        data.extend(width.to_be_bytes());
        data.extend(height.to_be_bytes());
        data.extend([8, 6, 0, 0, 0, 0, 0, 0, 0]);
        data
    }
    #[test]
    fn type_and_dimension_limits() {
        assert_eq!(inspect(&png(640, 480)), Ok(("image/png", 640, 480)));
        assert!(inspect(&png(8192, 4000)).is_ok());
        for bad in [
            png(8193, 1),
            png(1, 8193),
            png(8000, 6000),
            png(0, 4),
            b"<svg xmlns='http://www.w3.org/2000/svg'/>".to_vec(),
            b"<?xml version='1.0'?><svg/>".to_vec(),
            b"BM\0\0\0\0".to_vec(),
            b"\x89PNG\r\n\x1a\n".to_vec(),
        ] {
            assert!(inspect(&bad).is_err());
        }
    }
    #[test]
    fn count_and_size_per_session() {
        let dir = std::env::temp_dir().join(format!("showtime-assets-{}", std::process::id()));
        let mut assets = Assets::new(&dir);
        for i in 0..MAX_COUNT {
            assets.add(&png(1 + i as u32, 1), format!("a{i}")).unwrap();
        }
        assert!(assets.add(&png(100, 1), "extra".into()).is_err());
        // Known content is still answered at the limit.
        assert_eq!(assets.add(&png(1, 1), "new".into()).unwrap()["asset"], "a0");
        assets.items.clear();
        assets.total = MAX_TOTAL;
        assert!(assets.add(&png(2, 2), "full".into()).is_err());
        fs::remove_dir_all(dir).unwrap();
    }
}
