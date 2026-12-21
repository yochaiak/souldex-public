//! Confidential OAuth browser backend. Credentials and access tokens remain
//! in server memory. The existing gateway remains the resource server.
use crate::{auth::now_seconds, connector_transport::read_protected_file, identity::Principal};
use axum::http::{header, HeaderMap};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use oauth2::{
    basic::{BasicClient, BasicTokenType},
    AccessToken, AsyncHttpClient, AuthType, AuthUrl, AuthorizationCode, ClientId, ClientSecret,
    CsrfToken, EndpointNotSet, EndpointSet, HttpRequest, HttpResponse, PkceCodeChallenge,
    PkceCodeVerifier, RedirectUrl, Scope, TokenResponse, TokenUrl,
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    fmt,
    future::Future,
    path::{Path, PathBuf},
    pin::Pin,
    sync::{Mutex, MutexGuard},
    time::Duration,
};
use subtle::ConstantTimeEq;
use url::Url;

const MAX_PENDING: usize = 128;
const MAX_SESSIONS: usize = 256;
const LOGIN_SECONDS: u64 = 300;
const MAX_SESSION_SECONDS: u64 = 3600;
const TOKEN_RESPONSE_BYTES: usize = 64 * 1024;
const COOKIE_HEADER_BYTES: usize = 8192;
const CALLBACK_QUERY_BYTES: usize = 8192;
const CALLBACK_PATH: &str = "/auth/callback";
const WORKSPACE_PATH: &str = "/workspace";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BrowserError {
    Invalid,
    Unauthenticated,
    Denied,
    Unavailable,
}
impl fmt::Display for BrowserError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(match self {
            Self::Invalid => "invalid browser authentication request",
            Self::Unauthenticated => "browser authentication required",
            Self::Denied => "browser authorization denied",
            Self::Unavailable => "browser authentication unavailable",
        })
    }
}
impl std::error::Error for BrowserError {}
type Result<T> = std::result::Result<T, BrowserError>;

/// Loaded by the trusted service operator, never accepted from HTTP.
/// The secret is read separately from a private regular file.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct BrowserConfig {
    pub public_origin: String,
    pub issuer: String,
    pub authorization_endpoint: String,
    pub token_endpoint: String,
    pub client_id: String,
    pub client_secret_file: PathBuf,
    pub scopes: Vec<String>,
    #[serde(default)]
    pub ca_certificate_file: Option<PathBuf>,
    #[serde(default)]
    pub allow_loopback_http: bool,
}

fn clock() -> Result<u64> {
    now_seconds().map_err(|_| BrowserError::Unavailable)
}

fn endpoint(raw: &str, test_mode: bool) -> Result<Url> {
    if raw.len() > 2048 || raw.chars().any(|c| c.is_control() || c.is_whitespace()) {
        return Err(BrowserError::Invalid);
    }
    let url = Url::parse(raw).map_err(|_| BrowserError::Invalid)?;
    if url.host_str().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return Err(BrowserError::Invalid);
    }
    // HTTP is available only to a separately opted-in numeric loopback
    // test deployment. No DNS hostname or mixed production/test endpoint.
    if test_mode {
        if url.scheme() != "http" || url.host_str() != Some("127.0.0.1") || url.port().is_none() {
            return Err(BrowserError::Invalid);
        }
    } else if url.scheme() != "https" {
        return Err(BrowserError::Invalid);
    }
    Ok(url)
}

fn private_file(path: &Path, max: u64, secret: bool) -> Result<Vec<u8>> {
    read_protected_file(path, max, secret).map_err(|_| BrowserError::Invalid)
}

fn client_secret(path: &Path) -> Result<ClientSecret> {
    let bytes = private_file(path, 4097, true)?;
    let mut secret = String::from_utf8(bytes).map_err(|_| BrowserError::Invalid)?;
    // Permit a single trailing LF in an operator-created secret file.
    if secret.ends_with('\n') {
        secret.pop();
    }
    if secret.is_empty() || secret.len() > 4096 || secret.chars().any(char::is_control) {
        return Err(BrowserError::Invalid);
    }
    Ok(ClientSecret::new(secret))
}

fn scope_token(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 128
        && value
            .bytes()
            .all(|byte| matches!(byte, 0x21 | 0x23..=0x5b | 0x5d..=0x7e))
}

fn random_secret() -> Result<String> {
    let mut bytes = [0u8; 32];
    getrandom::fill(&mut bytes).map_err(|_| BrowserError::Unavailable)?;
    Ok(URL_SAFE_NO_PAD.encode(bytes))
}
fn secret_format(value: &str) -> bool {
    value.len() == 43
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
}
fn secret_hash(secret: &str) -> [u8; 32] {
    Sha256::digest(secret.as_bytes()).into()
}

fn unique_header<'a>(headers: &'a HeaderMap, name: &str) -> Result<Option<&'a str>> {
    let mut values = headers.get_all(name).iter();
    let first = values.next();
    if values.next().is_some() {
        return Err(BrowserError::Invalid);
    }
    first
        .map(|value| value.to_str().map_err(|_| BrowserError::Invalid))
        .transpose()
}

