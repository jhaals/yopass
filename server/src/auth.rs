//! OIDC login, encrypted session cookies, API tokens and cookie authority checks.

use crate::app::App;
use crate::audit::{Auditor, Fields};
use crate::db::{Abort, Secret};
use crate::handlers::{
    Key as PathKey, auditor, client_ip, found, is_secure, json_error, json_ok, no_store,
    request_host,
};
use crate::lifecycle::Kind;
use crate::util::{constant_time_digest_eq, now_unix, random_hex, random_key, random_nonce};
use aes_gcm::aead::{Aead, Payload};
use aes_gcm::{Aes256Gcm, Key, KeyInit, Nonce as GcmNonce};
use axum::extract::rejection::QueryRejection;
use axum::extract::{FromRequestParts, MatchedPath, Query, Request, State};
use axum::http::header::{AUTHORIZATION, COOKIE, ORIGIN, SET_COOKIE};
use axum::http::{HeaderMap, HeaderValue, Method, StatusCode, request::Parts};
use axum::middleware::Next;
use axum::response::{IntoResponse, Response};
use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use cookie::{Cookie, SameSite};
use hkdf::Hkdf;
use openidconnect::core::{
    self, CoreAuthenticationFlow, CoreClient, CoreClientAuthMethod, CoreIdTokenVerifier,
    CoreJsonWebKeySet, CoreJwsSigningAlgorithm,
};
use openidconnect::{
    AccessToken, AuthType, AuthorizationCode, ClaimsVerificationError, ClientId, ClientSecret,
    CsrfToken, EndpointMaybeSet, EndpointNotSet, EndpointSet, IssuerUrl, JsonWebKeySetUrl, Nonce,
    OAuth2TokenResponse, PkceCodeChallenge, PkceCodeVerifier, RedirectUrl, Scope, TokenResponse,
};
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, OnceLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use subtle::ConstantTimeEq;

pub const SESSION_COOKIE: &str = "yopass_session";
/// The session cookie's name whenever the cookie is `Secure`. Browsers only accept a
/// `__Host-` cookie from the host itself (`Secure`, `Path=/`, no `Domain`). Any other
/// name can also be set by every other host of the same site, for the parent domain
/// and with a longer path so that it is sent ahead of the real session cookie.
pub const HOST_SESSION_COOKIE: &str = "__Host-yopass_session";
const FLOW_COOKIE: &str = "yopass_oidc_flow";
pub const SESSION_MAX_AGE: i64 = 24 * 3600;
const FLOW_MAX_AGE: i64 = 600;
/// Keeps logged-out session IDs out of reach of the /secret/{key} routes.
pub const REVOKED_SESSION_PREFIX: &str = "session-revoked/";
const MIN_API_TOKEN_LENGTH: usize = 16;
const MAX_OIDC_RESPONSE_BYTES: usize = 1 << 20;
/// Callbacks talking to the provider at once. Anyone can get a flow cookie and
/// each exchange holds a provider connection, so this must fit the descriptors
/// `serve::RESERVED_FDS` keeps back.
const MAX_PROVIDER_EXCHANGES: usize = 32;
/// Callbacks waiting for an exchange slot; beyond this they are refused.
const MAX_WAITING_EXCHANGES: usize = 1024;
/// How long a callback waits for an exchange slot before it is refused.
const EXCHANGE_WAIT: Duration = Duration::from_secs(10);
/// Provider connections kept open for the next login.
const MAX_IDLE_PROVIDER_CONNECTIONS: usize = 4;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Session {
    /// Identifies this login so logout can revoke it. Empty for API tokens.
    #[serde(rename = "jti", default, skip_serializing_if = "String::is_empty")]
    pub id: String,
    pub sub: String,
    pub email: String,
    pub name: String,
    /// Whether the identity provider vouched for `email` at login. Sessions
    /// from before this field existed, and API tokens, count as unverified.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub email_verified: bool,
    /// Marks an API-token identity. Never serialized, so a cookie cannot carry it.
    #[serde(skip)]
    pub api_token: bool,
    /// Marks a recipient who proved `email` with an emailed code. Such a
    /// session opens one restricted secret and nothing else. Never serialized.
    #[serde(skip)]
    pub email_code: bool,
}

/// A named static bearer token. Only a SHA-256 digest of the secret is kept.
#[derive(Clone)]
pub struct ApiToken {
    pub name: String,
    digest: [u8; 32],
}

/// Parses `name:secret` entries. Errors never include a secret, so a
/// misconfigured value cannot reach logs.
pub fn parse_api_tokens(entries: &[String]) -> Result<Vec<ApiToken>, String> {
    let mut tokens: Vec<ApiToken> = Vec::with_capacity(entries.len());
    for entry in entries {
        let Some((name, secret)) = entry
            .split_once(':')
            .filter(|(n, s)| !n.is_empty() && !s.is_empty())
        else {
            return Err("invalid api-token entry: expected format name:secret".into());
        };
        if secret.len() < MIN_API_TOKEN_LENGTH {
            return Err(format!(
                "api-token {name:?}: secret must be at least {MIN_API_TOKEN_LENGTH} characters"
            ));
        }
        if tokens.iter().any(|t| t.name == name) {
            return Err(format!("duplicate api-token name {name:?}"));
        }
        tokens.push(ApiToken {
            name: name.to_owned(),
            digest: Sha256::digest(secret.as_bytes()).into(),
        });
    }
    Ok(tokens)
}

pub fn bearer_token(headers: &HeaderMap) -> Option<&str> {
    let value = headers.get(AUTHORIZATION)?.to_str().ok()?;
    let prefix = value.get(..7)?;
    prefix
        .eq_ignore_ascii_case("bearer ")
        .then(|| value[7..].trim())
        .filter(|token| !token.is_empty())
}

/// Authenticated encryption for cookie values, bound to the cookie's name so one
/// cookie cannot be replayed as the other.
#[derive(Clone)]
pub struct CookieCodec {
    key: [u8; 32],
}

#[derive(Serialize, Deserialize)]
struct Sealed<T> {
    exp: i64,
    data: T,
}

impl CookieCodec {
    pub fn from_key(key: [u8; 32]) -> Self {
        Self { key }
    }

    /// Derives per-purpose keys from the 64-byte shared key, or uses a random
    /// key when none is configured (single instance only).
    pub fn derive(master_hex: &str, label: &str) -> Self {
        let derived = hex::decode(master_hex)
            .ok()
            .filter(|raw| raw.len() == 64)
            .map(|raw| {
                let mut key = [0u8; 32];
                Hkdf::<Sha256>::new(None, &raw)
                    .expand(label.as_bytes(), &mut key)
                    .expect("32 bytes is a valid HKDF output length");
                key
            });
        Self::from_key(derived.unwrap_or_else(random_key))
    }

    fn cipher(&self) -> Aes256Gcm {
        Aes256Gcm::new(&Key::<Aes256Gcm>::from(self.key))
    }

    pub fn seal<T: Serialize>(&self, name: &str, data: &T, max_age: i64) -> Option<String> {
        let plaintext = serde_json::to_vec(&Sealed {
            exp: now_unix() + max_age,
            data,
        })
        .ok()?;
        let nonce = random_nonce();
        let ciphertext = self
            .cipher()
            .encrypt(
                &GcmNonce::from(nonce),
                Payload {
                    msg: &plaintext,
                    aad: name.as_bytes(),
                },
            )
            .ok()?;
        let mut sealed = nonce.to_vec();
        sealed.extend_from_slice(&ciphertext);
        Some(URL_SAFE_NO_PAD.encode(sealed))
    }

    pub fn open<T: DeserializeOwned>(&self, name: &str, value: &str) -> Option<T> {
        let sealed = URL_SAFE_NO_PAD.decode(value).ok()?;
        if sealed.len() < 12 {
            return None;
        }
        let (nonce, ciphertext) = sealed.split_at(12);
        let nonce: [u8; 12] = nonce.try_into().ok()?;
        let plaintext = self
            .cipher()
            .decrypt(
                &GcmNonce::from(nonce),
                Payload {
                    msg: ciphertext,
                    aad: name.as_bytes(),
                },
            )
            .ok()?;
        let sealed: Sealed<T> = serde_json::from_slice(&plaintext).ok()?;
        (sealed.exp > now_unix()).then_some(sealed.data)
    }
}

