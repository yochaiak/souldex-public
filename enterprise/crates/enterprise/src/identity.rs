//! RFC 9068 access-token verification against administrator-supplied signing keys.
//! The API never takes identity or roles from caller headers or token display claims.
use crate::{
    auth::{actor_id, now_seconds, AuthError, Result},
    connector_transport::private_https_client,
    identity_keys::IdentityKeyStore,
};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use jsonwebtoken::{
    decode, decode_header,
    jwk::{AlgorithmParameters, JwkSet, KeyAlgorithm, KeyOperations, PublicKeyUse},
    Algorithm, DecodingKey, Validation,
};
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeSet, HashMap},
    path::PathBuf,
    sync::{
        atomic::{AtomicU64, Ordering},
        Arc, RwLock,
    },
    time::Duration,
};
use url::Url;

#[derive(Debug)]
struct SigningLease {
    id: String,
    tokens_after: u64,
    deadline: AtomicU64,
}

impl SigningLease {
    fn deadline(&self) -> u64 {
        self.deadline.load(Ordering::Acquire)
    }
}

#[derive(Debug, Clone)]
pub struct Principal {
    actor: String,
    issued_at: u64,
    expires_at: u64,
    signing_lease: Option<Arc<SigningLease>>,
    dynamic_keys: bool,
}
impl Principal {
    pub fn actor(&self) -> &str {
        &self.actor
    }
    pub fn issued_at(&self) -> u64 {
        self.issued_at
    }
    pub fn expires_at(&self) -> u64 {
        self.signing_lease
            .as_ref()
            .map_or(self.expires_at, |lease| {
                self.expires_at.min(lease.deadline())
            })
    }
    pub(crate) fn authorization_ceiling(&self) -> u64 {
        self.expires_at
    }
    pub(crate) fn signing_key_lease(&self) -> Option<&str> {
        self.signing_lease.as_ref().map(|lease| lease.id.as_str())
    }
    pub(crate) fn dynamic_keys(&self) -> bool {
        self.dynamic_keys
    }
    #[cfg(test)]
    pub(crate) fn test(issuer: &str, subject: &str) -> Self {
        let now = now_seconds().unwrap();
        Self::test_at(issuer, subject, now, now + 900)
    }
    #[cfg(test)]
    pub(crate) fn test_at(issuer: &str, subject: &str, issued_at: u64, expires_at: u64) -> Self {
        Self {
            actor: actor_id(issuer, subject).unwrap(),
            issued_at,
            expires_at,
            signing_lease: None,
            dynamic_keys: false,
        }
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct IdentityConfig {
    pub issuer: String,
    pub audience: String,
    pub max_token_lifetime_seconds: u64,
    pub keys_valid_until: Option<u64>,
    pub jwks: Option<JwkSet>,
    pub jwks_refresh: Option<JwksRefreshConfig>,
}

/// Optional, administrator-approved exact JWKS endpoint. The static
/// offline configuration uses jwks and keys_valid_until instead.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct JwksRefreshConfig {
    pub jwks_uri: String,
    pub ca_certificate_file: PathBuf,
    pub refresh_interval_seconds: u64,
    pub freshness_seconds: u64,
}

pub struct JwksRefresher {
    uri: Url,
    client: reqwest::Client,
    interval: Duration,
    freshness_seconds: u64,
}

struct SigningKey {
    key: DecodingKey,
    fingerprint: String,
    lease: Option<Arc<SigningLease>>,
}

pub struct ObservedKeyset {
    keys: HashMap<String, SigningKey>,
    observed_at: u64,
    valid_until: u64,
}

#[derive(Deserialize)]
struct Claims {
    iss: String,
    sub: String,
    exp: u64,
    iat: u64,
    jti: String,
    client_id: String,
}

pub struct TokenVerifier {
    issuer: String,
    validation: Validation,
    keys: RwLock<ObservedKeyset>,
    trust_sha256: String,
    dynamic_keys: bool,
    max_token_lifetime_seconds: u64,
}

fn fingerprint(kid: &str, modulus: &[u8], exponent: &[u8]) -> String {
    let mut digest = Sha256::new();
    digest.update(b"enterprise-rs256-key-identity-v1");
    for part in [kid.as_bytes(), modulus, exponent] {
        digest.update((part.len() as u64).to_be_bytes());
        digest.update(part);
    }
    format!("{:x}", digest.finalize())
}

impl ObservedKeyset {
    fn validate(jwks: JwkSet, observed_at: u64, valid_until: u64, dynamic: bool) -> Result<Self> {
        if observed_at == 0
            || valid_until <= now_seconds()?
            || valid_until > i64::MAX as u64
            || jwks.keys.len() > 64
        {
            return Err(AuthError::Invalid);
        }
        let mut keys = HashMap::new();
        let mut seen = BTreeSet::new();
        for jwk in jwks.keys {
            let common = &jwk.common;
            let Some(kid) = common.key_id.as_deref() else {
                return Err(AuthError::Invalid);
            };
            if kid.is_empty() || kid.len() > 256 || kid.chars().any(char::is_control) {
                return Err(AuthError::Invalid);
            }
            if !seen.insert(kid.to_owned()) {
                return Err(AuthError::Invalid);
            }
            // Other IdP signing/encryption algorithms may co-exist in a JWKS. Accept only RSA verification keys.
            let AlgorithmParameters::RSA(parameters) = &jwk.algorithm else {
                continue;
            };
            if common
                .key_algorithm
                .is_some_and(|alg| alg != KeyAlgorithm::RS256)
                || common
                    .public_key_use
                    .as_ref()
                    .is_some_and(|usage| *usage != PublicKeyUse::Signature)
                || common
                    .key_operations
                    .as_ref()
                    .is_some_and(|ops| !ops.contains(&KeyOperations::Verify))
            {
                continue;
            }
            let modulus = URL_SAFE_NO_PAD
                .decode(&parameters.n)
                .map_err(|_| AuthError::Invalid)?;
            let exponent = URL_SAFE_NO_PAD
                .decode(&parameters.e)
                .map_err(|_| AuthError::Invalid)?;
            if !(256..=512).contains(&modulus.len())
                || modulus[0] == 0
                || (modulus.len() == 256 && modulus[0] < 128)
                || exponent.as_slice() != [1, 0, 1]
            {
                return Err(AuthError::Invalid);
            }
            let key = DecodingKey::from_jwk(&jwk).map_err(|_| AuthError::Invalid)?;
            keys.insert(
                kid.to_owned(),
                SigningKey {
                    key,
                    fingerprint: fingerprint(kid, &modulus, &exponent),
                    lease: None,
                },
            );
        }
        if keys.is_empty() && !dynamic {
            return Err(AuthError::Invalid);
        }
        Ok(Self {
            keys,
            observed_at,
            valid_until,
        })
    }
}

impl JwksRefresher {
    pub fn new(config: JwksRefreshConfig) -> Result<Self> {
        if config.jwks_uri.len() > 2048
            || config
                .jwks_uri
                .chars()
                .any(|ch| ch.is_control() || ch.is_whitespace())
            || !(1..=300).contains(&config.refresh_interval_seconds)
            || !(2..=3600).contains(&config.freshness_seconds)
            || config.refresh_interval_seconds >= config.freshness_seconds
        {
            return Err(AuthError::Invalid);
        }
        let uri = Url::parse(&config.jwks_uri).map_err(|_| AuthError::Invalid)?;
        if uri.scheme() != "https"
            || uri.host_str().is_none()
            || !uri.username().is_empty()
            || uri.password().is_some()
            || uri.query().is_some()
            || uri.fragment().is_some()
        {
            return Err(AuthError::Invalid);
        }
        let client = private_https_client(&config.ca_certificate_file).ok_or(AuthError::Invalid)?;
        Ok(Self {
            uri,
            client,
            interval: Duration::from_secs(config.refresh_interval_seconds),
            freshness_seconds: config.freshness_seconds,
        })
    }
    pub fn interval(&self) -> Duration {
        self.interval
    }
    pub async fn fetch(&self) -> Result<ObservedKeyset> {
        const MAX_BYTES: usize = 1024 * 1024;
        let observed_at = now_seconds()?;
        let valid_until = observed_at
            .checked_add(self.freshness_seconds)
            .ok_or(AuthError::Invalid)?;
        let mut response = self
            .client
            .get(self.uri.clone())
            .header(
                reqwest::header::ACCEPT,
                "application/jwk-set+json, application/json",
            )
            .send()
            .await
            .map_err(|_| AuthError::Storage)?;
        if response.status() != reqwest::StatusCode::OK
            || response
                .content_length()
                .is_some_and(|length| length > MAX_BYTES as u64)
        {
            return Err(AuthError::Storage);
        }
        let mime = response
            .headers()
            .get(reqwest::header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .and_then(|v| v.split(';').next())
            .map(str::trim);
        if !mime.is_some_and(|v| {
            v.eq_ignore_ascii_case("application/json")
                || v.eq_ignore_ascii_case("application/jwk-set+json")
        }) {
            return Err(AuthError::Invalid);
        }
        let mut bytes = Vec::new();
        while let Some(chunk) = response.chunk().await.map_err(|_| AuthError::Storage)? {
            if chunk.len() > MAX_BYTES - bytes.len() {
                return Err(AuthError::Invalid);
            }
            bytes.extend_from_slice(&chunk);
        }
        let jwks = serde_json::from_slice(&bytes).map_err(|_| AuthError::Invalid)?;
        ObservedKeyset::validate(jwks, observed_at, valid_until, true)
    }
}

impl TokenVerifier {
    pub fn new(mut config: IdentityConfig) -> Result<Self> {
        if config.jwks_refresh.is_some() {
            return Err(AuthError::Invalid);
        }
        let keys = ObservedKeyset::validate(
            config.jwks.take().ok_or(AuthError::Invalid)?,
            now_seconds()?,
            config.keys_valid_until.take().ok_or(AuthError::Invalid)?,
            false,
        )?;
        Self::with_keys(config, keys, false)
    }