fn cookie_value(headers: &HeaderMap, name: &str) -> Result<Option<String>> {
    let mut answer = None;
    let mut total = 0usize;
    for value in headers.get_all(header::COOKIE).iter() {
        let value = value.to_str().map_err(|_| BrowserError::Invalid)?;
        total = total
            .checked_add(value.len())
            .ok_or(BrowserError::Invalid)?;
        if total > COOKIE_HEADER_BYTES {
            return Err(BrowserError::Invalid);
        }
        for part in value.split(';') {
            if let Some((key, value)) = part.trim().split_once('=') {
                if key == name {
                    if answer.is_some() || !secret_format(value) {
                        return Err(BrowserError::Invalid);
                    }
                    answer = Some(value.to_owned());
                }
            }
        }
    }
    Ok(answer)
}

struct Pending {
    state_hash: [u8; 32],
    verifier: PkceCodeVerifier,
    valid_until: u64,
}

struct Session {
    access_token: AccessToken,
    principal: Principal,
    csrf_token: String,
    valid_until: u64,
}

#[derive(Default)]
struct SessionStore {
    pending: HashMap<[u8; 32], Pending>,
    sessions: HashMap<[u8; 32], Session>,
}
impl SessionStore {
    fn expire(&mut self, now: u64) {
        self.pending.retain(|_, pending| pending.valid_until > now);
        self.sessions.retain(|_, session| session.valid_until > now && session.principal.expires_at() > now);
    }
}

type ConfidentialClient =
    BasicClient<EndpointSet, EndpointNotSet, EndpointNotSet, EndpointNotSet, EndpointSet>;

/// A bounded OAuth token exchange transport. The only outbound destination
/// is the exact admin-configured token endpoint, regardless of provider
/// response or caller-controlled query data.
struct ExchangeTransport {
    client: reqwest::Client,
    endpoint: Url,
}
impl<'a> AsyncHttpClient<'a> for ExchangeTransport {
    type Error = BrowserError;
    type Future = Pin<Box<dyn Future<Output = Result<HttpResponse>> + Send + 'a>>;

    fn call(&'a self, request: HttpRequest) -> Self::Future {
        Box::pin(async move {
            if request.method() != reqwest::Method::POST || request.uri() != self.endpoint.as_str()
            {
                return Err(BrowserError::Denied);
            }
            let request =
                reqwest::Request::try_from(request).map_err(|_| BrowserError::Unavailable)?;
            let mut response = self
                .client
                .execute(request)
                .await
                .map_err(|_| BrowserError::Unavailable)?;
            if response.url() != &self.endpoint
                || response.status().is_redirection()
                || response
                    .content_length()
                    .is_some_and(|length| length > TOKEN_RESPONSE_BYTES as u64)
            {
                return Err(BrowserError::Denied);
            }
            let status = response.status();
            let headers = response.headers().clone();
            let mut bytes = Vec::new();
            while let Some(chunk) = response
                .chunk()
                .await
                .map_err(|_| BrowserError::Unavailable)?
            {
                if bytes.len().saturating_add(chunk.len()) > TOKEN_RESPONSE_BYTES {
                    return Err(BrowserError::Denied);
                }
                bytes.extend_from_slice(&chunk);
            }
            let mut result = HttpResponse::new(bytes);
            *result.status_mut() = status;
            *result.headers_mut() = headers;
            Ok(result)
        })
    }
}

/// Only these fields may be sent to browser JavaScript. In particular the
/// opaque cookie identifier and signed bearer token are not JSON fields.
#[derive(Serialize)]
pub struct SessionInfo {
    pub authenticated: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub actor: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub csrf_token: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub valid_until: Option<u64>,
}
impl SessionInfo {
    fn anonymous() -> Self {
        Self {
            authenticated: false,
            actor: None,
            csrf_token: None,
            valid_until: None,
        }
    }
}

/// The HTTP integration installs these cookies and emits a redirect. No
/// generic serialization is provided for OAuth state or session cookies.
pub struct LoginStart {
    pub redirect: String,
    pub set_cookie: String,
}
pub struct LoginFinish {
    pub redirect: &'static str,
    pub session_cookie: String,
    pub clear_pending_cookie: String,
}
pub struct Logout {
    pub clear_session_cookie: String,
    pub clear_pending_cookie: String,
}