/// The access method of a restricted secret opened by an OIDC sign-in.
pub const ACCESS_METHOD_OIDC: &str = "oidc";
/// The access method of a restricted secret opened with an emailed code.
pub const ACCESS_METHOD_EMAIL_CODE: &str = "email_code";

/// How long a verified code lets its recipient open the secret.
pub const GRANT_TTL: i64 = 900;
/// Path-scoped, so a grant for one secret does not overwrite another's; the
/// `__Host-` prefix would demand `Path=/`.
const GRANT_COOKIE: &str = "yopass_code_grant";
const SECURE_GRANT_COOKIE: &str = "__Secure-yopass_code_grant";

impl Session {
    /// How this identity proved its address when it opens a restricted secret.
    pub fn access_method(&self) -> &'static str {
        if self.email_code {
            ACCESS_METHOD_EMAIL_CODE
        } else {
            ACCESS_METHOD_OIDC
        }
    }
}

/// How long a value sealed next to a record outlives the record's own lifetime:
/// a file's lifetime only starts once its upload is stored.
pub const SEAL_MARGIN: i64 = 86400;

/// What a record says about who may open it.
pub enum Recipients {
    Anyone,
    Restricted(Restriction),
    /// Restricted, but this instance cannot read to whom, after a session key
    /// change or without OIDC. Nobody may open it.
    Unreadable,
}

/// Who may open a restricted secret: its recipient and its creator. Each is
/// bound to one identity provider account (`sub`), so a second account that
/// merely claims the same address is refused.
#[derive(Serialize, Deserialize)]
pub struct Restriction {
    pub recipient: String,
    /// The account that first opened a multi-view secret as its recipient.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub recipient_sub: String,
    /// Empty when an API token created the secret.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub creator: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub creator_sub: String,
    /// The record's deadline, kept when the recipient is bound later.
    #[serde(default)]
    pub expires_at: i64,
}

impl Restriction {
    pub fn permits(&self, session: &Session) -> bool {
        self.is_recipient(session) || self.is_creator(session)
    }

    /// A code proves the mailbox itself, so it is not held to the account an
    /// earlier sign-in bound.
    fn is_recipient(&self, session: &Session) -> bool {
        self.has_recipient_address(session)
            && (session.email_code
                || self.recipient_sub.is_empty()
                || self.recipient_sub == session.sub)
    }

    fn has_recipient_address(&self, session: &Session) -> bool {
        self.recipient.eq_ignore_ascii_case(&session.email)
    }

    pub fn is_creator(&self, session: &Session) -> bool {
        !session.email_code
            && !self.creator.is_empty()
            && self.creator.eq_ignore_ascii_case(&session.email)
            && self.creator_sub == session.sub
    }

    /// Whether `session` opens as a recipient not yet bound to an account.
    pub fn needs_binding(&self, session: &Session) -> bool {
        !session.email_code && self.recipient_sub.is_empty() && self.has_recipient_address(session)
    }
}

/// Binds a sealed restriction to its record, so it cannot be moved to another one.
fn restriction_name(db_key: &str) -> String {
    format!("recipient/{db_key}")
}

fn grant_name(db_key: &str) -> String {
    format!("grant/{db_key}")
}

fn grant_cookie_name(secure: bool) -> &'static str {
    if secure {
        SECURE_GRANT_COOKIE
    } else {
        GRANT_COOKIE
    }
}

fn viewer_name(id: &str) -> String {
    format!("viewer/{id}")
}

fn cookie_value(headers: &HeaderMap, name: &str) -> Option<String> {
    headers
        .get_all(COOKIE)
        .iter()
        // Browsers send non-ASCII cookie values as raw bytes and, over HTTP/1.1, all
        // cookies in one header. Like Go, skip such a cookie instead of the header.
        .flat_map(|value| value.as_bytes().split(|&byte| byte == b';'))
        .filter_map(|pair| {
            std::str::from_utf8(pair)
                .ok()
                .filter(|pair| pair.is_ascii())
        })
        .flat_map(Cookie::split_parse)
        .flatten()
        .find(|cookie| cookie.name() == name)
        .map(|cookie| cookie.value().to_owned())
}

/// Scheme and host of `raw`, lowercased with default ports stripped, as browsers
/// send them in `Origin`.
pub fn normalize_origin(raw: &str) -> String {
    match url::Url::parse(raw) {
        Ok(url) if url.has_host() => url.origin().ascii_serialization(),
        _ => raw.to_ascii_lowercase(),
    }
}

fn normalize_host(scheme: &str, host: &str) -> String {
    let host = host.to_ascii_lowercase();
    let default_port = match scheme {
        "http" => ":80",
        "https" => ":443",
        _ => return host,
    };
    host.strip_suffix(default_port)
        .map_or_else(|| host.clone(), str::to_owned)
}

impl App {
    /// Cookie authority belongs to the frontend, including for consuming GETs:
    /// a cross-site link must not be able to spend a user's session.
    pub fn from_foreign_origin(
        &self,
        method: &Method,
        headers: &HeaderMap,
        secure: bool,
        host: &str,
    ) -> bool {
        let header = |name: &str| headers.get(name).and_then(|v| v.to_str().ok());
        if method == Method::GET && header("sec-fetch-mode") == Some("navigate") {
            return true;
        }
        if let Some(origin) = headers.get(ORIGIN).and_then(|v| v.to_str().ok()) {
            let frontend = &self.settings.frontend_url;
            let allowed = if frontend.is_empty() {
                format!("{}://{host}", if secure { "https" } else { "http" })
            } else {
                frontend.clone()
            };
            if normalize_origin(origin) != normalize_origin(&allowed) {
                return true;
            }
            if !frontend.is_empty() {
                return false;
            }
        }
        !matches!(
            header("sec-fetch-site"),
            None | Some("same-origin" | "none")
        )
    }

    /// The identity behind a request, if any. A session already authorized by
    /// `require_auth` wins so handlers attribute audit events to the identity
    /// that passed the gate, even if it logs out while the request is in flight.
    pub async fn session(&self, parts: &Parts) -> Option<Session> {
        if let Some(session) = parts.extensions.get::<Session>() {
            return Some(session.clone());
        }
        let secure = is_secure(self, &parts.headers, &parts.extensions);
        let host = request_host(parts);
        if self.from_foreign_origin(&parts.method, &parts.headers, secure, &host) {
            return None;
        }
        self.cookie_session(parts).await
    }

    /// Also used after the logout handler's own origin checks.
    pub async fn cookie_session(&self, parts: &Parts) -> Option<Session> {
        let codec = self.sessions.as_ref()?;
        let (_, secure) =
            self.cookie_flags(&parts.headers, &parts.extensions, &request_host(parts));
        let value = cookie_value(&parts.headers, session_cookie_name(secure))?;
        let session: Session = codec.open(SESSION_COOKIE, &value)?;
        (!self.session_revoked(&session.id).await).then_some(session)
    }

    /// Lookup failures count as not revoked: a storage outage must not sign every
    /// user out, and the cookie expires on its own within `SESSION_MAX_AGE`.
    async fn session_revoked(&self, id: &str) -> bool {
        !id.is_empty()
            && self
                .db
                .status(&format!("{REVOKED_SESSION_PREFIX}{id}"))
                .await
                .is_ok()
    }

    async fn revoke_session(&self, id: &str) {
        if id.is_empty() {
            return;
        }
        let record = Secret {
            expiration: SESSION_MAX_AGE as i32,
            message: "revoked".into(),
            ..Secret::default()
        };
        if let Err(error) = self
            .db
            .put(&format!("{REVOKED_SESSION_PREFIX}{id}"), &record)
            .await
        {
            tracing::error!(error = %error, "failed to revoke session");
        }
    }

    pub fn email_allowed(&self, email: &str) -> bool {
        let Some((_, domain)) = email.split_once('@').filter(|(_, d)| !d.is_empty()) else {
            return false;
        };
        let allowed = &self.settings.allowed_email_domains;
        allowed.is_empty() || allowed.iter().any(|a| a.eq_ignore_ascii_case(domain))
    }

    /// Creating restricted secrets is an opt-in business feature that needs
    /// OIDC and verified addresses: a recipient match must rest on one. Startup
    /// enforces the configuration; these checks keep it fail-closed when the
    /// app is built otherwise. Opening existing ones depends on none of this.
    pub fn restricted_recipients_enabled(&self) -> bool {
        self.settings.restricted_recipients
            && self.recipients.is_some()
            && self.license.currently_valid()
            && !self.settings.allow_unverified_email
    }

