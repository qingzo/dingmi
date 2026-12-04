//! 2FA（需求-1.x 第 46 节）：算验证码（TOTP，RFC 6238），认 otpauth:// 链接、Google 验证器「转移账号」的二维码、
//! 粘进来的二维码截图；账号存在数据库的 otps 表里，跟着同步（sync/records.rs 的 SOtp），删掉的进回收站。
//! 密钥只在这里用：给页面的列表（OtpView）只带算好的验证码，不带密钥。

use crate::{clock, db};
use base64::Engine;
use hmac::{Hmac, Mac};
use rusqlite::{params, Connection, OptionalExtension, Row};
use serde::{Deserialize, Serialize};

/// 一个 2FA 账号的设置（从链接、二维码、手填来的，也是备份文件里的一项）
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
pub struct NewOtp {
    pub name: String,
    #[serde(default)]
    pub acct: String,
    /// Base32 密钥：存的是大写、去掉空格和 = 的
    pub secret: String,
    #[serde(default = "six")]
    pub digits: u32,
    #[serde(default = "thirty")]
    pub period: u32,
    /// SHA1 / SHA256 / SHA512
    #[serde(default = "sha1")]
    pub algo: String,
}

fn six() -> u32 {
    6
}
fn thirty() -> u32 {
    30
}
fn sha1() -> String {
    "SHA1".into()
}

/// 数据库里的一条（带密钥，只在 Rust 这边用）
#[derive(Debug, Clone, PartialEq)]
pub struct Otp {
    pub id: i64,
    pub uid: String,
    pub o: NewOtp,
    pub pinned: bool,
    pub pos: i64,
    pub used_at: Option<String>,
    pub deleted_at: Option<String>,
}

/// 给页面看的一条：算好的验证码，不带密钥
#[derive(Serialize, Debug, Clone, PartialEq)]
pub struct OtpView {
    pub id: i64,
    pub name: String,
    pub acct: String,
    pub digits: u32,
    pub period: u32,
    pub pinned: bool,
    pub pos: i64,
    /// 这台电脑上最近一次复制的时间（只属于这台电脑，快捷框里最近用过的排前面）
    pub used_at: Option<String>,
    pub code: String,
    /// 下一个验证码（快要换时显示）
    pub next: String,
    /// 这个验证码还能用几毫秒
    pub left_ms: u64,
}

/// 回收站里的一条
#[derive(Serialize, Debug, Clone, PartialEq)]
pub struct OtpTrash {
    pub id: i64,
    pub name: String,
    pub acct: String,
    pub deleted_at: String,
}

/// 认出来的东西：要加的几个，认不了的（按次数的、Steam 这类）写名字
#[derive(Serialize, Debug, Clone, PartialEq, Default)]
pub struct Found {
    pub items: Vec<Preview>,
    pub skipped: Vec<String>,
    /// 只有一串密钥、没有名字：要先写个名字
    pub bare: bool,
}

/// 认出来、还没加的一个。密钥是粘进来的人自己的，原样带回给页面，加的时候再交回来
#[derive(Serialize, Debug, Clone, PartialEq)]
pub struct Preview {
    #[serde(flatten)]
    pub o: NewOtp,
    /// 现在的验证码（网站要「输入验证码确认」时用）
    pub code: String,
    /// 已经有了（密钥一样），不会重复加
    pub exists: bool,
}

// ---------- 算验证码 ----------

const B32: &[u8; 32] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

/// 密钥统一成大写、去掉空格 - =；不是 Base32 的回 None
pub fn clean_secret(s: &str) -> Option<String> {
    let t: String = s.chars().filter(|c| !matches!(c, ' ' | '-' | '=' | '\t')).collect::<String>().to_ascii_uppercase();
    (!t.is_empty() && t.bytes().all(|b| B32.contains(&b))).then_some(t)
}

pub fn base32_decode(s: &str) -> Option<Vec<u8>> {
    let t = clean_secret(s)?;
    let mut out = Vec::with_capacity(t.len() * 5 / 8);
    let (mut buf, mut bits) = (0u64, 0u32);
    for b in t.bytes() {
        buf = (buf << 5) | B32.iter().position(|&x| x == b)? as u64;
        bits += 5;
        if bits >= 8 {
            bits -= 8;
            out.push((buf >> bits) as u8);
            buf &= (1 << bits) - 1;
        }
    }
    Some(out)
}

pub fn base32_encode(bytes: &[u8]) -> String {
    let mut out = String::new();
    let (mut buf, mut bits) = (0u64, 0u32);
    for &b in bytes {
        buf = (buf << 8) | b as u64;
        bits += 8;
        while bits >= 5 {
            bits -= 5;
            out.push(B32[((buf >> bits) & 31) as usize] as char);
        }
        buf &= (1 << bits) - 1;
    }
    if bits > 0 {
        out.push(B32[((buf << (5 - bits)) & 31) as usize] as char);
    }
    out
}

fn mac<M: Mac + hmac::digest::KeyInit>(key: &[u8], msg: &[u8]) -> Vec<u8> {
    let mut m = <M as hmac::digest::KeyInit>::new_from_slice(key).expect("HMAC 什么长度的钥匙都收");
    m.update(msg);
    m.finalize().into_bytes().to_vec()
}