struct CallbackQuery {
    state: String,
    code: Option<String>,
    error: bool,
    issuer: Option<String>,
}
impl CallbackQuery {
    fn parse(raw: &str) -> Result<Self> {
        if raw.len() > CALLBACK_QUERY_BYTES {
            return Err(BrowserError::Invalid);
        }
        let mut state = None;
        let mut code = None;
        let mut error = None;
        let mut issuer = None;
        for (key, value) in url::form_urlencoded::parse(raw.as_bytes()) {
            let target = match key.as_ref() {
                "state" => &mut state,
                "code" => &mut code,
                "error" => &mut error,
                "iss" => &mut issuer,
                _ => continue,
            };
            if target.is_some()
                || value.is_empty()
                || value.len() > 4096
                || value.chars().any(char::is_control)
            {
                return Err(BrowserError::Invalid);
            }
            *target = Some(value.into_owned());
        }
        let state = state
            .filter(|value| secret_format(value))
            .ok_or(BrowserError::Denied)?;
        if code.is_some() == error.is_some() {
            return Err(BrowserError::Invalid);
        }
        Ok(Self {
            state,
            code,
            error: error.is_some(),
            issuer,
        })
    }
}

/// In-memory browser session state for one configured deployment. Sessions
/// deliberately terminate on gateway restart or once the signed token or
/// signing-key snapshot expires. Refresh tokens are never retained.
pub struct BrowserAuth {
    client: ConfidentialClient,
    client_id: String,
    scopes: Vec<String>,
    issuer: String,
    origin: String,
    host: String,
    authorization_origin: String,
    secure: bool,
    transport: ExchangeTransport,
    state: Mutex<SessionStore>,
}

impl BrowserAuth {
    pub fn new(config: BrowserConfig) -> Result<Self> {
        let public = endpoint(&config.public_origin, config.allow_loopback_http)?;
        if public.path() != "/" {
            return Err(BrowserError::Invalid);
        }
        let origin = public.origin().ascii_serialization();
        if config.public_origin != origin {
            return Err(BrowserError::Invalid);
        }
        let host = origin
            .split_once("://")
            .ok_or(BrowserError::Invalid)?
            .1
            .to_owned();
        endpoint(&config.issuer, false)?;
        let authorization = endpoint(&config.authorization_endpoint, config.allow_loopback_http)?;
        let token = endpoint(&config.token_endpoint, config.allow_loopback_http)?;
        let authorization_origin = authorization.origin().ascii_serialization();
        if authorization == token
            || config.client_id.is_empty()
            || config.client_id.len() > 512
            || config.client_id.chars().any(char::is_control)
            || !(1..=16).contains(&config.scopes.len())
            || config
                .scopes
                .iter()
                .any(|scope| !scope_token(scope) || scope == "offline_access")
        {
            return Err(BrowserError::Invalid);
        }
        let mut unique = config.scopes.clone();
        unique.sort_unstable();
        unique.dedup();
        if unique.len() != config.scopes.len() {
            return Err(BrowserError::Invalid);
        }
        let secret = client_secret(&config.client_secret_file)?;
        let redirect = public
            .join(CALLBACK_PATH)
            .map_err(|_| BrowserError::Invalid)?;
        let oauth = BasicClient::new(ClientId::new(config.client_id.clone()))
            .set_client_secret(secret)
            .set_auth_type(AuthType::BasicAuth)
            .set_auth_uri(AuthUrl::new(authorization.into()).map_err(|_| BrowserError::Invalid)?)
            .set_token_uri(TokenUrl::new(token.as_str().into()).map_err(|_| BrowserError::Invalid)?)
            .set_redirect_uri(
                RedirectUrl::new(redirect.into()).map_err(|_| BrowserError::Invalid)?,
            );
        let secure = !config.allow_loopback_http;
        let mut http = reqwest::ClientBuilder::new()
            .redirect(reqwest::redirect::Policy::none())
            .retry(reqwest::retry::never())
            .no_proxy()
            .https_only(secure)
            .connect_timeout(Duration::from_secs(5))
            .timeout(Duration::from_secs(15));
        if let Some(ca) = config.ca_certificate_file {
            if !secure {
                return Err(BrowserError::Invalid);
            }
            let bytes = private_file(&ca, 128 * 1024, false)?;
            let certificate =
                reqwest::Certificate::from_pem(&bytes).map_err(|_| BrowserError::Invalid)?;
            http = http
                .tls_built_in_root_certs(false)
                .add_root_certificate(certificate);
        }
        Ok(Self {
            client: oauth,
            client_id: config.client_id,
            scopes: config.scopes,
            issuer: config.issuer,
            origin,
            host,
            authorization_origin,
            secure,
            transport: ExchangeTransport {
                client: http.build().map_err(|_| BrowserError::Unavailable)?,
                endpoint: token,
            },
            state: Mutex::new(SessionStore::default()),
        })
    }