    /// Whether recipients may prove their address with an emailed code. Codes
    /// already granted stop working when this turns off. Like opening, it does
    /// not depend on the license: a lapse must not strand existing secrets.
    pub fn recipient_codes_enabled(&self) -> bool {
        self.settings.recipient_email_code && self.recipients.is_some() && self.mail.is_some()
    }

    /// Whether `email` is offered a code: only an address outside the allowed
    /// domains. Anyone who can sign in must; without allowed domains nobody
    /// can be told apart, so nobody gets a code.
    pub fn code_eligible(&self, email: &str) -> bool {
        self.recipient_codes_enabled()
            && !self.settings.allowed_email_domains.is_empty()
            && !self.email_allowed(email)
    }

    /// The cookie that lets `email` open the record under `db_key`, served at `path`.
    pub fn grant_cookie(
        &self,
        parts: &Parts,
        path: &str,
        db_key: &str,
        email: &str,
    ) -> Option<HeaderValue> {
        let sealed = self
            .recipients
            .as_ref()?
            .seal(&grant_name(db_key), &email, GRANT_TTL)?;
        let (same_site, secure) =
            self.cookie_flags(&parts.headers, &parts.extensions, &request_host(parts));
        let cookie = Cookie::build((grant_cookie_name(secure), sealed))
            .path(path.to_owned())
            .http_only(true)
            .secure(secure)
            .same_site(same_site)
            .max_age(cookie::time::Duration::seconds(GRANT_TTL))
            .build();
        HeaderValue::from_str(&cookie.to_string()).ok()
    }

    /// The recipient a verified code admits to the record under `db_key`.
    pub fn grant_session(&self, parts: &Parts, db_key: &str) -> Option<Session> {
        if !self.recipient_codes_enabled() {
            return None;
        }
        let codec = self.recipients.as_ref()?;
        let secure = is_secure(self, &parts.headers, &parts.extensions);
        let host = request_host(parts);
        if self.from_foreign_origin(&parts.method, &parts.headers, secure, &host) {
            return None;
        }
        let (_, secure) = self.cookie_flags(&parts.headers, &parts.extensions, &host);
        let value = cookie_value(&parts.headers, grant_cookie_name(secure))?;
        let email: String = codec.open(&grant_name(db_key), &value)?;
        Some(Session {
            id: String::new(),
            sub: String::new(),
            email,
            name: String::new(),
            email_verified: true,
            api_token: false,
            email_code: true,
        })
    }

    /// Who opens the record under `db_key`: a code's recipient, else the session.
    pub async fn viewer_session(&self, parts: &Parts, db_key: &str) -> Option<Session> {
        match self.grant_session(parts, db_key) {
            Some(grant) => Some(grant),
            None => self.session(parts).await,
        }
    }

    /// Seals who may open the record stored under `db_key`.
    pub fn seal_restriction(
        &self,
        db_key: &str,
        restriction: &Restriction,
        lifetime: i32,
    ) -> Option<String> {
        self.recipients.as_ref()?.seal(
            &restriction_name(db_key),
            restriction,
            i64::from(lifetime) + SEAL_MARGIN,
        )
    }

    /// Seals the viewer recorded on the receipt of secret `id`.
    pub fn seal_viewer(&self, id: &str, email: &str, lifetime: i32) -> Option<String> {
        self.recipients
            .as_ref()?
            .seal(&viewer_name(id), &email, i64::from(lifetime) + SEAL_MARGIN)
    }

    pub fn open_viewer(&self, id: &str, sealed: &str) -> Option<String> {
        self.recipients.as_ref()?.open(&viewer_name(id), sealed)
    }

    /// Who may open the record stored under `db_key`.
    pub fn recipients(&self, db_key: &str, secret: &Secret) -> Recipients {
        let Some(sealed) = secret.restriction.as_deref() else {
            return Recipients::Anyone;
        };
        self.recipients
            .as_ref()
            .and_then(|codec| codec.open(&restriction_name(db_key), sealed))
            .map_or(Recipients::Unreadable, Recipients::Restricted)
    }

    /// Enforces the recipient restriction, or else `require_auth`, for retrieval
    /// and deletion of the record stored under `db_key`.
    pub fn check_access(
        &self,
        db_key: &str,
        secret: &Secret,
        session: Option<&Session>,
    ) -> Result<(), Abort> {
        let recipients = self.recipients(db_key, secret);
        if !matches!(recipients, Recipients::Anyone) {
            let session = session.ok_or(Abort::RecipientRequired)?;
            // A token never reads one, and a match must rest on a verified
            // address: one the identity provider vouches for, or a mailbox
            // that received a code while codes are on.
            let vouched = if session.email_code {
                self.recipient_codes_enabled()
            } else {
                self.email_allowed(&session.email)
            };
            let permitted = !session.api_token
                && session.email_verified
                && vouched
                && matches!(&recipients, Recipients::Restricted(r) if r.permits(session));
            return if permitted {
                Ok(())
            } else {
                Err(Abort::NotRecipient)
            };
        }
        if !secret.require_auth {
            return Ok(());
        }
        let session = session.ok_or(Abort::Unauthenticated)?;
        // A code only ever opens the restricted secret it was sent for.
        if session.email_code {
            return Err(Abort::Unauthenticated);
        }
        // A token's name is operator-chosen and may look like an email address;
        // protected records demand an interactive sign-in regardless.
        if session.api_token || !self.email_allowed(&session.email) {
            return Err(Abort::DomainForbidden);
        }
        Ok(())
    }

    pub(crate) fn api_token_session(&self, headers: &HeaderMap) -> Option<Session> {
        if self.settings.api_tokens.is_empty() {
            return None;
        }
        let presented: [u8; 32] = Sha256::digest(bearer_token(headers)?.as_bytes()).into();
        // Hashing first means a partial match is not observable through timing.
        self.settings
            .api_tokens
            .iter()
            .find(|t| bool::from(t.digest.ct_eq(&presented)))
            .map(|token| Session {
                id: String::new(),
                sub: format!("api-token:{}", token.name),
                email: format!("service:{}", token.name),
                name: token.name.clone(),
                email_verified: false,
                api_token: true,
                email_code: false,
            })
    }

    fn cookie_flags(
        &self,
        headers: &HeaderMap,
        extensions: &axum::http::Extensions,
        host: &str,
    ) -> (SameSite, bool) {
        let secure = is_secure(self, headers, extensions);
        let cross_origin = url::Url::parse(&self.settings.frontend_url)
            .ok()
            .and_then(|url| {
                let frontend = url.host_str()?.to_ascii_lowercase();
                let frontend = match url.port() {
                    Some(port) => format!("{frontend}:{port}"),
                    None => frontend,
                };
                let scheme = if secure { "https" } else { "http" };
                Some(normalize_host(url.scheme(), &frontend) != normalize_host(scheme, host))
            })
            .unwrap_or(false);
        // Browsers only send a cross-site cookie that is SameSite=None; Secure.
        if cross_origin {
            (SameSite::None, true)
        } else {
            (SameSite::Lax, secure)
        }
    }

    pub fn home_url(&self) -> String {
        let frontend = self.settings.frontend_url.trim_end_matches('/');
        if frontend.is_empty() {
            "/".into()
        } else {
            format!("{frontend}/")
        }
    }
}

/// The name the session cookie is set under, and the only one it is read under: over
/// HTTPS a cookie under the bare name, even a live session, may have been planted by
/// another host of the same site. Browsers reject the prefix on a cookie that is not
/// `Secure`, so plain HTTP keeps the bare name.
fn session_cookie_name(secure: bool) -> &'static str {
    if secure {
        HOST_SESSION_COOKIE
    } else {
        SESSION_COOKIE
    }
}

/// The flow cookie's name on the wire. When the cookie is `Secure` it carries the
/// `__Host-` prefix: browsers accept such a cookie only with `Path=/` and without
/// `Domain`, so another host of the same site cannot plant one that is sent first.
fn flow_cookie_name(secure: bool) -> &'static str {
    if secure {
        "__Host-yopass_oidc_flow"
    } else {
        FLOW_COOKIE
    }
}

/// Holds the ID token until logout hands it to the provider as `id_token_hint`.
/// Not sealed: it grants nothing here, and sealing would grow it past the limit sooner.
fn id_token_cookie_name(secure: bool) -> &'static str {
    if secure {
        "__Host-yopass_id_token"
    } else {
        "yopass_id_token"
    }
}