    pub fn dynamic(config: IdentityConfig, keys: ObservedKeyset) -> Result<Self> {
        if config.jwks.is_some()
            || config.keys_valid_until.is_some()
            || config.jwks_refresh.is_some()
        {
            return Err(AuthError::Invalid);
        }
        Self::with_keys(config, keys, true)
    }

    fn with_keys(config: IdentityConfig, keys: ObservedKeyset, dynamic_keys: bool) -> Result<Self> {
        if !config.issuer.starts_with("https://")
            || config.issuer.len() > 2048
            || config
                .issuer
                .chars()
                .any(|ch| ch.is_whitespace() || ch.is_control())
            || config.audience.is_empty()
            || config.audience.len() > 512
            || config.audience.chars().any(char::is_control)
            || !(1..=3600).contains(&config.max_token_lifetime_seconds)
        {
            return Err(AuthError::Invalid);
        }
        let mut validation = Validation::new(Algorithm::RS256);
        validation.set_issuer(&[&config.issuer]);
        validation.set_audience(&[&config.audience]);
        validation.set_required_spec_claims(&["iss", "sub", "aud", "exp"]);
        validation.leeway = 0;
        validation.validate_nbf = true;
        let trust_sha256 = format!(
            "{:x}",
            Sha256::digest(
                serde_json::json!([
                    "enterprise-identity-trust-v1",
                    config.issuer,
                    config.audience
                ])
                .to_string()
                .as_bytes()
            )
        );
        Ok(Self {
            issuer: config.issuer,
            validation,
            keys: RwLock::new(keys),
            trust_sha256,
            dynamic_keys,
            max_token_lifetime_seconds: config.max_token_lifetime_seconds,
        })
    }

