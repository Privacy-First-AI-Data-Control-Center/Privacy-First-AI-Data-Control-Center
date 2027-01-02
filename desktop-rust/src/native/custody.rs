use super::pairing::Identity;
use std::{
    ffi::{CStr, CString, c_char, c_void},
    ptr::{null, null_mut},
};
use zeroize::Zeroizing;
type Ptr = *mut c_void;
type Text = *const c_char;
#[link(name = "libsecret-1.so.0", kind = "dylib", modifiers = "+verbatim")]
unsafe extern "C" {
    fn secret_service_get_sync(flags: i32, cancel: Ptr, error: *mut Ptr) -> Ptr;
    fn secret_collection_for_alias_sync(
        service: Ptr,
        alias: Text,
        flags: i32,
        cancel: Ptr,
        error: *mut Ptr,
    ) -> Ptr;
    fn secret_collection_get_locked(collection: Ptr) -> i32;
    fn secret_schema_new(name: Text, flags: i32, ...) -> Ptr;
    fn secret_schema_unref(schema: Ptr);
    fn secret_password_lookup_sync(schema: Ptr, cancel: Ptr, error: *mut Ptr, ...) -> *mut c_char;
    fn secret_password_store_sync(
        schema: Ptr,
        collection: Text,
        label: Text,
        password: Text,
        cancel: Ptr,
        error: *mut Ptr,
        ...
    ) -> i32;
    fn secret_password_free(password: *mut c_char);
}
#[link(name = "libglib-2.0.so.0", kind = "dylib", modifiers = "+verbatim")]
unsafe extern "C" {
    fn g_error_free(error: Ptr);
}
#[link(name = "libgobject-2.0.so.0", kind = "dylib", modifiers = "+verbatim")]
unsafe extern "C" {
    fn g_object_unref(obj: Ptr);
}
#[derive(Debug)]
pub struct Locked;
struct Slot(Ptr, CString);
impl Drop for Slot {
    fn drop(&mut self) {
        unsafe { secret_schema_unref(self.0) }
    }
}
impl Slot {
    fn open(origin: &str) -> Result<Self, Locked> {
        let key = CString::new(origin).map_err(|_| Locked)?;
        // Synchronous libsecret calls borrow all strings; terminate each attribute list with NULL.
        unsafe {
            let service = secret_service_get_sync(0, null_mut(), null_mut());
            if service.is_null() {
                return Err(Locked);
            }
            let collection = secret_collection_for_alias_sync(
                service,
                c"default".as_ptr(),
                0,
                null_mut(),
                null_mut(),
            );
            g_object_unref(service);
            if collection.is_null() {
                return Err(Locked);
            }
            let locked = secret_collection_get_locked(collection) != 0;
            g_object_unref(collection);
            if locked {
                return Err(Locked);
            }
            let schema = secret_schema_new(
                c"org.privacyfirst.Native.Device1".as_ptr(),
                0,
                c"origin".as_ptr(),
                0i32,
                null::<c_char>(),
            );
            if schema.is_null() {
                return Err(Locked);
            }
            Ok(Self(schema, key))
        }
    }
}
fn decode(origin: &str, record: &str) -> Option<Identity> {
    let mut fields = record.split('\n');
    if fields.next()? != origin {
        return None;
    }
    let workspace = fields.next()?.parse::<u64>().ok()?;
    let device = fields.next()?.parse::<u64>().ok()?;
    let installation = uuid::Uuid::parse_str(fields.next()?).ok()?.to_string();
    let token = fields.next()?;
    let suffix = token.strip_prefix("pfai_dev_")?;
    if fields.next().is_some()
        || workspace == 0
        || workspace > 9007199254740991
        || device == 0
        || suffix.len() != 64
        || !suffix
            .bytes()
            .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
    {
        return None;
    }
    Some(Identity {
        workspace,
        device,
        installation,
        credential: Zeroizing::new(token.to_owned()),
    })
}
pub fn load(origin: &str) -> Result<Option<Identity>, Locked> {
    let slot = Slot::open(origin)?;
    let mut error = null_mut();
    unsafe {
        let raw = secret_password_lookup_sync(
            slot.0,
            null_mut(),
            &mut error,
            c"origin".as_ptr(),
            slot.1.as_ptr(),
            null::<c_char>(),
        );
        if !error.is_null() {
            g_error_free(error);
            return Err(Locked);
        }
        if raw.is_null() {
            return Ok(None);
        }
        let id = CStr::from_ptr(raw)
            .to_str()
            .ok()
            .and_then(|s| decode(origin, s));
        secret_password_free(raw);
        id.map(Some).ok_or(Locked)
    }
}
pub fn save(origin: &str, id: &Identity) -> Result<(), Locked> {
    if load(origin)?.is_some() {
        return Err(Locked);
    }
    let slot = Slot::open(origin)?;
    let record = Zeroizing::new(format!(
        "{origin}\n{}\n{}\n{}\n{}\0",
        id.workspace,
        id.device,
        id.installation,
        id.credential.as_str()
    ));
    let password = CStr::from_bytes_with_nul(record.as_bytes()).map_err(|_| Locked)?;
    let stored = unsafe {
        secret_password_store_sync(
            slot.0,
            c"default".as_ptr(),
            c"Privacy First native device".as_ptr(),
            password.as_ptr(),
            null_mut(),
            null_mut(),
            c"origin".as_ptr(),
            slot.1.as_ptr(),
            null::<c_char>(),
        )
    };
    if stored == 0 {
        return Err(Locked);
    }
    let check = load(origin)?.ok_or(Locked)?;
    if check.workspace != id.workspace
        || check.device != id.device
        || check.installation != id.installation
        || check.credential != id.credential
    {
        return Err(Locked);
    }
    Ok(())
}

#[test]
#[ignore = "only via tests/keychain.sh on a disposable bus"]
fn isolated_keychain() {
    let phase = std::env::var("PFAI_DISPOSABLE_PHASE").unwrap();
    let origin = "https://native.invalid";
    let id = Identity {
        workspace: 33,
        device: 17,
        installation: "15cdb55a-4491-46d0-bfb1-49c418a57771".into(),
        credential: zeroize::Zeroizing::new(format!("pfai_dev_{}", "a".repeat(64))),
    };
    match phase.as_str() {
        "down" => {
            assert!(load(origin).is_err());
            assert!(save(origin, &id).is_err());
        }
        "store" => {
            assert!(
                matches!(load(origin), Ok(None)),
                "expected empty unlocked store"
            );
            assert!(save(origin, &id).is_ok());
        }
        "restart" => {
            assert!(matches!(load("https://other.invalid"), Ok(None)));
            assert!(
                load(origin).is_ok_and(|entry| entry.is_some_and(|v| v.workspace == id.workspace
                    && v.device == id.device
                    && v.installation == id.installation
                    && v.credential == id.credential))
            );
            assert!(save(origin, &id).is_err(), "do not replace paired device");
        }
        _ => panic!("unknown test phase"),
    }
}