/// Logout puts the ID token in the logout URL. It must not leave over plain HTTP
/// unless the provider is plain HTTP throughout (local setups), and an unknown
/// token endpoint counts as HTTPS.
fn id_token_may_go_to(logout: &url::Url, issuer: &url::Url, token: Option<&url::Url>) -> bool {
    logout.scheme() != "http"
        || issuer.scheme() == "http" && token.is_some_and(|token| token.scheme() == "http")
}

/// Browsers drop a cookie whose name and value exceed 4096 bytes; the rest is
/// room for the name.
const MAX_ID_TOKEN_COOKIE: usize = 4000;

fn set_cookie(
    response: &mut Response,
    name: &'static str,
    value: String,
    same_site: SameSite,
    secure: bool,
    max_age: i64,
) {
    let cookie = Cookie::build((name, value))
        .path("/")
        .http_only(true)
        .secure(secure)
        .same_site(same_site)
        .max_age(cookie::time::Duration::seconds(max_age))
        .build();
    if let Ok(value) = HeaderValue::from_str(&cookie.to_string()) {
        response.headers_mut().append(SET_COOKIE, value);
    }
}

/// Answers 401/403 before a gated route runs. Machine clients may use an
/// API bearer token; those are service accounts, so domain rules do not apply.
pub async fn require_auth(
    State((app, event)): State<(Arc<App>, &'static str)>,
    request: Request,
    next: Next,
) -> Response {
    let (mut parts, body) = request.into_parts();
    if let Some(session) = app.api_token_session(&parts.headers) {
        parts.extensions.insert(session);
        return next.run(Request::from_parts(parts, body)).await;
    }
    if let Some(grant) = grant_for_viewing_route(&app, &mut parts).await {
        parts.extensions.insert(grant);
        return next.run(Request::from_parts(parts, body)).await;
    }
    let ip = client_ip(&app, &parts.headers, &parts.extensions);
    let fields = Fields {
        require_auth: Some(true),
        ..Fields::default()
    };
    let Some(session) = app.session(&parts).await else {
        let reason = if bearer_token(&parts.headers).is_some() {
            "invalid API token"
        } else {
            "authentication required"
        };
        Auditor::new(app.audit(), event, ip, None).denied_with(reason, fields);
        return json_error(StatusCode::UNAUTHORIZED, "authentication required");
    };
    if !app.email_allowed(&session.email) {
        Auditor::new(app.audit(), event, ip, Some(&session))
            .denied_with("email domain not permitted", fields);
        return json_error(StatusCode::FORBIDDEN, "email domain not permitted");
    }
    parts.extensions.insert(session);
    next.run(Request::from_parts(parts, body)).await
}

/// A code's grant counts as sign-in only for viewing the secret it was sent for.
async fn grant_for_viewing_route(app: &App, parts: &mut Parts) -> Option<Session> {
    if parts.method != Method::GET {
        return None;
    }
    let template = parts.extensions.get::<MatchedPath>()?.as_str().to_owned();
    let kind = match template.as_str() {
        "/secret/{key}" | "/secret/{key}/status" => Kind::Text,
        "/file/{key}" | "/file/{key}/status" => Kind::File,
        _ => return None,
    };
    let PathKey(key) = PathKey::from_request_parts(parts, &()).await.ok()?;
    app.grant_session(parts, &kind.db_key(&key))
}

type OidcClient = CoreClient<
    EndpointSet,
    EndpointNotSet,
    EndpointNotSet,
    EndpointNotSet,
    EndpointMaybeSet,
    EndpointMaybeSet,
>;

/// The discovery document's logout endpoint, kept as raw JSON: a provider that
/// publishes a malformed one must still work without `--oidc-logout-redirect`.
#[derive(Clone, Debug, Deserialize, Serialize)]
struct LogoutMetadata {
    #[serde(default)]
    end_session_endpoint: serde_json::Value,
}

impl openidconnect::AdditionalProviderMetadata for LogoutMetadata {}

type ProviderMetadata = openidconnect::ProviderMetadata<
    LogoutMetadata,
    core::CoreAuthDisplay,
    CoreClientAuthMethod,
    core::CoreClaimName,
    core::CoreClaimType,
    core::CoreGrantType,
    core::CoreJweContentEncryptionAlgorithm,
    core::CoreJweKeyManagementAlgorithm,
    core::CoreJsonWebKey,
    core::CoreResponseMode,
    core::CoreResponseType,
    core::CoreSubjectIdentifierType,
>;

pub struct OidcConfig {
    pub issuer: String,
    pub client_id: String,
    pub client_secret: String,
    pub redirect_url: String,
    pub session_key: String,
    /// HTTP client for every request to the provider (discovery, keys, token,
    /// userinfo), for programs that embed the server as a library and need to
    /// control how those connections are made. `None` builds the default one.
    /// A supplied client should keep redirects off
    /// (`reqwest::redirect::Policy::none()`): following them would be an SSRF
    /// vector. It should also set a timeout.
    pub http_client: Option<reqwest::Client>,
    /// Approves or refuses each endpoint the discovery document names (keys,
    /// token, userinfo) before any request is made to it, for programs that
    /// embed the server as a library and need to vet where those requests go.
    /// A URL with an IP literal host never reaches a client's DNS resolver, so
    /// resolver-based filtering alone cannot cover it. `Err` carries the reason
    /// and fails discovery. It runs once, at discovery: keys fetched again later
    /// come from the URL approved then. `None` allows every endpoint.
    pub endpoint_check: Option<EndpointCheck>,
    /// Where the provider sends the browser back after signing the user out
    /// there too. It must be registered with the provider as a post-logout
    /// redirect URI. `None` leaves the provider's session alone at logout.
    pub post_logout_redirect_url: Option<String>,
}

/// Decides whether a discovered OIDC endpoint may be requested; `Err` says why not.
pub type EndpointCheck = Arc<dyn Fn(&url::Url) -> Result<(), String> + Send + Sync>;

pub struct Oidc {
    client: OidcClient,
    http: reqwest::Client,
    issuer: IssuerUrl,
    jwks_uri: JsonWebKeySetUrl,
    jwks: tokio::sync::Mutex<JwksCache>,
    jwks_refetch_after: Duration,
    jwks_fresh_for: Duration,
    userinfo_url: Option<String>,
    logout_url: Option<String>,
    flow: CookieCodec,
    exchanges: tokio::sync::Semaphore,
    waiting: tokio::sync::Semaphore,
    exchange_wait: Duration,
}

/// How far ahead of our clock an ID token's issue time may be.
const ID_TOKEN_CLOCK_SKEW: Duration = Duration::from_secs(300);
/// Keys are refetched after this, so one the provider withdrew stops being trusted.
const JWKS_FRESH_FOR: Duration = Duration::from_secs(3600);
/// How long keys outlive failed refetches, so a key endpoint outage does not stop
/// logins. Beyond this the server fails closed.
const JWKS_USABLE_FOR: Duration = Duration::from_secs(24 * 3600);
/// Minimum time between fetches once keys are held. A token that fails verification
/// triggers a refetch to pick up a rotation, and that must not become a request flood.
const JWKS_REFETCH_AFTER: Duration = Duration::from_secs(30);

struct JwksCache {
    keys: CoreJsonWebKeySet,
    fetched: Instant,
    last_attempt: Instant,
}

impl JwksCache {
    fn new(keys: CoreJsonWebKeySet, now: Instant) -> Self {
        Self {
            keys,
            fetched: now,
            last_attempt: now,
        }
    }

    fn is_fresh(&self, now: Instant, fresh_for: Duration) -> bool {
        now.duration_since(self.fetched) < fresh_for
    }

    fn may_fetch(&self, now: Instant, refetch_after: Duration) -> bool {
        now.duration_since(self.last_attempt) >= refetch_after
    }

    fn usable(&self, now: Instant) -> Option<CoreJsonWebKeySet> {
        (now.duration_since(self.fetched) < JWKS_USABLE_FOR).then(|| self.keys.clone())
    }
}

#[derive(Serialize, Deserialize)]
struct FlowState {
    state: String,
    nonce: String,
    pkce: String,
}

#[derive(Debug, thiserror::Error)]
#[error("{0}")]
struct HttpError(String);

async fn oidc_http(
    client: &reqwest::Client,
    request: openidconnect::HttpRequest,
) -> Result<openidconnect::HttpResponse, HttpError> {
    let (parts, body) = request.into_parts();
    let response = client
        .request(parts.method, parts.uri.to_string())
        .headers(parts.headers)
        .body(body)
        .send()
        .await
        .map_err(|e| HttpError(e.without_url().to_string()))?;
    let mut builder = axum::http::Response::builder().status(response.status());
    for (name, value) in response.headers() {
        builder = builder.header(name, value);
    }
    let body = read_limited(response).await?;
    builder.body(body).map_err(|e| HttpError(e.to_string()))
}

async fn read_limited(mut response: reqwest::Response) -> Result<Vec<u8>, HttpError> {
    let mut body = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|e| HttpError(e.without_url().to_string()))?
    {
        if body.len() + chunk.len() > MAX_OIDC_RESPONSE_BYTES {
            return Err(HttpError("OIDC provider response too large".into()));
        }
        body.extend_from_slice(&chunk);
    }
    Ok(body)
}

