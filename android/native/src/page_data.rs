//! Bounded, whole-body streams and a private object-store snapshot for hosted pages.
//! Snapshot names are derived from the trusted launch configuration. No guest
//! callback accepts a file name, path, origin or database name.
use flate2::{Compression, bufread::GzDecoder, write::GzEncoder};
use jsc::{Ctx, Value};
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File},
    io::{self, Read, Write},
    path::{Path, PathBuf},
};

const LIMIT: usize = 64 * 1024 * 1024;

fn bounded(reader: impl Read, limit: usize) -> io::Result<Vec<u8>> {
    let mut result = Vec::new();
    reader.take(limit as u64 + 1).read_to_end(&mut result)?;
    if result.len() > limit {
        return Err(io::Error::other("Body exceeds size limit"));
    }
    Ok(result)
}

fn gzip(input: &[u8], decompress: bool, limit: usize) -> io::Result<Vec<u8>> {
    if input.len() > limit {
        return Err(io::Error::other("Input exceeds size limit"));
    }
    if decompress {
        // Validate the trailer and reject additional members and trailing bytes.
        let mut stream = GzDecoder::new(input);
        let result = bounded(&mut stream, limit)?;
        if !stream.into_inner().is_empty() {
            return Err(io::Error::other("Trailing data"));
        }
        return Ok(result);
    }
    let mut encoder = GzEncoder::new(Vec::new(), Compression::fast());
    encoder.write_all(input)?;
    let result = encoder.finish()?;
    if result.len() > limit {
        return Err(io::Error::other("Compressed size exceeds limit"));
    }
    Ok(result)
}

fn snapshot(boot: &serde_json::Value) -> Option<PathBuf> {
    if boot["benchmark"] == true || !boot["game"]["revision"].is_object() {
        return None;
    }
    let url = boot["url"].as_str()?;
    if !url.starts_with("https://") || boot["game"]["playUrl"] != url {
        return None;
    }
    Some(
        Path::new(boot["databaseDir"].as_str()?)
            .join("page-records-v1")
            .join(format!("{:x}", Sha256::digest(url.as_bytes()))),
    )
}

fn commit(path: &Path, bytes: &[u8]) -> io::Result<()> {
    if bytes.is_empty() || bytes.len() > LIMIT {
        return Err(io::Error::other("Invalid snapshot size"));
    }
    fs::create_dir_all(path.parent().unwrap())?;
    let temporary = path.with_extension("writing");
    let mut output = File::create(&temporary)?;
    output.write_all(bytes)?;
    output.sync_all()?;
    drop(output);
    fs::rename(temporary, path)
}

pub fn install(c: Ctx, sys: Value, boot: &serde_json::Value) {
    sys.set(
        c,
        "gzip",
        c.function(|c, _, args| {
            let [src, mode] = args else {
                return Err("Expected body and mode".into());
            };
            let decompress = mode.to_num(c) == 1.0;
            let input = src.bytes(c).ok_or("Expected byte array")?;
            let result = gzip(input, decompress, LIMIT).map_err(|e| e.to_string())?;
            Ok(c.array_buffer(result))
        }),
    );
    let Some(path) = snapshot(boot) else { return };
    let source = path.clone();
    sys.set(
        c,
        "readDatabase",
        c.function(move |c, _, _| match File::open(&source) {
            Ok(file) => bounded(file, LIMIT)
                .map(|v| c.array_buffer(v))
                .map_err(|_| "Cannot read database".into()),
            Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(c.null()),
            Err(_) => Err("Cannot open database".into()),
        }),
    );
    sys.set(
        c,
        "writeDatabase",
        c.function(move |c, _, args| {
            let data = args
                .first()
                .and_then(|a| a.bytes(c))
                .ok_or("Expected snapshot")?;
            commit(&path, data).map_err(|_| "Cannot save database")?;
            Ok(c.undefined())
        }),
    );
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn gzip_is_bounded_and_validates_the_trailer() {
        let data = vec![123; 32000];
        let zipped = gzip(&data, false, 64000).unwrap();
        assert_eq!(gzip(&zipped, true, data.len()).unwrap(), data);
        assert!(gzip(&zipped, true, 1024).is_err());
        assert!(gzip(&zipped[..zipped.len() - 1], true, LIMIT).is_err());
        let mut corrupt = zipped.clone();
        corrupt[11] ^= 0x10;
        assert!(gzip(&corrupt, true, LIMIT).is_err());
        corrupt = zipped;
        corrupt.push(0);
        assert!(gzip(&corrupt, true, LIMIT).is_err());
    }

    #[test]
    fn only_verified_launch_urls_receive_a_private_snapshot() {
        let dir = std::env::temp_dir().join(format!(
            "trt-db-{}-{}",
            std::process::id(),
            getrandom::u64().unwrap()
        ));
        let mut boot = json!({"databaseDir":dir,"game":{"revision":{},"playUrl":"https://site/one"},"url":"https://site/one"});
        let path = snapshot(&boot).unwrap();
        assert_eq!(path.parent().unwrap(), dir.join("page-records-v1"));
        commit(&path, b"first").unwrap();
        assert!(commit(&path, b"").is_err());
        assert_eq!(fs::read(&path).unwrap(), b"first");
        commit(&path, b"second").unwrap();
        assert_eq!(fs::read(&path).unwrap(), b"second");
        boot["url"] = json!("https://site/two");
        assert!(snapshot(&boot).is_none());
        boot["game"]["playUrl"] = boot["url"].clone();
        assert!(!snapshot(&boot).unwrap().exists());
        boot["benchmark"] = json!(true);
        assert!(snapshot(&boot).is_none());
        fs::remove_dir_all(dir).unwrap();
    }
}