/// HOTP（RFC 4226）：第 counter 个验证码
fn hotp(key: &[u8], counter: u64, digits: u32, algo: &str) -> String {
    let msg = counter.to_be_bytes();
    let h = match algo {
        "SHA256" => mac::<Hmac<sha2::Sha256>>(key, &msg),
        "SHA512" => mac::<Hmac<sha2::Sha512>>(key, &msg),
        _ => mac::<Hmac<sha1::Sha1>>(key, &msg),
    };
    let off = (h[h.len() - 1] & 0x0f) as usize;
    let n = u32::from_be_bytes([h[off] & 0x7f, h[off + 1], h[off + 2], h[off + 3]]);
    let d = digits.clamp(6, 8);
    format!("{:0width$}", n % 10u32.pow(d), width = d as usize)
}

/// unix 秒那一刻的验证码。密钥坏了回 None
pub fn code_at(o: &NewOtp, unix: i64) -> Option<String> {
    let key = base32_decode(&o.secret)?;
    Some(hotp(&key, unix.max(0) as u64 / o.period.max(1) as u64, o.digits, &o.algo))
}

fn now_ms() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

/// 现在的、下一个验证码和这个还能用多久
fn codes(o: &NewOtp, ms: u64) -> (String, String, u64) {
    let p = o.period.max(1) as u64 * 1000;
    let t = (ms / 1000) as i64;
    let cur = code_at(o, t).unwrap_or_default();
    let next = code_at(o, t + o.period.max(1) as i64).unwrap_or_default();
    (cur, next, p - ms % p)
}

// ---------- 电脑时间准不准 ----------

/// 服务器时间减电脑时间（秒）；还没对过是 i64::MIN
static SKEW: std::sync::atomic::AtomicI64 = std::sync::atomic::AtomicI64::new(i64::MIN);

/// 检查更新时顺便记下服务器回的时间（HTTP 的 Date，update.rs）
pub fn note_server_time(http_date: &str) {
    if let Ok(t) = chrono::DateTime::parse_from_rfc2822(http_date.trim()) {
        SKEW.store(t.timestamp() - (now_ms() / 1000) as i64, std::sync::atomic::Ordering::Relaxed);
    }
}

/// 电脑时间比服务器快几秒（慢是负的）；没对过（没开自动检查更新、没联网）是 None
pub fn clock_off() -> Option<i64> {
    let v = SKEW.load(std::sync::atomic::Ordering::Relaxed);
    (v != i64::MIN).then(|| -v)
}

// ---------- 认链接、密钥、二维码 ----------