/// Some providers send `email_verified` as a string.
fn flexible_bool<'de, D: serde::Deserializer<'de>>(deserializer: D) -> Result<bool, D::Error> {
    #[derive(Deserialize)]
    #[serde(untagged)]
    enum Flexible {
        Bool(bool),
        Text(String),
    }
    Ok(match Option::<Flexible>::deserialize(deserializer)? {
        Some(Flexible::Bool(value)) => value,
        Some(Flexible::Text(value)) => value.eq_ignore_ascii_case("true"),
        None => false,
    })
}

#[derive(Deserialize)]
struct UserInfo {
    #[serde(default)]
    sub: String,
    #[serde(default)]
    email: String,
    #[serde(default, deserialize_with = "flexible_bool")]
    email_verified: bool,
    #[serde(default)]
    name: String,
    /// The verified ID token's claims, for `--oidc-verified-email-claim`.
    #[serde(skip)]
    id_token: serde_json::Value,
    /// The ID token as issued, for the `id_token_hint` at logout.
    #[serde(skip)]
    raw_id_token: String,
}

/// The claims of an ID token. Does not verify it: `complete` does that first.
fn id_token_payload(jwt: &str) -> serde_json::Value {
    jwt.split('.')
        .nth(1)
        .and_then(|part| URL_SAFE_NO_PAD.decode(part).ok())
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default()
}

/// Whether the ID token claim an operator named vouches for `email`, for
/// providers without `email_verified`. A flag (Microsoft Entra ID's `xms_edov`)
/// speaks for the token's own `email`, so that must be the address signing in.
/// Any other value must hold the address itself (`verified_primary_email`).
fn claim_verifies_email(id_token: &serde_json::Value, claim: &str, email: &str) -> bool {
    use serde_json::Value;
    let is_email =
        |v: &Value| !email.is_empty() && v.as_str().is_some_and(|s| s.eq_ignore_ascii_case(email));
    match &id_token[claim] {
        Value::Array(addresses) => addresses.iter().any(is_email),
        // Entra ID is not consistent about how it encodes the flag.
        Value::String(flag) if flag == "1" || flag.eq_ignore_ascii_case("true") => {
            is_email(&id_token["email"])
        }
        Value::Bool(true) => is_email(&id_token["email"]),
        address => is_email(address),
    }
}

#[derive(Debug, thiserror::Error)]
enum CallbackError {
    #[error("invalid callback")]
    Rejected(&'static str),
    #[error("too many logins in progress")]
    Busy,
}

impl Oidc {
    /// Discovers the provider. A failure here must stop startup: a server that
    /// came up without its authentication would hand out protected secrets.
    pub async fn discover(config: &OidcConfig) -> Result<Self, String> {
        if config.issuer.is_empty() || config.client_id.is_empty() || config.redirect_url.is_empty()
        {
            return Err(
                "oidc-issuer, oidc-client-id, and oidc-redirect-url are all required".into(),
            );
        }
        let http = match &config.http_client {
            Some(client) => client.clone(),
            None => reqwest::Client::builder()
                .timeout(Duration::from_secs(15))
                // The default keeps every connection a burst of callbacks opened.
                .pool_max_idle_per_host(MAX_IDLE_PROVIDER_CONNECTIONS)
                // OIDC clients must not follow redirects: that would be an SSRF vector.
                .redirect(reqwest::redirect::Policy::none())
                .build()
                .map_err(|e| format!("failed to build OIDC client: {e}"))?,
        };
        let issuer = IssuerUrl::new(config.issuer.clone())
            .map_err(|e| format!("invalid oidc-issuer: {e}"))?;
        let check = |name: &str, url: &url::Url| match &config.endpoint_check {
            Some(allows) => {
                allows(url).map_err(|reason| format!("OIDC {name} {url} refused: {reason}"))
            }
            None => Ok(()),
        };
        // An issuer this cannot be built from fails discovery itself.
        let document = issuer.join(".well-known/openid-configuration").ok();
        let client_ref = http.clone();
        // The library's error hides why a request failed, so a refusal is kept here.
        let refused = OnceLock::new();
        let document_fetched = AtomicBool::new(false);
        let metadata = ProviderMetadata::discover_async(
            issuer.clone(),
            &|request: openidconnect::HttpRequest| {
                let client = client_ref.clone();
                // Discovery fetches the keys itself, so whatever it requests after the
                // discovery document is checked before it is sent, that URL included.
                let url = url::Url::parse(&request.uri().to_string()).ok();
                let first_fetch = url.is_some()
                    && url == document
                    && !document_fetched.swap(true, Ordering::Relaxed);
                let checked = if config.endpoint_check.is_none() || first_fetch {
                    Ok(())
                } else {
                    let not_a_url = Err("OIDC jwks_uri is not a URL".to_owned());
                    url.map_or(not_a_url, |url| check("jwks_uri", &url))
                }
                .map_err(|reason| {
                    let _ = refused.set(reason.clone());
                    HttpError(reason)
                });
                async move {
                    checked?;
                    oidc_http(&client, request).await
                }
            },
        )
        .await
        .map_err(|e| match refused.get() {
            Some(reason) => reason.clone(),
            None => format!("failed to discover OIDC provider: {e}"),
        })?;
        let token = metadata.token_endpoint().map(|url| url.url());
        token.map_or(Ok(()), |url| check("token_endpoint", url))?;
        let userinfo = metadata.userinfo_endpoint().map(|url| url.url());
        userinfo.map_or(Ok(()), |url| check("userinfo_endpoint", url))?;
        let jwks_uri = metadata.jwks_uri().clone();
        // Discovery fetched these already, and it fails without them.
        let keys = metadata.jwks().clone();
        let userinfo_url = metadata
            .userinfo_endpoint()
            .map(|url| url.url().to_string());
        let logout_url = match &config.post_logout_redirect_url {
            None => None,
            Some(home) => {
                let endpoint = &metadata.additional_metadata().end_session_endpoint;
                if endpoint.is_null() {
                    return Err(
                        "oidc-logout-redirect is set, but the provider has no end_session_endpoint"
                            .into(),
                    );
                }
                // The browser is sent here, so it must not be a javascript: URL.
                let mut url = endpoint
                    .as_str()
                    .and_then(|url| url::Url::parse(url).ok())
                    .filter(|url| matches!(url.scheme(), "https" | "http"))
                    .ok_or_else(|| {
                        format!("OIDC end_session_endpoint {endpoint} is not an HTTP URL")
                    })?;
                if !id_token_may_go_to(&url, issuer.url(), token) {
                    return Err(format!(
                        "OIDC end_session_endpoint {endpoint} is not HTTPS, unlike the issuer or token endpoint"
                    ));
                }
                // Logout adds the session's id_token_hint to this.
                url.query_pairs_mut()
                    .append_pair("client_id", &config.client_id)
                    .append_pair("post_logout_redirect_uri", home);
                Some(url.into())
            }
        };
        // HTTP Basic is the spec's default; follow providers that only offer POST.
        let post_only = metadata
            .token_endpoint_auth_methods_supported()
            .is_some_and(|methods| {
                !methods.contains(&CoreClientAuthMethod::ClientSecretBasic)
                    && methods.contains(&CoreClientAuthMethod::ClientSecretPost)
            });
        let secret = (!config.client_secret.is_empty())
            .then(|| ClientSecret::new(config.client_secret.clone()));
        let client = CoreClient::from_provider_metadata(
            metadata,
            ClientId::new(config.client_id.clone()),
            secret,
        )
        .set_auth_type(if post_only {
            AuthType::RequestBody
        } else {
            AuthType::BasicAuth
        })
        .set_redirect_uri(
            RedirectUrl::new(config.redirect_url.clone())
                .map_err(|e| format!("invalid oidc-redirect-url: {e}"))?,
        );
        Ok(Self {
            client,
            http,
            issuer,
            jwks_uri,
            jwks: tokio::sync::Mutex::new(JwksCache::new(keys, Instant::now())),
            jwks_refetch_after: JWKS_REFETCH_AFTER,
            jwks_fresh_for: JWKS_FRESH_FOR,
            userinfo_url,
            logout_url,
            flow: CookieCodec::derive(&config.session_key, "yopass-oidc-flow"),
            exchanges: tokio::sync::Semaphore::new(MAX_PROVIDER_EXCHANGES),
            waiting: tokio::sync::Semaphore::new(MAX_WAITING_EXCHANGES),
            exchange_wait: EXCHANGE_WAIT,
        })
    }