    fn state(&self) -> Result<MutexGuard<'_, SessionStore>> {
        self.state.lock().map_err(|_| BrowserError::Unavailable)
    }

    fn pending_name(&self) -> &'static str {
        if self.secure {
            "__Host-souldex-login"
        } else {
            "souldex-login"
        }
    }
    fn session_name(&self) -> &'static str {
        if self.secure {
            "__Host-souldex-browser"
        } else {
            "souldex-browser"
        }
    }
    fn cookie(&self, name: &str, value: &str, seconds: u64, same_site: &str) -> String {
        let secure = if self.secure { "; Secure" } else { "" };
        format!("{name}={value}; Path=/; HttpOnly; SameSite={same_site}; Max-Age={seconds}{secure}")
    }
    fn clear_pending(&self) -> String {
        self.cookie(self.pending_name(), "", 0, "Lax")
    }
    fn clear_session(&self) -> String {
        self.cookie(self.session_name(), "", 0, "Strict")
    }

    fn check_host(&self, headers: &HeaderMap) -> Result<()> {
        if unique_header(headers, "host")? != Some(self.host.as_str()) {
            return Err(BrowserError::Denied);
        }
        // A browser route never switches identity based on an Authorization
        // header supplied by JavaScript.
        if headers.contains_key(header::AUTHORIZATION) {
            return Err(BrowserError::Denied);
        }
        Ok(())
    }

    /// The static application shell may be reached by top-level navigation,
    /// including an identity provider redirect. It still uses the exact
    /// configured host and does not accept browser-supplied bearer headers.
    pub fn page_access(&self, headers: &HeaderMap) -> Result<()> {
        self.check_host(headers)
    }

    /// Approved authorization origin for the shell's fixed CSP form-action.
    pub fn authorization_origin(&self) -> &str {
        &self.authorization_origin
    }

    fn same_origin(&self, headers: &HeaderMap, required: bool) -> Result<()> {
        self.check_host(headers)?;
        match unique_header(headers, "origin")? {
            Some(origin) if origin == self.origin => {}
            None if !required => {}
            _ => return Err(BrowserError::Denied),
        }
        if unique_header(headers, "sec-fetch-site")?.is_some_and(|site| site != "same-origin") {
            return Err(BrowserError::Denied);
        }
        Ok(())
    }

    /// Public to the HTTP layer for every browser-only endpoint that accepts
    /// state-changing requests. The session cookie itself is not CSRF proof.
    pub fn start_login(&self, headers: &HeaderMap) -> Result<LoginStart> {
        self.same_origin(headers, true)?;
        let pending_id = random_secret()?;
        let state = random_secret()?;
        let verifier = PkceCodeVerifier::new(random_secret()?);
        let challenge = PkceCodeChallenge::from_code_verifier_sha256(&verifier);
        let (redirect, _) = self
            .client
            .authorize_url(|| CsrfToken::new(state.clone()))
            .add_scopes(self.scopes.iter().cloned().map(Scope::new))
            .set_pkce_challenge(challenge)
            .url();
        let now = clock()?;
        let previous_pending = cookie_value(headers, self.pending_name())?;
        let previous_session = cookie_value(headers, self.session_name())?;
        let mut store = self.state()?;
        store.expire(now);
        if let Some(id) = previous_pending {
            store.pending.remove(&secret_hash(&id));
        }
        let key = secret_hash(&pending_id);
        if store.pending.len() >= MAX_PENDING || store.pending.contains_key(&key) {
            return Err(BrowserError::Unavailable);
        }
        if let Some(id) = previous_session {
            store.sessions.remove(&secret_hash(&id));
        }
        store.pending.insert(
            key,
            Pending {
                state_hash: secret_hash(&state),
                verifier,
                valid_until: now
                    .checked_add(LOGIN_SECONDS)
                    .ok_or(BrowserError::Unavailable)?,
            },
        );
        Ok(LoginStart {
            redirect: redirect.into(),
            set_cookie: self.cookie(self.pending_name(), &pending_id, LOGIN_SECONDS, "Lax"),
        })
    }

    /// Verify and atomically consume the pending browser-bound state before
    /// doing the one token exchange. The supplied verifier must implement
    /// the resource server's signed RFC 9068 and exact client-ID checks.
    pub async fn finish_login(
        &self,
        headers: &HeaderMap,
        raw_query: &str,
        verify: impl FnOnce(&str, &str) -> crate::auth::Result<Principal>,
    ) -> Result<LoginFinish> {
        self.check_host(headers)?;
        let query = CallbackQuery::parse(raw_query)?;
        if query
            .issuer
            .as_deref()
            .is_some_and(|issuer| issuer != self.issuer)
        {
            return Err(BrowserError::Denied);
        }
        let pending_id = cookie_value(headers, self.pending_name())?.ok_or(BrowserError::Denied)?;
        let key = secret_hash(&pending_id);
        let pending = {
            let mut store = self.state()?;
            store.expire(clock()?);
            let saved = store.pending.get(&key).ok_or(BrowserError::Denied)?;
            if !bool::from(saved.state_hash.ct_eq(&secret_hash(&query.state))) {
                return Err(BrowserError::Denied);
            }
            store.pending.remove(&key).ok_or(BrowserError::Denied)?
        };
        if query.error {
            return Err(BrowserError::Denied);
        }
        let code = query.code.ok_or(BrowserError::Invalid)?;
        let token = self
            .client
            .exchange_code(AuthorizationCode::new(code))
            .set_pkce_verifier(pending.verifier)
            .request_async(&self.transport)
            .await
            .map_err(|error| match error {
                oauth2::RequestTokenError::Request(BrowserError::Unavailable) => {
                    BrowserError::Unavailable
                }
                _ => BrowserError::Denied,
            })?;
        if token.token_type() != &BasicTokenType::Bearer {
            return Err(BrowserError::Denied);
        }
        let access_token = token.access_token().clone();
        let principal =
            verify(access_token.secret(), &self.client_id).map_err(|_| BrowserError::Denied)?;
        let now = clock()?;
        if now >= pending.valid_until {
            return Err(BrowserError::Denied);
        }
        let maximum = now
            .checked_add(MAX_SESSION_SECONDS)
            .ok_or(BrowserError::Unavailable)?;
        let token_deadline = token
            .expires_in()
            .map(|duration| now.saturating_add(duration.as_secs()))
            .unwrap_or(maximum);
        let valid_until = principal.authorization_ceiling().min(maximum).min(token_deadline);
        if valid_until.min(principal.expires_at()) <= now {
            return Err(BrowserError::Denied);
        }
        let id = random_secret()?;
        let csrf_token = random_secret()?;
        let mut store = self.state()?;
        store.expire(now);
        let key = secret_hash(&id);
        if store.sessions.len() >= MAX_SESSIONS || store.sessions.contains_key(&key) {
            return Err(BrowserError::Unavailable);
        }
        store.sessions.insert(
            key,
            Session {
                access_token,
                principal,
                csrf_token,
                valid_until,
            },
        );
        Ok(LoginFinish {
            redirect: WORKSPACE_PATH,
            session_cookie: self.cookie(self.session_name(), &id, valid_until - now, "Strict"),
            clear_pending_cookie: self.clear_pending(),
        })
    }

    /// A same-origin GET can obtain a CSRF token and opaque actor identity.
    /// A missing or expired cookie simply describes an anonymous browser.
    pub fn session_info(&self, headers: &HeaderMap) -> Result<SessionInfo> {
        self.same_origin(headers, false)?;
        let Some(id) = cookie_value(headers, self.session_name())? else {
            return Ok(SessionInfo::anonymous());
        };
        let mut store = self.state()?;
        store.expire(clock()?);
        let Some(session) = store.sessions.get(&secret_hash(&id)) else {
            return Ok(SessionInfo::anonymous());
        };
        Ok(SessionInfo {
            authenticated: true,
            actor: Some(session.principal.actor().into()),
            csrf_token: Some(session.csrf_token.clone()),
            valid_until: Some(session.valid_until.min(session.principal.expires_at())),
        })
    }

    fn session_key(&self, headers: &HeaderMap, store: &SessionStore) -> Result<[u8; 32]> {
        self.same_origin(headers, true)?;
        let id =
            cookie_value(headers, self.session_name())?.ok_or(BrowserError::Unauthenticated)?;
        let csrf = unique_header(headers, "x-souldex-csrf")?
            .filter(|value| secret_format(value))
            .ok_or(BrowserError::Denied)?;
        let key = secret_hash(&id);
        let session = store
            .sessions
            .get(&key)
            .ok_or(BrowserError::Unauthenticated)?;
        if !bool::from(secret_hash(&session.csrf_token).ct_eq(&secret_hash(csrf))) {
            return Err(BrowserError::Denied);
        }
        Ok(key)
    }

    /// The returned credential is available only to the server's typed
    /// gateway invocation. Each gateway call verifies the bearer anew.
    pub fn authorize_session(&self, headers: &HeaderMap) -> Result<AccessToken> {
        let mut store = self.state()?;
        store.expire(clock()?);
        let key = self.session_key(headers, &store)?;
        store
            .sessions
            .get(&key)
            .map(|session| session.access_token.clone())
            .ok_or(BrowserError::Unauthenticated)
    }

    pub fn logout(&self, headers: &HeaderMap) -> Result<Logout> {
        let mut store = self.state()?;
        store.expire(clock()?);
        let key = self.session_key(headers, &store)?;
        let pending = cookie_value(headers, self.pending_name())?;
        store
            .sessions
            .remove(&key)
            .ok_or(BrowserError::Unauthenticated)?;
        if let Some(id) = pending {
            store.pending.remove(&secret_hash(&id));
        }
        Ok(Logout {
            clear_session_cookie: self.clear_session(),
            clear_pending_cookie: self.clear_pending(),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::http::HeaderValue;
    use std::{
        io::{Read, Write},
        net::{TcpListener, TcpStream},
        os::unix::fs::{symlink, PermissionsExt},
    };

    const ORIGIN: &str = "http://127.0.0.1:42321";
    const HOST: &str = "127.0.0.1:42321";
    const ISSUER: &str = "https://issuer.example.invalid";

    fn config(dir: &Path, token_endpoint: &str) -> BrowserConfig {
        let secret = dir.join("secret");
        std::fs::write(&secret, b"fixture-secret\n").unwrap();
        std::fs::set_permissions(&secret, std::fs::Permissions::from_mode(0o600)).unwrap();
        BrowserConfig {
            public_origin: ORIGIN.into(),
            issuer: ISSUER.into(),
            authorization_endpoint: "http://127.0.0.1:42322/authorize".into(),
            token_endpoint: token_endpoint.into(),
            client_id: "fixture-client".into(),
            client_secret_file: secret,
            scopes: vec!["workspace".into()],
            ca_certificate_file: None,
            allow_loopback_http: true,
        }
    }

    fn local_config(dir: &Path) -> BrowserConfig {
        config(dir, "http://127.0.0.1:42322/token")
    }

    fn headers(origin: Option<&str>) -> HeaderMap {
        let mut headers = HeaderMap::new();
        headers.insert(header::HOST, HeaderValue::from_static(HOST));
        if let Some(origin) = origin {
            headers.insert(header::ORIGIN, HeaderValue::from_str(origin).unwrap());
        }
        headers
    }

    fn cookie_header(set_cookie: &str) -> HeaderValue {
        HeaderValue::from_str(set_cookie.split(';').next().unwrap()).unwrap()
    }

    fn auth_query(start: &LoginStart) -> HashMap<String, String> {
        Url::parse(&start.redirect)
            .unwrap()
            .query_pairs()
            .into_owned()
            .collect()
    }

    fn callback_query(state: &str, code: &str) -> String {
        url::form_urlencoded::Serializer::new(String::new())
            .append_pair("state", state)
            .append_pair("code", code)
            .append_pair("iss", ISSUER)
            .finish()
    }

    #[test]
    fn config_rejects_insecure_external_urls_and_secret_file_aliases() {
        let dir = tempfile::tempdir().unwrap();
        let mut bad = local_config(dir.path());
        bad.token_endpoint = "http://example.invalid/token".into();
        assert!(matches!(BrowserAuth::new(bad), Err(BrowserError::Invalid)));
        let mut bad = local_config(dir.path());
        bad.public_origin = "http://localhost:42321".into();
        assert!(matches!(BrowserAuth::new(bad), Err(BrowserError::Invalid)));
        let mut bad = local_config(dir.path());
        bad.allow_loopback_http = false;
        assert!(matches!(BrowserAuth::new(bad), Err(BrowserError::Invalid)));
        let mut bad = local_config(dir.path());
        bad.authorization_endpoint = "http://127.0.0.1:42322/authorize?redirect=evil".into();
        assert!(matches!(BrowserAuth::new(bad), Err(BrowserError::Invalid)));
        let mut bad = local_config(dir.path());
        bad.public_origin = format!("{ORIGIN}/unexpected");
        assert!(matches!(BrowserAuth::new(bad), Err(BrowserError::Invalid)));
        let bad = local_config(dir.path());
        std::fs::set_permissions(
            &bad.client_secret_file,
            std::fs::Permissions::from_mode(0o644),
        )
        .unwrap();
        assert!(matches!(BrowserAuth::new(bad), Err(BrowserError::Invalid)));
        let mut bad = local_config(dir.path());
        let alias = dir.path().join("alias");
        symlink(&bad.client_secret_file, &alias).unwrap();
        bad.client_secret_file = alias;
        assert!(matches!(BrowserAuth::new(bad), Err(BrowserError::Invalid)));
    }

    #[test]
    fn secure_origin_generates_host_bound_cookie_and_s256() {
        let dir = tempfile::tempdir().unwrap();
        let mut secure = local_config(dir.path());
        secure.allow_loopback_http = false;
        secure.public_origin = "https://workspace.example.invalid".into();
        secure.authorization_endpoint = "https://idp.example.invalid/authorize".into();
        secure.token_endpoint = "https://idp.example.invalid/token".into();
        let browser = BrowserAuth::new(secure).unwrap();
        let mut headers = HeaderMap::new();
        headers.insert(
            header::HOST,
            HeaderValue::from_static("workspace.example.invalid"),
        );
        headers.insert(
            header::ORIGIN,
            HeaderValue::from_static("https://workspace.example.invalid"),
        );
        let start = browser.start_login(&headers).unwrap();
        assert!(start.set_cookie.starts_with("__Host-souldex-login="));
        for attr in ["; Secure", "; HttpOnly", "; Path=/", "SameSite=Lax"] {
            assert!(start.set_cookie.contains(attr));
        }
        assert!(!start.set_cookie.contains("Domain="));
        let query = auth_query(&start);
        assert_eq!(query["response_type"], "code");
        assert_eq!(
            query["redirect_uri"],
            "https://workspace.example.invalid/auth/callback"
        );
        assert_eq!(query["code_challenge_method"], "S256");
        assert!(secret_format(&query["state"]) && secret_format(&query["code_challenge"]));
        assert_ne!(query["state"], query["code_challenge"]);
        assert!(!start.set_cookie.contains(&query["state"]));
        assert!(!start.redirect.contains("fixture-secret"));
    }

    #[tokio::test]
    async fn mismatched_or_duplicate_state_is_denied_and_callback_error_consumes_once() {
        let dir = tempfile::tempdir().unwrap();
        let browser = BrowserAuth::new(local_config(dir.path())).unwrap();
        assert!(matches!(
            browser.start_login(&headers(Some("https://untrusted.invalid"))),
            Err(BrowserError::Denied)
        ));
        assert!(matches!(
            browser.start_login(&headers(None)),
            Err(BrowserError::Denied)
        ));
        let start = browser.start_login(&headers(Some(ORIGIN))).unwrap();
        let state = auth_query(&start)["state"].clone();
        let mut callback = headers(None);
        callback.insert(header::COOKIE, cookie_header(&start.set_cookie));
        let impossible = |_: &str, _: &str| -> crate::auth::Result<Principal> {
            panic!("invalid callback must not exchange a token")
        };
        let mismatched = callback_query(&"A".repeat(43), "fixture-code");
        assert!(matches!(
            browser
                .finish_login(&callback, &mismatched, impossible)
                .await,
            Err(BrowserError::Denied)
        ));
        let duplicated = format!("state={state}&state={state}&code=fixture-code");
        assert!(matches!(
            browser
                .finish_login(&callback, &duplicated, impossible)
                .await,
            Err(BrowserError::Invalid)
        ));
        let missing_cookie = headers(None);
        assert!(matches!(
            browser
                .finish_login(
                    &missing_cookie,
                    &callback_query(&state, "fixture-code"),
                    impossible
                )
                .await,
            Err(BrowserError::Denied)
        ));
        let error = format!("state={state}&error=access_denied");
        assert!(matches!(
            browser.finish_login(&callback, &error, impossible).await,
            Err(BrowserError::Denied)
        ));
        assert!(matches!(
            browser
                .finish_login(
                    &callback,
                    &callback_query(&state, "fixture-code"),
                    impossible
                )
                .await,
            Err(BrowserError::Denied)
        ));
        assert!(browser.state().unwrap().pending.is_empty());
    }

    fn read_request(stream: &mut TcpStream) -> (String, String) {
        stream
            .set_read_timeout(Some(Duration::from_secs(5)))
            .unwrap();
        let mut bytes = Vec::new();
        let mut chunk = [0u8; 2048];
        loop {
            let read = stream.read(&mut chunk).unwrap();
            assert!(read > 0 && bytes.len() < 16384);
            bytes.extend_from_slice(&chunk[..read]);
            if let Some(delimiter) = bytes.windows(4).position(|part| part == b"\r\n\r\n") {
                let header = String::from_utf8(bytes[..delimiter].to_vec()).unwrap();
                let length = header
                    .lines()
                    .find_map(|line| {
                        let (name, value) = line.split_once(':')?;
                        if name.eq_ignore_ascii_case("content-length") {
                            value.trim().parse::<usize>().ok()
                        } else {
                            None
                        }
                    })
                    .unwrap_or(0);
                let body_start = delimiter + 4;
                if bytes.len() >= body_start + length {
                    return (
                        header,
                        String::from_utf8(bytes[body_start..body_start + length].to_vec()).unwrap(),
                    );
                }
            }
        }
    }

    #[tokio::test]
    async fn actual_loopback_exchange_binds_verifier_client_and_cookie_session() {
        let dir = tempfile::tempdir().unwrap();
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let endpoint = format!("http://{}/token", listener.local_addr().unwrap());
        let browser = BrowserAuth::new(config(dir.path(), &endpoint)).unwrap();
        let start = browser.start_login(&headers(Some(ORIGIN))).unwrap();
        let query = auth_query(&start);
        let challenge = query["code_challenge"].clone();
        let server = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let (headers, body) = read_request(&mut stream);
            assert!(headers.starts_with("POST /token HTTP/1.1"));
            let expected_basic =
                base64::engine::general_purpose::STANDARD.encode("fixture-client:fixture-secret");
            assert!(headers.lines().any(|line| line
                .split_once(':')
                .is_some_and(|(name, value)| name.eq_ignore_ascii_case("authorization")
                    && value.trim() == format!("Basic {expected_basic}"))));
            let form: HashMap<_, _> = url::form_urlencoded::parse(body.as_bytes())
                .into_owned()
                .collect();
            assert_eq!(form["grant_type"], "authorization_code");
            assert_eq!(form["code"], "fixture-code");
            assert_eq!(form["redirect_uri"], format!("{ORIGIN}/auth/callback"));
            assert_eq!(
                URL_SAFE_NO_PAD.encode(Sha256::digest(form["code_verifier"].as_bytes())),
                challenge
            );
            let body = br#"{"access_token":"fixture-private-access","token_type":"Bearer","expires_in":60}"#;
            write!(stream, "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", body.len()).unwrap();
            stream.write_all(body).unwrap();
        });
        let mut callback = headers(None);
        callback.insert(header::COOKIE, cookie_header(&start.set_cookie));
        let raw_query = callback_query(&query["state"], "fixture-code");
        let verify = |token: &str, client: &str| {
            assert_eq!(token, "fixture-private-access");
            assert_eq!(client, "fixture-client");
            Ok(Principal::test(ISSUER, "alice"))
        };
        let completed = browser
            .finish_login(&callback, &raw_query, verify)
            .await
            .unwrap();
        server.join().unwrap();
        assert_eq!(completed.redirect, WORKSPACE_PATH);
        assert!(completed.session_cookie.contains("SameSite=Strict"));
        assert!(completed.session_cookie.contains("HttpOnly"));
        assert!(!completed.session_cookie.contains("fixture-private-access"));
        assert!(completed.clear_pending_cookie.contains("Max-Age=0"));
        assert!(matches!(
            browser.finish_login(&callback, &raw_query, verify).await,
            Err(BrowserError::Denied)
        ));
        let mut session = headers(None);
        session.insert(header::COOKIE, cookie_header(&completed.session_cookie));
        let info = browser.session_info(&session).unwrap();
        assert!(info.authenticated);
        assert_eq!(
            info.actor.as_deref(),
            Some(Principal::test(ISSUER, "alice").actor())
        );
        assert!(info.valid_until.unwrap() <= clock().unwrap() + 60);
        let serialized = serde_json::to_string(&info).unwrap();
        assert!(!serialized.contains("fixture-private-access"));
        let csrf = info.csrf_token.unwrap();
        assert!(matches!(
            browser.authorize_session(&session),
            Err(BrowserError::Denied)
        ));
        session.insert(header::ORIGIN, HeaderValue::from_static(ORIGIN));
        session.insert(
            "x-souldex-csrf",
            HeaderValue::from_static("AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"),
        );
        assert!(matches!(
            browser.authorize_session(&session),
            Err(BrowserError::Denied)
        ));
        session.insert("x-souldex-csrf", HeaderValue::from_str(&csrf).unwrap());
        assert_eq!(
            browser.authorize_session(&session).unwrap().secret(),
            "fixture-private-access"
        );
        let mut ambiguous = session.clone();
        ambiguous.append(header::COOKIE, cookie_header(&completed.session_cookie));
        assert!(matches!(
            browser.authorize_session(&ambiguous),
            Err(BrowserError::Invalid)
        ));
        let mut cross_origin = session.clone();
        cross_origin.insert(
            header::ORIGIN,
            HeaderValue::from_static("http://127.0.0.1:12345"),
        );
        assert!(matches!(
            browser.authorize_session(&cross_origin),
            Err(BrowserError::Denied)
        ));
        let logout = browser.logout(&session).unwrap();
        assert!(logout.clear_session_cookie.contains("Max-Age=0"));
        assert!(!browser.session_info(&session).unwrap().authenticated);
        assert!(matches!(
            browser.authorize_session(&session),
            Err(BrowserError::Unauthenticated)
        ));
    }

    #[tokio::test]
    async fn token_transport_rejects_redirects_and_oversized_provider_body() {
        let dir = tempfile::tempdir().unwrap();
        for redirect in [true, false] {
            let listener = TcpListener::bind("127.0.0.1:0").unwrap();
            let endpoint = format!("http://{}/token", listener.local_addr().unwrap());
            let browser = BrowserAuth::new(config(dir.path(), &endpoint)).unwrap();
            let server = std::thread::spawn(move || {
                let (mut stream, _) = listener.accept().unwrap();
                read_request(&mut stream);
                if redirect {
                    stream.write_all(b"HTTP/1.1 302 Found\r\nLocation: http://127.0.0.1:1/forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n").unwrap();
                } else {
                    write!(
                        stream,
                        "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                        TOKEN_RESPONSE_BYTES + 1
                    )
                    .unwrap();
                }
            });
            let request = axum::http::Request::builder()
                .method("POST")
                .uri(&endpoint)
                .body(Vec::new())
                .unwrap();
            assert!(matches!(
                browser.transport.call(request).await,
                Err(BrowserError::Denied)
            ));
            server.join().unwrap();
        }
    }

    #[tokio::test]
    async fn interrupted_exchange_consumes_state_and_requires_new_login() {
        let dir = tempfile::tempdir().unwrap();
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let endpoint = format!("http://{}/token", listener.local_addr().unwrap());
        let browser = BrowserAuth::new(config(dir.path(), &endpoint)).unwrap();
        let start = browser.start_login(&headers(Some(ORIGIN))).unwrap();
        let query = auth_query(&start);
        let mut callback = headers(None);
        callback.insert(header::COOKIE, cookie_header(&start.set_cookie));
        let raw_query = callback_query(&query["state"], "fixture-code");
        let server = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            read_request(&mut stream);
            // The provider may have consumed the code before the socket
            // closed. Never retry it or restore the one-use pending state.
        });
        let impossible = |_: &str, _: &str| -> crate::auth::Result<Principal> {
            panic!("no token was received")
        };
        assert!(matches!(
            browser
                .finish_login(&callback, &raw_query, impossible)
                .await,
            Err(BrowserError::Unavailable)
        ));
        server.join().unwrap();
        assert!(matches!(
            browser
                .finish_login(&callback, &raw_query, impossible)
                .await,
            Err(BrowserError::Denied)
        ));
        assert!(browser.state().unwrap().pending.is_empty());
    }
}