/// %XX 换回原来的字；query 里的 + 是空格
fn unescape(s: &str, plus: bool) -> String {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        match b[i] {
            b'%' if i + 2 < b.len() => {
                match u8::from_str_radix(std::str::from_utf8(&b[i + 1..i + 3]).unwrap_or("zz"), 16) {
                    Ok(v) => {
                        out.push(v);
                        i += 3;
                        continue;
                    }
                    Err(_) => out.push(b'%'),
                }
            }
            b'+' if plus => out.push(b' '),
            c => out.push(c),
        }
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn query(q: &str) -> Vec<(String, String)> {
    q.split('&')
        .filter(|kv| !kv.is_empty())
        .map(|kv| {
            let (k, v) = kv.split_once('=').unwrap_or((kv, ""));
            (k.to_ascii_lowercase(), unescape(v, true))
        })
        .collect()
}

fn algo_name(s: &str) -> Option<String> {
    match s.to_ascii_uppercase().replace('-', "").as_str() {
        "" | "SHA1" => Some("SHA1".into()),
        "SHA256" => Some("SHA256".into()),
        "SHA512" => Some("SHA512".into()),
        _ => None,
    }
}

/// 检查好一个要加的：名字、密钥、位数、间隔
pub fn check(o: &NewOtp) -> Result<NewOtp, String> {
    let secret = clean_secret(&o.secret).ok_or("密钥只能是字母 A–Z 和数字 2–7")?;
    if base32_decode(&secret).is_none_or(|k| k.len() < 8) {
        return Err("密钥太短了，看看是不是没复制全".into());
    }
    let name: String = o.name.trim().chars().take(40).collect();
    let acct: String = o.acct.trim().chars().take(80).collect();
    Ok(NewOtp {
        name: if name.is_empty() { if acct.is_empty() { "未命名".into() } else { acct.clone() } } else { name },
        acct,
        secret,
        digits: if o.digits == 8 { 8 } else { 6 },
        period: if o.period == 60 { 60 } else { 30 },
        algo: algo_name(&o.algo).ok_or("算法只认 SHA1、SHA256、SHA512")?,
    })
}

/// otpauth://totp/发行方:账号?secret=…&issuer=…&digits=6&period=30&algorithm=SHA1
pub fn parse_uri(s: &str) -> Result<NewOtp, String> {
    let s = s.trim();
    let rest = s.get(..10).filter(|p| p.eq_ignore_ascii_case("otpauth://")).map(|_| &s[10..]).ok_or("不是 otpauth:// 链接")?;
    let (kind, rest) = rest.split_once('/').ok_or("链接不完整")?;
    if kind.eq_ignore_ascii_case("hotp") {
        return Err("这是按次数的验证码（HOTP），叮咪只支持按时间的".into());
    }
    if !kind.eq_ignore_ascii_case("totp") {
        return Err("认不出这种验证码".into());
    }
    let (label, q) = rest.split_once('?').unwrap_or((rest, ""));
    let label = unescape(label, false);
    let q = query(q);
    let get = |k: &str| q.iter().find(|(x, _)| x == k).map(|(_, v)| v.trim().to_string());
    let (by_label, acct) = match label.split_once(':') {
        Some((i, a)) => (i.trim().to_string(), a.trim().to_string()),
        None => (String::new(), label.trim().to_string()),
    };
    let issuer = get("issuer").filter(|i| !i.is_empty()).unwrap_or(by_label);
    check(&NewOtp {
        name: issuer,
        acct,
        secret: get("secret").ok_or("链接里没有密钥")?,
        digits: get("digits").and_then(|d| d.parse().ok()).unwrap_or(6),
        period: get("period").and_then(|d| d.parse().ok()).unwrap_or(30),
        algo: get("algorithm").unwrap_or_default(),
    })
}

/// 读一个 protobuf 变长整数
fn varint(b: &[u8], i: &mut usize) -> Option<u64> {
    let mut v = 0u64;
    for shift in (0..64).step_by(7) {
        let x = *b.get(*i)?;
        *i += 1;
        v |= ((x & 0x7f) as u64) << shift;
        if x < 0x80 {
            return Some(v);
        }
    }
    None
}

/// 一段 protobuf 消息里的字段：(编号, 整数值, 字节)
fn fields(b: &[u8]) -> Option<Vec<(u64, u64, &[u8])>> {
    let mut out = Vec::new();
    let mut i = 0;
    while i < b.len() {
        let tag = varint(b, &mut i)?;
        match tag & 7 {
            0 => out.push((tag >> 3, varint(b, &mut i)?, &b[0..0])),
            2 => {
                let n = varint(b, &mut i)? as usize;
                let s = b.get(i..i.checked_add(n)?)?;
                i += n;
                out.push((tag >> 3, 0, s));
            }
            1 => i += 8,
            5 => i += 4,
            _ => return None,
        }
    }
    (i == b.len()).then_some(out)
}

/// Google 验证器「转移账号」的二维码：otpauth-migration://offline?data=…（protobuf，base64）。
/// 回认出来的和认不了的（按次数的、MD5 的）名字
pub fn parse_migration(s: &str) -> Result<(Vec<NewOtp>, Vec<String>), String> {
    let s = s.trim();
    let rest = s.get(..20).filter(|p| p.eq_ignore_ascii_case("otpauth-migration://")).map(|_| &s[20..]).ok_or("不是转移账号的链接")?;
    let q = query(rest.split_once('?').map(|x| x.1).unwrap_or(""));
    let data = q.iter().find(|(k, _)| k == "data").map(|(_, v)| v.clone()).ok_or("链接里没有内容")?;
    let data: String = data.chars().filter(|c| !c.is_whitespace() && *c != '=').map(|c| match c { '-' => '+', '_' => '/', c => c }).collect();
    let bytes = base64::engine::general_purpose::STANDARD_NO_PAD.decode(data).map_err(|_| "二维码里的内容坏了")?;
    let bad = || "二维码里的内容坏了".to_string();
    let mut items = Vec::new();
    let mut skipped = Vec::new();
    for (no, _, sub) in fields(&bytes).ok_or_else(bad)? {
        if no != 1 {
            continue;
        }
        let f = fields(sub).ok_or_else(bad)?;
        let bytes_of = |n: u64| f.iter().find(|x| x.0 == n).map(|x| x.2).unwrap_or(&[]);
        let int_of = |n: u64| f.iter().find(|x| x.0 == n).map(|x| x.1).unwrap_or(0);
        let label = String::from_utf8_lossy(bytes_of(2)).into_owned();
        let issuer = String::from_utf8_lossy(bytes_of(3)).into_owned();
        let acct = match label.split_once(':') {
            Some((_, a)) => a.trim().to_string(),
            None => label.trim().to_string(),
        };
        let shown = if issuer.is_empty() { label.clone() } else { issuer.clone() };
        let algo = match int_of(4) {
            0 | 1 => "SHA1",
            2 => "SHA256",
            3 => "SHA512",
            _ => {
                skipped.push(shown);
                continue;
            }
        };
        if int_of(6) == 1 {
            skipped.push(shown);
            continue;
        }
        let digits = if int_of(5) == 2 { 8 } else { 6 };
        let issuer = if issuer.is_empty() { label.split_once(':').map(|x| x.0.trim().to_string()).unwrap_or_default() } else { issuer };
        match check(&NewOtp { name: issuer, acct, secret: base32_encode(bytes_of(1)), digits, period: 30, algo: algo.into() }) {
            Ok(o) => items.push(o),
            Err(_) => skipped.push(shown),
        }
    }
    if items.is_empty() && skipped.is_empty() {
        return Err("二维码里没有账号".into());
    }
    Ok((items, skipped))
}

/// 一段文字是不是 2FA：otpauth:// 链接、转移账号的链接、或者一串像密钥的字母数字（至少 16 位，要写名字）
pub fn recognize(text: &str) -> Option<(Vec<NewOtp>, Vec<String>, bool)> {
    let t = text.trim();
    let lower = t.to_ascii_lowercase();
    if lower.starts_with("otpauth-migration://") {
        return parse_migration(t).ok().map(|(i, s)| (i, s, false));
    }
    if lower.starts_with("otpauth://") {
        return match parse_uri(t) {
            Ok(o) => Some((vec![o], vec![], false)),
            Err(_) => None,
        };
    }
    let compact: String = t.chars().filter(|c| !c.is_whitespace()).collect();
    // 一串密钥：16 位以上、只有 A–Z 2–7，至少两个数字；写法要像网站给的：连着写的全是大写或全是小写，
    // 或者四个一组用空格隔开（免得把英文句子、长单词当成密钥）
    let groups: Vec<&str> = t.split_whitespace().collect();
    let looks = if groups.len() == 1 {
        compact == compact.to_ascii_uppercase() || compact == compact.to_ascii_lowercase()
    } else {
        groups[..groups.len() - 1].iter().all(|g| g.len() == 4) && groups.last().is_some_and(|g| (1..=4).contains(&g.len()))
    };
    let digits = compact.bytes().filter(|b| b.is_ascii_digit()).count();
    if looks && digits >= 2 && compact.len() >= 16 && compact.len() <= 128 {
        let o = check(&NewOtp { name: String::new(), acct: String::new(), secret: compact, digits: 6, period: 30, algo: "SHA1".into() }).ok()?;
        return Some((vec![NewOtp { name: String::new(), ..o }], vec![], true));
    }
    None
}

/// 从截图里认二维码：回每个二维码里的文字。太大的图先缩小（认得慢）
pub fn scan(bytes: &[u8]) -> Vec<String> {
    let Ok(img) = image::load_from_memory(bytes) else { return vec![] };
    let img = if img.width().max(img.height()) > 2400 { img.thumbnail(2400, 2400) } else { img };
    let g = img.to_luma8();
    let mut p = rqrr::PreparedImage::prepare_from_greyscale(g.width() as usize, g.height() as usize, |x, y| g.get_pixel(x as u32, y as u32).0[0]);
    p.detect_grids().into_iter().filter_map(|grid| grid.decode().ok().map(|(_, s)| s)).collect()
}

/// 备份、导出用的链接（别的验证器也认）
pub fn uri_of(o: &NewOtp) -> String {
    let enc = |s: &str| -> String {
        s.bytes()
            .map(|b| if b.is_ascii_alphanumeric() || b"-._~".contains(&b) { (b as char).to_string() } else { format!("%{b:02X}") })
            .collect()
    };
    let label = if o.acct.is_empty() { enc(&o.name) } else { format!("{}:{}", enc(&o.name), enc(&o.acct)) };
    format!("otpauth://totp/{label}?secret={}&issuer={}&algorithm={}&digits={}&period={}", o.secret, enc(&o.name), o.algo, o.digits, o.period)
}

// ---------- 数据库 ----------

pub fn create_table(c: &Connection) -> rusqlite::Result<()> {
    c.execute_batch(
        "CREATE TABLE IF NOT EXISTS otps(
            id INTEGER PRIMARY KEY,
            uid TEXT NOT NULL UNIQUE,
            name TEXT NOT NULL,
            acct TEXT NOT NULL DEFAULT '',
            secret TEXT NOT NULL,
            digits INTEGER NOT NULL DEFAULT 6,
            period INTEGER NOT NULL DEFAULT 30,
            algo TEXT NOT NULL DEFAULT 'SHA1',
            pinned INTEGER NOT NULL DEFAULT 0,
            pos INTEGER NOT NULL DEFAULT 0,
            used_at TEXT,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            deleted_at TEXT,
            purged INTEGER NOT NULL DEFAULT 0,
            ver TEXT NOT NULL,
            dirty INTEGER NOT NULL DEFAULT 1
         );",
    )
}