    /// The provider's logout page, when logout should end the session there too.
    pub fn logout_url(&self) -> Option<&str> {
        self.logout_url.as_deref()
    }

    /// Overrides the minimum time between key fetches.
    pub fn with_jwks_refetch_after(mut self, interval: Duration) -> Self {
        self.jwks_refetch_after = interval;
        self
    }

    /// How long a callback waits for an exchange slot, shortened by tests.
    pub fn with_exchange_wait(mut self, wait: Duration) -> Self {
        self.exchange_wait = wait;
        self
    }

    /// How long keys are used before a refetch, shortened by tests.
    pub fn with_jwks_fresh_for(mut self, interval: Duration) -> Self {
        self.jwks_fresh_for = interval;
        self
    }

    /// The provider's signing keys, cached. `refetch` asks for a new copy because
    /// the cached keys did not verify a token, which is how a rotation shows up.
    /// The lock is held across the fetch so concurrent logins share one request.
    async fn signing_keys(&self, refetch: bool) -> Option<CoreJsonWebKeySet> {
        let mut cache = self.jwks.lock().await;
        let now = Instant::now();
        if !refetch && cache.is_fresh(now, self.jwks_fresh_for) {
            return Some(cache.keys.clone());
        }
        if cache.may_fetch(now, self.jwks_refetch_after) {
            cache.last_attempt = now;
            let http = self.http.clone();
            let fetched = CoreJsonWebKeySet::fetch_async(&self.jwks_uri, &move |request| {
                let client = http.clone();
                async move { oidc_http(&client, request).await }
            })
            .await;
            match fetched {
                Ok(keys) => {
                    cache.keys = keys.clone();
                    cache.fetched = now;
                    return Some(keys);
                }
                Err(_) => tracing::warn!("failed to fetch OIDC signing keys"),
            }
        }
        cache.usable(now)
    }

    /// Only asymmetric algorithms: HS256 and "none" could be forged with nothing
    /// more than the client secret, or nothing at all. Tokens issued in the future,
    /// beyond clock skew, are refused. Extra audiences are allowed; `complete`
    /// checks `azp` for them.
    fn id_token_verifier(&self, keys: CoreJsonWebKeySet) -> CoreIdTokenVerifier<'static> {
        CoreIdTokenVerifier::new_public_client(
            self.client.client_id().clone(),
            self.issuer.clone(),
            keys,
        )
        .set_allowed_algs([
            CoreJwsSigningAlgorithm::RsaSsaPkcs1V15Sha256,
            CoreJwsSigningAlgorithm::RsaSsaPkcs1V15Sha384,
            CoreJwsSigningAlgorithm::RsaSsaPkcs1V15Sha512,
            CoreJwsSigningAlgorithm::RsaSsaPssSha256,
            CoreJwsSigningAlgorithm::RsaSsaPssSha384,
            CoreJwsSigningAlgorithm::RsaSsaPssSha512,
            CoreJwsSigningAlgorithm::EcdsaP256Sha256,
            CoreJwsSigningAlgorithm::EcdsaP384Sha384,
            CoreJwsSigningAlgorithm::EdDsa,
        ])
        // Zitadel and others add their own IDs (e.g. a project) to `aud`. The client
        // ID must still be there; `azp` is checked in `complete`.
        .set_other_audience_verifier_fn(|_| true)
        .set_issue_time_verifier_fn(|iat| {
            let now = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map_or(0, |d| d.as_secs() as i64);
            // exp already bounds old tokens; this refuses ones issued in the future.
            if iat.timestamp() > now + ID_TOKEN_CLOCK_SKEW.as_secs() as i64 {
                Err(format!("ID token issued in the future: {iat}"))
            } else {
                Ok(())
            }
        })
    }

    fn begin(&self) -> Option<(String, String)> {
        let (challenge, verifier) = PkceCodeChallenge::new_random_sha256();
        let (url, state, nonce) = self
            .client
            .authorize_url(
                CoreAuthenticationFlow::AuthorizationCode,
                CsrfToken::new_random,
                Nonce::new_random,
            )
            .add_scope(Scope::new("email".into()))
            .add_scope(Scope::new("profile".into()))
            .set_pkce_challenge(challenge)
            .url();
        let sealed = self.flow.seal(
            FLOW_COOKIE,
            &FlowState {
                state: state.secret().clone(),
                nonce: nonce.secret().clone(),
                pkce: verifier.secret().clone(),
            },
            FLOW_MAX_AGE,
        )?;
        Some((url.to_string(), sealed))
    }

    /// Exchanges the code, verifies the ID token and returns the userinfo claims.
    async fn complete(&self, flow: FlowState, code: String) -> Result<UserInfo, CallbackError> {
        // The permit covers every provider request below: token, key refetch, userinfo.
        let waiting = self
            .waiting
            .try_acquire()
            .map_err(|_| CallbackError::Busy)?;
        let Ok(Ok(_permit)) =
            tokio::time::timeout(self.exchange_wait, self.exchanges.acquire()).await
        else {
            return Err(CallbackError::Busy);
        };
        drop(waiting);
        let http = self.http.clone();
        let exchange = move |request| {
            let client = http.clone();
            async move { oidc_http(&client, request).await }
        };
        let tokens = self
            .client
            .exchange_code(AuthorizationCode::new(code))
            .map_err(|_| CallbackError::Rejected("token endpoint unavailable"))?
            .set_pkce_verifier(PkceCodeVerifier::new(flow.pkce))
            .request_async(&exchange)
            .await
            .map_err(|_| CallbackError::Rejected("code exchange failed"))?;
        let id_token = tokens
            .id_token()
            .ok_or(CallbackError::Rejected("missing ID token"))?;
        let keys = self
            .signing_keys(false)
            .await
            .ok_or(CallbackError::Rejected("signing keys unavailable"))?;
        let nonce = Nonce::new(flow.nonce);
        let claims = match id_token.claims(&self.id_token_verifier(keys), &nonce) {
            Err(ClaimsVerificationError::SignatureVerification(_)) => {
                let keys = self
                    .signing_keys(true)
                    .await
                    .ok_or(CallbackError::Rejected("signing keys unavailable"))?;
                id_token.claims(&self.id_token_verifier(keys), &nonce)
            }
            other => other,
        }
        .map_err(|_| CallbackError::Rejected("invalid ID token"))?;
        // A token for another client that lists us as an extra audience is not ours.
        // Several audiences need `azp` to say which one it was issued to, as in Go.
        let issued_to_us = match claims.authorized_party() {
            Some(azp) => azp.as_str() == self.client.client_id().as_str(),
            None => claims.audiences().len() == 1,
        };
        if !issued_to_us {
            return Err(CallbackError::Rejected("ID token issued to another client"));
        }
        let subject = claims.subject().to_string();
        let mut info = self.userinfo(tokens.access_token()).await?;
        // The spec requires this: userinfo for another subject must not be used.
        if !info.sub.is_empty() && info.sub != subject {
            return Err(CallbackError::Rejected("userinfo subject mismatch"));
        }
        info.raw_id_token = id_token.to_string();
        info.id_token = id_token_payload(&info.raw_id_token);
        Ok(info)
    }