    pub(crate) fn bind_initial(&self, store: &mut IdentityKeyStore) -> Result<()> {
        let mut keys = self.keys.write().map_err(|_| AuthError::Storage)?;
        let identities = keys.keys.values().map(|k| k.fingerprint.clone()).collect();
        let leases = store.install(
            &self.trust_sha256,
            &identities,
            keys.observed_at,
            keys.valid_until,
            self.dynamic_keys,
        )?;
        let deadline = keys.valid_until;
        for key in keys.keys.values_mut() {
            let binding = &leases[&key.fingerprint];
            key.lease = Some(Arc::new(SigningLease {
                id: binding.id.clone(),
                tokens_after: binding.tokens_after,
                deadline: AtomicU64::new(deadline),
            }));
        }
        Ok(())
    }

    pub(crate) fn rotate(
        &self,
        store: &mut IdentityKeyStore,
        mut incoming: ObservedKeyset,
    ) -> Result<()> {
        if !self.dynamic_keys {
            return Err(AuthError::Invalid);
        }
        let mut current = self.keys.write().map_err(|_| AuthError::Storage)?;
        if incoming.observed_at < current.observed_at {
            return Err(AuthError::Stale);
        }
        let identities = incoming
            .keys
            .values()
            .map(|k| k.fingerprint.clone())
            .collect();
        let leases = store.install(
            &self.trust_sha256,
            &identities,
            incoming.observed_at,
            incoming.valid_until,
            true,
        )?;
        for (kid, key) in &mut incoming.keys {
            let binding = &leases[&key.fingerprint];
            if let Some(old) = current
                .keys
                .get(kid)
                .and_then(|old| old.lease.as_ref())
                .filter(|lease| lease.id == binding.id)
            {
                old.deadline.store(incoming.valid_until, Ordering::Release);
                key.lease = Some(Arc::clone(old));
            } else {
                key.lease = Some(Arc::new(SigningLease {
                    id: binding.id.clone(),
                    tokens_after: binding.tokens_after,
                    deadline: AtomicU64::new(incoming.valid_until),
                }));
            }
        }
        for (kid, key) in &current.keys {
            if let Some(old) = &key.lease {
                if !incoming
                    .keys
                    .get(kid)
                    .and_then(|new| new.lease.as_ref())
                    .is_some_and(|new| Arc::ptr_eq(old, new))
                {
                    old.deadline.store(0, Ordering::Release);
                }
            }
        }
        *current = incoming;
        Ok(())
    }