const COLS: &str = "id,uid,name,acct,secret,digits,period,algo,pinned,pos,used_at,deleted_at";

fn row(r: &Row) -> rusqlite::Result<Otp> {
    Ok(Otp {
        id: r.get(0)?,
        uid: r.get(1)?,
        o: NewOtp { name: r.get(2)?, acct: r.get(3)?, secret: r.get(4)?, digits: r.get(5)?, period: r.get(6)?, algo: r.get(7)? },
        pinned: r.get::<_, i64>(8)? != 0,
        pos: r.get(9)?,
        used_at: r.get(10)?,
        deleted_at: r.get(11)?,
    })
}

/// 没删的，置顶的在前，再按手排的顺序
pub fn list(c: &Connection) -> rusqlite::Result<Vec<Otp>> {
    let mut st = c.prepare(&format!("SELECT {COLS} FROM otps WHERE deleted_at IS NULL AND purged=0 ORDER BY pinned DESC, pos, id"))?;
    let out = st.query_map([], row)?.collect();
    out
}

pub fn get(c: &Connection, id: i64) -> rusqlite::Result<Option<Otp>> {
    c.query_row(&format!("SELECT {COLS} FROM otps WHERE id=?1 AND purged=0"), [id], row).optional()
}

pub fn views(c: &Connection) -> rusqlite::Result<Vec<OtpView>> {
    let ms = now_ms();
    Ok(list(c)?.into_iter().map(|x| view(&x, ms)).collect())
}

fn view(x: &Otp, ms: u64) -> OtpView {
    let (code, next, left_ms) = codes(&x.o, ms);
    OtpView {
        id: x.id,
        name: x.o.name.clone(),
        acct: x.o.acct.clone(),
        digits: x.o.digits,
        period: x.o.period,
        pinned: x.pinned,
        pos: x.pos,
        used_at: x.used_at.clone(),
        code,
        next,
        left_ms,
    }
}