    async fn userinfo(&self, access_token: &AccessToken) -> Result<UserInfo, CallbackError> {
        let url = self
            .userinfo_url
            .as_ref()
            .ok_or(CallbackError::Rejected("provider has no userinfo endpoint"))?;
        let response = self
            .http
            .get(url)
            .bearer_auth(access_token.secret())
            .send()
            .await
            .map_err(|_| CallbackError::Rejected("userinfo request failed"))?;
        if !response.status().is_success() {
            return Err(CallbackError::Rejected("userinfo request failed"));
        }
        let body = read_limited(response)
            .await
            .map_err(|_| CallbackError::Rejected("userinfo request failed"))?;
        serde_json::from_slice(&body)
            .map_err(|_| CallbackError::Rejected("invalid userinfo response"))
    }
}

/// Starts a browser login. New logins need a valid license; existing sessions are
/// unaffected so authenticated users are not locked out when a license expires.
pub async fn login(State(app): State<Arc<App>>, parts: Parts) -> Response {
    if !app.license.currently_valid() {
        return found(&format!("{}?login_error=license_expired", app.home_url()));
    }
    let Some(oidc) = &app.oidc else {
        return json_error(StatusCode::NOT_FOUND, "not found");
    };
    let Some((url, sealed)) = oidc.begin() else {
        return json_error(StatusCode::INTERNAL_SERVER_ERROR, "Failed to start login");
    };
    let (_, secure) = app.cookie_flags(&parts.headers, &parts.extensions, &request_host(&parts));
    let mut response = found(&url);
    // Lax is required: the provider's redirect back is a cross-site navigation.
    set_cookie(
        &mut response,
        flow_cookie_name(secure),
        sealed,
        SameSite::Lax,
        secure,
        FLOW_MAX_AGE,
    );
    response
}

#[derive(Deserialize)]
pub struct CallbackParams {
    code: Option<String>,
    state: Option<String>,
}

/// Handles the provider's redirect. Only query parameters are read, so a request
/// body cannot make this endpoint buffer or spool anything.
pub async fn callback(
    State(app): State<Arc<App>>,
    query: Result<Query<CallbackParams>, QueryRejection>,
    parts: Parts,
) -> Response {
    let mut audit = auditor(&app, &parts, "auth.callback_failed", None);
    let reject = |audit: &Auditor| {
        audit.denied("OIDC callback rejected before userinfo");
        json_error(StatusCode::UNAUTHORIZED, "Invalid OIDC response")
    };
    let (Some(oidc), Ok(Query(params))) = (&app.oidc, query) else {
        return reject(&audit);
    };
    let (same_site, secure) =
        app.cookie_flags(&parts.headers, &parts.extensions, &request_host(&parts));
    let flow: Option<FlowState> = cookie_value(&parts.headers, flow_cookie_name(secure))
        .and_then(|value| oidc.flow.open(FLOW_COOKIE, &value));
    let (Some(flow), Some(code), Some(state)) = (flow, params.code, params.state) else {
        return reject(&audit);
    };
    if !constant_time_digest_eq(flow.state.as_bytes(), state.as_bytes()) {
        return reject(&audit);
    }
    let info = match oidc.complete(flow, code).await {
        Ok(info) => info,
        Err(CallbackError::Rejected(reason)) => {
            tracing::info!(reason, "OIDC callback rejected");
            return reject(&audit);
        }
        Err(CallbackError::Busy) => {
            tracing::info!("OIDC callback refused: too many logins in progress");
            audit.failure("too many logins in progress");
            return json_error(
                StatusCode::SERVICE_UNAVAILABLE,
                "Too many logins in progress, try again",
            );
        }
    };
    if info.sub.is_empty() {
        tracing::error!("OIDC userinfo missing subject claim");
        audit.failure("missing subject claim");
        return json_error(StatusCode::UNAUTHORIZED, "Invalid OIDC response");
    }
    audit.set_user(&info.email, &info.sub);
    let claim = &app.settings.verified_email_claim;
    let email_verified = info.email_verified
        || (!claim.is_empty() && claim_verifies_email(&info.id_token, claim, &info.email));
    if !app.settings.allow_unverified_email && !email_verified {
        tracing::info!("login rejected: email not verified by OIDC provider");
        audit.denied("email not verified");
        return (
            StatusCode::FORBIDDEN,
            "Login not permitted: your email is not verified by provider.",
        )
            .into_response();
    }
    if !app.email_allowed(&info.email) {
        tracing::info!("login rejected: email domain not permitted");
        audit.denied("email domain not permitted");
        return (
            StatusCode::FORBIDDEN,
            "Login not permitted: your email domain is not allowed on this server.",
        )
            .into_response();
    }
    // shortcut: an ID token too big for a cookie is not kept, so logout goes
    // without id_token_hint; store it server-side if a provider needs both.
    let id_token = Some(info.raw_id_token)
        .filter(|token| app.logout_url().is_some() && token.len() <= MAX_ID_TOKEN_COOKIE);
    let session = Session {
        id: random_hex(),
        sub: info.sub,
        email: info.email,
        name: info.name,
        email_verified,
        api_token: false,
        email_code: false,
    };
    let sealed = app
        .sessions
        .as_ref()
        .and_then(|codec| codec.seal(SESSION_COOKIE, &session, SESSION_MAX_AGE));
    let Some(sealed) = sealed else {
        tracing::error!("failed to set session cookie");
        audit.failure("failed to create session");
        return json_error(
            StatusCode::INTERNAL_SERVER_ERROR,
            "Failed to create session",
        );
    };
    // The new cookie overwrites the old session's, so logout could never revoke it.
    if let Some(old) = app.cookie_session(&parts).await {
        app.revoke_session(&old.id).await;
    }
    audit
        .with_event("auth.callback_success")
        .success(Fields::default());
    let mut response = found(&app.home_url());
    set_cookie(
        &mut response,
        session_cookie_name(secure),
        sealed,
        same_site,
        secure,
        SESSION_MAX_AGE,
    );
    // An earlier login's ID token must not become this session's hint.
    let stale = cookie_value(&parts.headers, id_token_cookie_name(secure)).map(|_| String::new());
    let max_age = id_token.as_ref().map_or(0, |_| SESSION_MAX_AGE);
    if let Some(id_token) = id_token.or(stale) {
        let name = id_token_cookie_name(secure);
        set_cookie(&mut response, name, id_token, same_site, secure, max_age);
    }
    set_cookie(
        &mut response,
        flow_cookie_name(secure),
        String::new(),
        SameSite::Lax,
        secure,
        0,
    );
    response
}

/// Clears and revokes the session, then redirects home. With
/// `--oidc-logout-redirect` it answers with the provider's logout page as JSON
/// instead: the frontend signs out with `fetch`, which cannot read a redirect.
pub async fn logout(State(app): State<Arc<App>>, parts: Parts) -> Response {
    let ip = client_ip(&app, &parts.headers, &parts.extensions);
    // Split-origin requests are checked by the CORS middleware; SameSite alone
    // does not protect logout.
    if app.settings.frontend_url.is_empty() {
        let site = parts
            .headers
            .get("sec-fetch-site")
            .and_then(|v| v.to_str().ok());
        if !matches!(site, None | Some("same-origin" | "none")) {
            Auditor::new(app.audit(), "auth.logout", ip, None).denied("cross-origin request");
            return (StatusCode::FORBIDDEN, "origin not allowed").into_response();
        }
    }
    let session = app.cookie_session(&parts).await;
    if let Some(session) = &session {
        app.revoke_session(&session.id).await;
    }
    Auditor::new(app.audit(), "auth.logout", ip, session.as_ref()).success(Fields::default());
    let (same_site, secure) =
        app.cookie_flags(&parts.headers, &parts.extensions, &request_host(&parts));
    let mut response = match app.logout_url().and_then(|url| url::Url::parse(url).ok()) {
        Some(mut url) => {
            // Some providers refuse post_logout_redirect_uri without the hint. Only
            // the signed-in user's own token goes, never one left from another login.
            let id_token =
                cookie_value(&parts.headers, id_token_cookie_name(secure)).filter(|token| {
                    session.as_ref().is_some_and(|session| {
                        !session.sub.is_empty() && id_token_payload(token)["sub"] == *session.sub
                    })
                });
            if let Some(id_token) = id_token {
                url.query_pairs_mut()
                    .append_pair("id_token_hint", &id_token);
            }
            no_store(json_ok(&serde_json::json!({ "logout_url": url.as_str() })))
        }
        None => {
            // 303 so the browser follows up with GET instead of re-POSTing.
            let mut response = found(&app.home_url());
            *response.status_mut() = StatusCode::SEE_OTHER;
            response
        }
    };
    for name in [session_cookie_name(secure), id_token_cookie_name(secure)] {
        set_cookie(&mut response, name, String::new(), same_site, secure, 0);
    }
    response
}