    /// Access tokens must use the access-token profile; an OIDC ID token is insufficient for API access.
    pub fn authenticate(&self, token: &str) -> Result<Principal> {
        self.authenticate_bound(token, None)
    }

    /// The browser authorization-code client must receive a signed token
    /// issued to that exact registered client, in addition to the API's
    /// issuer, audience, lifetime and signature checks.
    pub fn authenticate_for_client(&self, token: &str, client_id: &str) -> Result<Principal> {
        if client_id.is_empty() || client_id.len() > 512 {
            return Err(AuthError::Invalid);
        }
        self.authenticate_bound(token, Some(client_id))
    }

    fn authenticate_bound(&self, token: &str, expected_client: Option<&str>) -> Result<Principal> {
        let now = now_seconds()?;
        let keys = self.keys.read().map_err(|_| AuthError::Storage)?;
        if keys.valid_until <= now {
            return Err(AuthError::Stale);
        }
        if token.len() > 16 * 1024 || token.is_empty() {
            return Err(AuthError::Denied);
        }
        let header = decode_header(token).map_err(|_| AuthError::Denied)?;
        if header.alg != Algorithm::RS256
            || !header.typ.as_deref().is_some_and(|t| {
                t.eq_ignore_ascii_case("at+jwt") || t.eq_ignore_ascii_case("application/at+jwt")
            })
            || header.crit.is_some()
            || header.jwk.is_some()
            || header.jku.is_some()
            || header.x5u.is_some()
            || header.x5c.is_some()
            || header.cty.is_some()
            || header.enc.is_some()
            || header.zip.is_some()
        {
            return Err(AuthError::Denied);
        }
        let key = header
            .kid
            .as_ref()
            .and_then(|kid| keys.keys.get(kid))
            .ok_or(AuthError::Denied)?;
        let claims = decode::<Claims>(token, &key.key, &self.validation)
            .map_err(|_| AuthError::Denied)?
            .claims;
        if claims.iss != self.issuer
            || claims.exp <= now
            || claims.iat > now
            || key
                .lease
                .as_ref()
                .is_some_and(|lease| claims.iat < lease.tokens_after)
            || claims
                .exp
                .checked_sub(claims.iat)
                .is_none_or(|ttl| ttl > self.max_token_lifetime_seconds)
            || claims.jti.is_empty()
            || claims.jti.len() > 256
            || claims.client_id.is_empty()
            || claims.client_id.len() > 512
            || expected_client.is_some_and(|client| claims.client_id != client)
        {
            return Err(AuthError::Denied);
        }
        Ok(Principal {
            actor: actor_id(&claims.iss, &claims.sub)?,
            issued_at: claims.iat,
            expires_at: if self.dynamic_keys && key.lease.is_some() {
                claims.exp
            } else {
                claims.exp.min(keys.valid_until)
            },
            signing_lease: key.lease.clone(),
            dynamic_keys: self.dynamic_keys,
        })
    }
}