/// 这个密钥已经有了（没删的）
fn has_secret(c: &Connection, secret: &str) -> rusqlite::Result<bool> {
    let n: i64 = c.query_row("SELECT COUNT(*) FROM otps WHERE secret=?1 AND deleted_at IS NULL AND purged=0", [secret], |r| r.get(0))?;
    Ok(n > 0)
}

/// 认出来的东西给页面看：带上现在的验证码、有没有重复
pub fn preview(c: &Connection, items: Vec<NewOtp>, skipped: Vec<String>, bare: bool) -> rusqlite::Result<Found> {
    let ms = now_ms();
    let mut out = Vec::new();
    for o in items {
        let exists = has_secret(c, &o.secret)?;
        out.push(Preview { code: codes(&o, ms).0, o, exists });
    }
    Ok(Found { items: out, skipped, bare })
}

/// 加一个；密钥一样的已经有了就不加，回 None
pub fn add(c: &Connection, o: &NewOtp) -> Result<Option<i64>, String> {
    let o = check(o)?;
    let err = |e: rusqlite::Error| e.to_string();
    if has_secret(c, &o.secret).map_err(err)? {
        return Ok(None);
    }
    let pos: i64 = c.query_row("SELECT COALESCE(MAX(pos), -1) + 1 FROM otps", [], |r| r.get(0)).map_err(err)?;
    let now = db::now_sec();
    c.execute(
        "INSERT INTO otps(uid,name,acct,secret,digits,period,algo,pos,created_at,updated_at,ver,dirty) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?9,?10,1)",
        params![db::new_uid(), o.name, o.acct, o.secret, o.digits, o.period, o.algo, pos, now, clock::next()],
    )
    .map_err(err)?;
    Ok(Some(c.last_insert_rowid()))
}