/// The current user, or 401. The domain is re-validated on every request so a
/// removal from the allow-list applies without waiting for sessions to expire.
pub async fn me(State(app): State<Arc<App>>, parts: Parts) -> Response {
    let Some(mut session) = app.session(&parts).await else {
        return no_store(json_error(StatusCode::UNAUTHORIZED, "unauthorized"));
    };
    if !app.email_allowed(&session.email) {
        return no_store(json_error(
            StatusCode::FORBIDDEN,
            "email domain not permitted",
        ));
    }
    session.id.clear();
    no_store(json_ok(&session))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn cached_at(fetched: Instant) -> JwksCache {
        JwksCache::new(CoreJsonWebKeySet::new(Vec::new()), fetched)
    }

    #[test]
    fn signing_key_cache_ages_in_stages() {
        let start = Instant::now();
        let cache = cached_at(start);
        // Fresh keys are served without a fetch.
        assert!(cache.is_fresh(
            start + JWKS_FRESH_FOR - Duration::from_secs(1),
            JWKS_FRESH_FOR
        ));
        assert!(!cache.is_fresh(start + JWKS_FRESH_FOR, JWKS_FRESH_FOR));
        // Past that they are only a fallback for a failed refetch, then not at all.
        assert!(
            cache
                .usable(start + JWKS_USABLE_FOR - Duration::from_secs(1))
                .is_some()
        );
        assert!(cache.usable(start + JWKS_USABLE_FOR).is_none());
    }

    #[test]
    fn signing_key_fetches_are_throttled() {
        let start = Instant::now();
        let cache = cached_at(start);
        assert!(!cache.may_fetch(start + Duration::from_secs(1), JWKS_REFETCH_AFTER));
        assert!(cache.may_fetch(start + JWKS_REFETCH_AFTER, JWKS_REFETCH_AFTER));
    }

    #[test]
    fn api_token_parsing() {
        let good = vec!["ci:0123456789abcdef".to_string()];
        assert_eq!(parse_api_tokens(&good).unwrap()[0].name, "ci");
        for bad in [":secretsecretsecret", "ci:", "nocolon", "ci:short"] {
            let error = parse_api_tokens(&[bad.to_string()]).err().unwrap();
            assert!(
                !error.contains("secretsecret") && !error.contains("short"),
                "{error}"
            );
        }
        let dup = vec![
            "a:0123456789abcdef".to_string(),
            "a:fedcba9876543210".to_string(),
        ];
        assert!(parse_api_tokens(&dup).is_err());
    }

    #[test]
    fn bearer_parsing() {
        let headers = |value: &str| {
            let mut map = HeaderMap::new();
            map.insert(AUTHORIZATION, value.parse().unwrap());
            map
        };
        assert_eq!(bearer_token(&headers("Bearer abc")), Some("abc"));
        assert_eq!(bearer_token(&headers("bearer abc ")), Some("abc"));
        assert_eq!(bearer_token(&headers("Basic abc")), None);
        assert_eq!(bearer_token(&headers("Bearer ")), None);
        assert_eq!(bearer_token(&HeaderMap::new()), None);
    }

    #[test]
    fn cookie_parsing_survives_non_ascii_neighbours() {
        for line in [
            &b"menu=caf\xc3\xa9; s=1"[..],
            b"s=1; menu=caf\xe9",
            b"a=\xff; s=1; b=\xc3",
            // A non-ASCII cookie of the same name is skipped for the next one.
            b"s=\xc3\xa9; s=1",
        ] {
            let mut headers = HeaderMap::new();
            headers.insert(COOKIE, HeaderValue::from_bytes(line).unwrap());
            assert_eq!(cookie_value(&headers, "s").as_deref(), Some("1"));
            assert_eq!(cookie_value(&headers, "menu"), None);
        }
    }

    #[test]
    fn sealed_cookies_round_trip_and_resist_tampering() {
        let codec = CookieCodec::from_key([7; 32]);
        let sealed = codec.seal("a", &json!({"x": 1}), 60).unwrap();
        assert_eq!(
            codec.open::<serde_json::Value>("a", &sealed),
            Some(json!({"x": 1}))
        );
        // Bound to the cookie name, the key and the content.
        assert_eq!(codec.open::<serde_json::Value>("b", &sealed), None);
        assert_eq!(
            CookieCodec::from_key([8; 32]).open::<serde_json::Value>("a", &sealed),
            None
        );
        let mut raw = URL_SAFE_NO_PAD.decode(&sealed).unwrap();
        for index in [0, 12, raw.len() - 1] {
            raw[index] ^= 1;
            assert_eq!(
                codec.open::<serde_json::Value>("a", &URL_SAFE_NO_PAD.encode(&raw)),
                None
            );
            raw[index] ^= 1;
        }
        for garbage in ["", "abc", "!!!", "AAAA"] {
            assert_eq!(codec.open::<serde_json::Value>("a", garbage), None);
        }
    }

    #[test]
    fn sealed_cookies_expire() {
        let codec = CookieCodec::from_key([7; 32]);
        let sealed = codec.seal("a", &1, -1).unwrap();
        assert_eq!(codec.open::<i32>("a", &sealed), None);
    }

    #[test]
    fn nonces_differ_between_seals() {
        let codec = CookieCodec::from_key([7; 32]);
        assert_ne!(codec.seal("a", &1, 60), codec.seal("a", &1, 60));
    }

    #[test]
    fn key_derivation() {
        let master = "ab".repeat(64);
        let seal = |label| CookieCodec::derive(&master, label).key;
        assert_eq!(seal("x"), seal("x"));
        assert_ne!(seal("x"), seal("y"));
        // Invalid or empty keys fall back to random, never to something guessable.
        assert_ne!(
            CookieCodec::derive("", "x").key,
            CookieCodec::derive("", "x").key
        );
        assert_ne!(
            CookieCodec::derive("zz", "x").key,
            CookieCodec::derive("zz", "x").key
        );
    }

    #[test]
    fn origin_normalization() {
        assert_eq!(
            normalize_origin("https://EXAMPLE.com:443/path"),
            "https://example.com"
        );
        assert_eq!(
            normalize_origin("http://example.com:80"),
            "http://example.com"
        );
        assert_eq!(
            normalize_origin("http://example.com:8080"),
            "http://example.com:8080"
        );
        assert_eq!(normalize_origin("https://[::1]:443"), "https://[::1]");
        assert_eq!(normalize_origin("null"), "null");
        assert_eq!(normalize_host("https", "Example.com:443"), "example.com");
        assert_eq!(
            normalize_host("http", "example.com:8080"),
            "example.com:8080"
        );
        assert_eq!(normalize_host("ftp", "Example.com:21"), "example.com:21");
    }

    #[test]
    fn userinfo_accepts_string_booleans_without_trusting_other_values() {
        let parse = |json: &str| {
            serde_json::from_str::<UserInfo>(json)
                .unwrap()
                .email_verified
        };
        assert!(parse(r#"{"email_verified":true}"#));
        assert!(parse(r#"{"email_verified":"true"}"#));
        assert!(!parse(r#"{"email_verified":false}"#));
        assert!(!parse(r#"{"email_verified":"false"}"#));
        assert!(!parse(r#"{"email_verified":"yes"}"#));
        assert!(!parse(r#"{"email_verified":null}"#));
        assert!(!parse(r#"{}"#));
    }

    #[test]
    fn the_id_token_goes_over_plain_http_only_to_an_all_http_provider() {
        let url = |s: &str| url::Url::parse(s).unwrap();
        let (http, https) = (url("http://idp/x"), url("https://idp/x"));
        assert!(id_token_may_go_to(&https, &https, Some(&https)));
        assert!(id_token_may_go_to(&https, &http, None));
        assert!(id_token_may_go_to(&http, &http, Some(&http)));
        assert!(!id_token_may_go_to(&http, &https, Some(&http)));
        assert!(!id_token_may_go_to(&http, &http, Some(&https)));
        assert!(!id_token_may_go_to(&http, &http, None));
    }
}