/// 改名字、账号
pub fn rename(c: &Connection, id: i64, name: &str, acct: &str) -> Result<(), String> {
    let name: String = name.trim().chars().take(40).collect();
    if name.is_empty() {
        return Err("先写上名字".into());
    }
    let acct: String = acct.trim().chars().take(80).collect();
    c.execute(
        "UPDATE otps SET name=?2, acct=?3, updated_at=?4, ver=?5, dirty=1 WHERE id=?1 AND deleted_at IS NULL AND purged=0",
        params![id, name, acct, db::now_sec(), clock::next()],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

pub fn set_pinned(c: &Connection, id: i64, on: bool) -> rusqlite::Result<()> {
    c.execute("UPDATE otps SET pinned=?2, ver=?3, dirty=1 WHERE id=?1", params![id, on as i64, clock::next()])?;
    Ok(())
}

/// 拖完换顺序：ids 是新的顺序；位置没变的不改（不白白同步）
pub fn reorder(c: &Connection, ids: &[i64]) -> rusqlite::Result<()> {
    let tx = c.unchecked_transaction()?;
    for (i, id) in ids.iter().enumerate() {
        tx.execute("UPDATE otps SET pos=?2, ver=?3, dirty=1 WHERE id=?1 AND pos!=?2", params![id, i as i64, clock::next()])?;
    }
    tx.commit()
}

/// 复制了一次：只记在这台电脑上，不算改动、不同步
pub fn touch(c: &Connection, id: i64) -> rusqlite::Result<()> {
    c.execute("UPDATE otps SET used_at=?2 WHERE id=?1", params![id, db::now_sec()])?;
    Ok(())
}

/// 现在这一刻的验证码（复制用）
pub fn code_now(c: &Connection, id: i64) -> Result<(String, String), String> {
    let x = get(c, id).map_err(|e| e.to_string())?.filter(|x| x.deleted_at.is_none()).ok_or("这个 2FA 已经不在了")?;
    let code = code_at(&x.o, (now_ms() / 1000) as i64).ok_or("密钥坏了，删掉重新加一次")?;
    Ok((code, x.o.name))
}

/// 查看密钥（需求-1.x 第 46.4 节）：一个账号的密钥和 otpauth:// 链接，只在 2FA 页点了「查看密钥」、确认过以后给
#[derive(Serialize, Debug, Clone, PartialEq)]
pub struct OtpSecret {
    pub name: String,
    pub acct: String,
    pub secret: String,
    pub uri: String,
}

pub fn secret_of(c: &Connection, id: i64) -> Result<OtpSecret, String> {
    let x = get(c, id).map_err(|e| e.to_string())?.filter(|x| x.deleted_at.is_none()).ok_or("这个 2FA 已经不在了")?;
    Ok(OtpSecret { name: x.o.name.clone(), acct: x.o.acct.clone(), secret: x.o.secret.clone(), uri: uri_of(&x.o) })
}

/// 删掉：进回收站
pub fn trash(c: &Connection, id: i64) -> rusqlite::Result<()> {
    c.execute(
        "UPDATE otps SET deleted_at=?2, ver=?3, dirty=1 WHERE id=?1 AND deleted_at IS NULL",
        params![id, db::now_sec(), clock::next()],
    )?;
    Ok(())
}

pub fn restore(c: &Connection, id: i64) -> rusqlite::Result<()> {
    c.execute("UPDATE otps SET deleted_at=NULL, ver=?2, dirty=1 WHERE id=?1 AND purged=0", params![id, clock::next()])?;
    Ok(())
}

/// 彻底删除：密钥、名字都清掉，只留一条「删了」的记录同步出去
pub fn purge(c: &Connection, id: i64) -> rusqlite::Result<()> {
    c.execute(
        "UPDATE otps SET purged=1, name='', acct='', secret='', ver=?2, dirty=1 WHERE id=?1 AND deleted_at IS NOT NULL AND purged=0",
        params![id, clock::next()],
    )?;
    Ok(())
}

pub fn trash_list(c: &Connection) -> rusqlite::Result<Vec<OtpTrash>> {
    let mut st = c.prepare("SELECT id,name,acct,deleted_at FROM otps WHERE deleted_at IS NOT NULL AND purged=0 ORDER BY deleted_at DESC")?;
    let out = st.query_map([], |r| Ok(OtpTrash { id: r.get(0)?, name: r.get(1)?, acct: r.get(2)?, deleted_at: r.get(3)? }))?.collect();
    out
}

/// 有 2FA 以后第一次启动（升级上来的）：从服务器从头拉一遍。1.0.13 及以前不认识 2FA 这种记录，收到跳过、接着往后读，
/// 升级后不会再收到那几条。从头拉一遍只补上缺的，已经有的版本一样、不会再改。只做一次
pub fn resync_once(c: &Connection) -> rusqlite::Result<()> {
    if db::kv_get(c, "otp_resync").is_some() {
        return Ok(());
    }
    db::kv_del(c, "sync_seq")?;
    db::kv_set(c, "otp_resync", "1")
}

// ---------- 带密码的备份文件（需求-1.x 第 46 节）：换电脑、重装前存一份 ----------

#[derive(Serialize, Deserialize)]
struct BackupFile {
    /// 固定是 "dingmi-2fa"
    app: String,
    v: u32,
    /// argon2id 参数和 salt，和同步密码一样的格式
    salt: String,
    /// nonce + 密文（base64），明文是 NewOtp 的 JSON 数组
    data: String,
}

const BACKUP_APP: &str = "dingmi-2fa";
const BACKUP_AAD: &[u8] = b"dingmi-2fa-backup";

/// 把这些账号用密码锁成一个备份文件的内容
pub fn seal_backup(items: &[NewOtp], password: &str) -> Result<String, String> {
    if password.chars().count() < 8 {
        return Err("密码至少 8 位".into());
    }
    let (salt, key) = crate::sync::crypto::password_key(password)?;
    let plain = serde_json::to_vec(items).map_err(|e| e.to_string())?;
    let data = crate::sync::crypto::seal_with(&key, BACKUP_AAD, &plain);
    let f = BackupFile { app: BACKUP_APP.into(), v: 1, salt, data: base64::engine::general_purpose::STANDARD.encode(data) };
    serde_json::to_string_pretty(&f).map_err(|e| e.to_string())
}

/// 打开备份文件：密码不对、不是叮咪的 2FA 备份都回 Err
pub fn open_backup(text: &str, password: &str) -> Result<Vec<NewOtp>, String> {
    let f: BackupFile = serde_json::from_str(text).map_err(|_| "这不是叮咪的 2FA 备份文件")?;
    if f.app != BACKUP_APP {
        return Err("这不是叮咪的 2FA 备份文件".into());
    }
    if f.v > 1 {
        return Err("这个备份是新版叮咪存的，先更新叮咪".into());
    }
    let key = crate::sync::crypto::derive(password, &f.salt)?;
    let data = base64::engine::general_purpose::STANDARD.decode(&f.data).map_err(|_| "备份文件坏了")?;
    let plain = crate::sync::crypto::open_with(&key, BACKUP_AAD, &data).ok_or("密码不对")?;
    serde_json::from_slice(&plain).map_err(|_| "备份文件坏了".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn raw(secret: &[u8], algo: &str) -> NewOtp {
        NewOtp { name: "t".into(), acct: String::new(), secret: base32_encode(secret), digits: 8, period: 30, algo: algo.into() }
    }

    /// RFC 6238 附录 B 的测试数据
    #[test]
    fn rfc6238() {
        let s1 = raw(b"12345678901234567890", "SHA1");
        let s256 = raw(b"12345678901234567890123456789012", "SHA256");
        let s512 = raw(b"1234567890123456789012345678901234567890123456789012345678901234", "SHA512");
        for (t, a, b, c) in [
            (59, "94287082", "46119246", "90693936"),
            (1111111109, "07081804", "68084774", "25091201"),
            (1234567890, "89005924", "91819424", "93441116"),
            (20000000000, "65353130", "77737706", "47863826"),
        ] {
            assert_eq!(code_at(&s1, t).unwrap(), a);
            assert_eq!(code_at(&s256, t).unwrap(), b);
            assert_eq!(code_at(&s512, t).unwrap(), c);
        }
        // 6 位取后 6 位
        assert_eq!(code_at(&NewOtp { digits: 6, ..s1 }, 59).unwrap(), "287082");
    }

    #[test]
    fn base32_roundtrip() {
        assert_eq!(base32_encode(b"Hello!\xde\xad\xbe\xef"), "JBSWY3DPEHPK3PXP");
        assert_eq!(base32_decode("jbsw y3dp-ehpk 3pxp====").unwrap(), b"Hello!\xde\xad\xbe\xef");
        assert!(base32_decode("JBSW1").is_none());
        // 空的不算密钥
        assert!(base32_decode("").is_none());
        for n in 1..40u8 {
            let b: Vec<u8> = (0..n).map(|i| i.wrapping_mul(37)).collect();
            assert_eq!(base32_decode(&base32_encode(&b)).unwrap(), b);
        }
    }

    #[test]
    fn uris() {
        let o = parse_uri("otpauth://totp/GitHub:qingzo?secret=JBSWY3DPEHPK3PXP&issuer=GitHub").unwrap();
        assert_eq!((o.name.as_str(), o.acct.as_str(), o.secret.as_str(), o.digits, o.period, o.algo.as_str()), ("GitHub", "qingzo", "JBSWY3DPEHPK3PXP", 6, 30, "SHA1"));
        // 中文、空格编码；issuer 优先于标签里的；8 位、60 秒、SHA256
        let o = parse_uri("otpauth://TOTP/%E9%98%BF%E9%87%8C:me%40example.com?secret=jbswy3dpehpk3pxp&issuer=%E9%98%BF%E9%87%8C%E4%BA%91&digits=8&period=60&algorithm=sha256").unwrap();
        assert_eq!((o.name.as_str(), o.acct.as_str(), o.digits, o.period, o.algo.as_str()), ("阿里云", "me@example.com", 8, 60, "SHA256"));
        // 没有发行方：名字用账号
        assert_eq!(parse_uri("otpauth://totp/me@x.com?secret=JBSWY3DPEHPK3PXP").unwrap().name, "me@x.com");
        assert!(parse_uri("otpauth://hotp/x?secret=JBSWY3DPEHPK3PXP&counter=1").unwrap_err().contains("按次数"));
        assert!(parse_uri("otpauth://totp/x?secret=1234").is_err());
        assert!(parse_uri("https://example.com").is_err());
        // 导出再认回来一样
        let back = parse_uri(&uri_of(&o)).unwrap();
        assert_eq!(back, o);
    }

    /// 转移账号里的一个：密钥、标签、发行方、算法、位数、种类（编号见 parse_migration）
    type Entry<'a> = (&'a [u8], &'a str, &'a str, u64, u64, u64);

    /// 手搓一个转移账号的二维码内容（字段见 parse_migration）
    fn migration(entries: &[Entry]) -> String {
        fn lenp(no: u8, b: &[u8], out: &mut Vec<u8>) {
            out.push(no << 3 | 2);
            out.push(b.len() as u8);
            out.extend_from_slice(b);
        }
        let mut payload = Vec::new();
        for (secret, name, issuer, algo, digits, kind) in entries {
            let mut p = Vec::new();
            lenp(1, secret, &mut p);
            lenp(2, name.as_bytes(), &mut p);
            lenp(3, issuer.as_bytes(), &mut p);
            p.extend_from_slice(&[4 << 3, *algo as u8, 5 << 3, *digits as u8, 6 << 3, *kind as u8]);
            lenp(1, &p, &mut payload);
        }
        payload.extend_from_slice(&[2 << 3, 1]);
        let b64 = base64::engine::general_purpose::STANDARD.encode(payload);
        format!("otpauth-migration://offline?data={}", b64.replace('+', "%2B").replace('/', "%2F").replace('=', "%3D"))
    }

    #[test]
    fn google_migration() {
        let link = migration(&[
            (b"Hello!\xde\xad\xbe\xef", "GitHub:qingzo", "GitHub", 1, 1, 2),
            (b"0123456789abcdef0123", "me@outlook.com", "Microsoft", 2, 2, 2),
            (b"0123456789", "Counter:x", "Counter", 1, 1, 1),
        ]);
        let (items, skipped) = parse_migration(&link).unwrap();
        assert_eq!(items.len(), 2);
        assert_eq!((items[0].name.as_str(), items[0].acct.as_str(), items[0].secret.as_str()), ("GitHub", "qingzo", "JBSWY3DPEHPK3PXP"));
        assert_eq!((items[1].name.as_str(), items[1].algo.as_str(), items[1].digits), ("Microsoft", "SHA256", 8));
        assert_eq!(skipped, ["Counter"]);
        assert!(parse_migration("otpauth-migration://offline?data=%%%").is_err());
        let (i, _, bare) = recognize(&link).unwrap();
        assert!(i.len() == 2 && !bare);
    }

    #[test]
    fn recognize_text() {
        let (i, _, bare) = recognize("  otpauth://totp/A:b?secret=JBSWY3DPEHPK3PXP ").unwrap();
        assert!(i.len() == 1 && !bare);
        let (i, _, bare) = recognize("jbsw y3dp ehpk 3pxp").unwrap();
        assert!(bare && i[0].secret == "JBSWY3DPEHPK3PXP" && i[0].name.is_empty());
        // 普通的话、英文长单词、太短的都不算
        assert!(recognize("JBSWY3DPEHPK3PXP").is_some() && recognize("jbswy3dpehpk3pxp").is_some());
        for s in [
            "明天下午3点交报表",
            "abcdefghijklmnopqrst",
            "JBSW3DPE",
            "otpauth://hotp/x?secret=JBSWY3DPEHPK3PXP",
            "meeting at 3pm tomorrow room 2",
            "JbswY3dpEhpk3pxp",
        ] {
            assert!(recognize(s).is_none(), "{s}");
        }
    }

    #[test]
    fn store_and_trash() {
        let dir = std::env::temp_dir().join(format!("dingmi-otp-{}", uuid::Uuid::new_v4().simple()));
        let c = db::open(&dir).unwrap();
        let gh = NewOtp { name: "GitHub".into(), acct: "qingzo".into(), secret: "jbsw y3dp ehpk 3pxp".into(), digits: 6, period: 30, algo: "".into() };
        let a = add(&c, &gh).unwrap().unwrap();
        // 一样的密钥不重复加
        assert_eq!(add(&c, &gh).unwrap(), None);
        let b = add(&c, &NewOtp { name: "阿里云".into(), secret: "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ".into(), ..gh.clone() }).unwrap().unwrap();
        let v = views(&c).unwrap();
        assert_eq!(v.iter().map(|x| x.name.as_str()).collect::<Vec<_>>(), ["GitHub", "阿里云"]);
        assert!(v[0].code.len() == 6 && v[0].left_ms <= 30000 && v[0].left_ms > 0);
        // 页面拿到的不带密钥
        assert!(!serde_json::to_string(&v).unwrap().contains("JBSW"));
        // 置顶、换顺序
        reorder(&c, &[b, a]).unwrap();
        assert_eq!(list(&c).unwrap()[0].id, b);
        set_pinned(&c, a, true).unwrap();
        assert_eq!(list(&c).unwrap()[0].id, a);
        rename(&c, a, " GitHub 公司 ", "work").unwrap();
        assert_eq!(get(&c, a).unwrap().unwrap().o.name, "GitHub 公司");
        // 查看密钥（需求-1.x 第 46.4 节）：密钥是整理过的（大写、没空格），链接读回来是同一个
        let s = secret_of(&c, a).unwrap();
        assert_eq!(s.secret, "JBSWY3DPEHPK3PXP");
        assert_eq!((s.name.as_str(), s.acct.as_str()), ("GitHub 公司", "work"));
        assert_eq!(parse_uri(&s.uri).unwrap().secret, "JBSWY3DPEHPK3PXP");
        // 复制只记在本机：不算改动
        c.execute("UPDATE otps SET dirty=0", []).unwrap();
        touch(&c, a).unwrap();
        assert_eq!(c.query_row("SELECT SUM(dirty) FROM otps", [], |r| r.get::<_, i64>(0)).unwrap(), 0);
        // 删掉进回收站，能恢复；彻底删除清掉密钥
        trash(&c, a).unwrap();
        assert!(secret_of(&c, a).is_err());
        assert_eq!(views(&c).unwrap().len(), 1);
        assert_eq!(trash_list(&c).unwrap()[0].name, "GitHub 公司");
        // 回收站里的不挡着重新加
        assert!(add(&c, &gh).unwrap().is_some());
        restore(&c, a).unwrap();
        trash(&c, a).unwrap();
        purge(&c, a).unwrap();
        assert!(trash_list(&c).unwrap().is_empty());
        assert_eq!(c.query_row("SELECT secret FROM otps WHERE id=?1", [a], |r| r.get::<_, String>(0)).unwrap(), "");
    }

    #[test]
    fn resync_once_only() {
        let dir = std::env::temp_dir().join(format!("dingmi-otp-rs-{}", uuid::Uuid::new_v4().simple()));
        let c = db::open(&dir).unwrap();
        db::kv_set(&c, "sync_seq", "42").unwrap();
        resync_once(&c).unwrap();
        assert_eq!(db::kv_get(&c, "sync_seq"), None);
        db::kv_set(&c, "sync_seq", "50").unwrap();
        resync_once(&c).unwrap();
        assert_eq!(db::kv_get(&c, "sync_seq").as_deref(), Some("50"));
    }

    #[test]
    fn server_time() {
        assert_eq!(clock_off(), None);
        let slow = chrono::Utc::now() + chrono::Duration::seconds(95);
        note_server_time(&slow.format("%a, %d %b %Y %H:%M:%S GMT").to_string());
        assert!((-96..=-94).contains(&clock_off().unwrap()));
        note_server_time("not a date");
        assert!(clock_off().is_some());
    }

    #[test]
    fn backup_roundtrip() {
        let items = vec![NewOtp { name: "GitHub".into(), acct: "qingzo".into(), secret: "JBSWY3DPEHPK3PXP".into(), digits: 6, period: 30, algo: "SHA1".into() }];
        assert!(seal_backup(&items, "short").is_err());
        let text = seal_backup(&items, "correct horse").unwrap();
        assert!(!text.contains("JBSW") && !text.contains("GitHub"));
        assert_eq!(open_backup(&text, "correct horse").unwrap(), items);
        assert_eq!(open_backup(&text, "wrong password").unwrap_err(), "密码不对");
        assert!(open_backup("{}", "x").is_err());
    }

    /// 截图里的二维码（testdata/otp-qr.png 是 otpauth://totp/GitHub:qingzo?secret=JBSWY3DPEHPK3PXP&issuer=GitHub）
    #[test]
    fn scan_png() {
        let found = scan(include_bytes!("testdata/otp-qr.png"));
        assert_eq!(found, ["otpauth://totp/GitHub:qingzo?secret=JBSWY3DPEHPK3PXP&issuer=GitHub"]);
        assert!(scan(b"not an image").is_empty());
    }
}
