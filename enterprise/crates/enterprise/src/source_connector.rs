//! Read-only customer-operated source snapshot API. The configured endpoint
//! attests an effective, complete per-subject ACL and content digest; every
//! page and the second complete observation must agree before policy changes.
use crate::{
    auth::{
        actor_id,
        directory::MAX_DIRECTORY_FRESHNESS_SECONDS,
        now_seconds,
        source_acl::{SourceAclGrant, MAX_GRANTS},
        source_sync::{SourceConnectorImport, SourceObservation},
        valid_id, AuthError, PolicyStore,
    },
    connector_transport::{private_bearer, private_https_client},
    source_objects::{ObjectError, PreparedConnectorObject},
};
use reqwest::header::{
    HeaderValue, ACCEPT, AUTHORIZATION, CACHE_CONTROL, CONTENT_ENCODING, CONTENT_RANGE,
    CONTENT_TYPE, ETAG,
};
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::{
    fmt,
    path::{Path, PathBuf},
    time::Duration,
};
use url::Url;

const SNAPSHOT_SCHEMA: &str = "souldex-source-snapshot-v1";
const MAX_PAGE_BYTES: usize = 4 * 1024 * 1024;
const MAX_OBSERVATION_BYTES: usize = 64 * 1024 * 1024;
const MAX_PAGES: usize = 4096;
const MAX_CONTENT_BYTES: u64 = 1024 * 1024 * 1024;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SourceConnectorError {
    InvalidConfiguration,
    Transport,
    Incomplete,
    ObservationChanged,
    AuthorizationChanged,
    ContentChanged,
    Storage,
    Busy,
}
impl fmt::Display for SourceConnectorError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(match self {
            Self::InvalidConfiguration => "invalid source connector configuration",
            Self::Transport => "source connector HTTPS transport unavailable",
            Self::Incomplete => "source connector observation incomplete or invalid",
            Self::ObservationChanged => "remote source changed during synchronization",
            Self::AuthorizationChanged => "source authorization or provider generation changed",
            Self::ContentChanged => "source content digest or physical identity changed",
            Self::Storage => "source connector storage unavailable",
            Self::Busy => "connector synchronization already running",
        })
    }
}
impl std::error::Error for SourceConnectorError {}
impl SourceConnectorError {
    pub(crate) fn schedule_reason(self) -> &'static str {
        match self {
            Self::InvalidConfiguration => "configuration_invalid",
            Self::Transport => "transport_unavailable",
            Self::Incomplete => "incomplete_observation",
            Self::ObservationChanged => "observation_changed",
            Self::AuthorizationChanged => "authorization_changed",
            Self::ContentChanged => "content_unverified",
            Self::Storage => "storage_unavailable",
            Self::Busy => "connector_busy",
        }
    }
}
impl From<AuthError> for SourceConnectorError {
    fn from(error: AuthError) -> Self {
        match error {
            AuthError::Invalid => Self::Incomplete,
            AuthError::Denied | AuthError::Stale => Self::AuthorizationChanged,
            AuthError::Storage => Self::Storage,
        }
    }
}
impl From<ObjectError> for SourceConnectorError {
    fn from(error: ObjectError) -> Self {
        match error {
            ObjectError::Changed => Self::ContentChanged,
            ObjectError::Invalid => Self::Incomplete,
            ObjectError::Unavailable | ObjectError::Busy => Self::Storage,
        }
    }
}
type Result<T> = std::result::Result<T, SourceConnectorError>;

#[derive(Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SourceConnectorConfig {
    pub tenant: String,
    pub workspace: String,
    pub source_id: String,
    pub remote_source_id: String,
    pub issuer: String,
    pub base_url: String,
    pub ca_certificate_file: PathBuf,
    pub bearer_token_file: PathBuf,
    pub page_size: usize,
    pub freshness_seconds: u64,
    pub max_source_bytes: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "snake_case")]
enum SourceState {
    Active,
    Deleted,
}

#[derive(Clone, PartialEq, Eq, Deserialize)]
#[serde(deny_unknown_fields)]
struct SnapshotHeader {
    schema: String,
    remote_source_id: String,
    issuer: String,
    generation: u64,
    state: SourceState,
    #[serde(deserialize_with = "Option::deserialize")]
    version: Option<String>,
    #[serde(deserialize_with = "Option::deserialize")]
    bytes: Option<u64>,
    complete: bool,
    total_grants: usize,
    snapshot_sha256: String,
}

#[derive(PartialEq, Eq, Deserialize)]
#[serde(deny_unknown_fields)]
struct RemoteGrant {
    subject: String,
    read: bool,
    analyze: bool,
    export: bool,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SnapshotPage {
    snapshot: SnapshotHeader,
    start_index: usize,
    grants: Vec<RemoteGrant>,
}

#[derive(PartialEq, Eq)]
struct Snapshot {
    header: SnapshotHeader,
    grants: Vec<RemoteGrant>,
}

fn opaque_digest(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
}

fn approved_https(raw: &str) -> Result<Url> {
    if raw.len() > 2048 || raw.chars().any(|ch| ch.is_control() || ch.is_whitespace()) {
        return Err(SourceConnectorError::InvalidConfiguration);
    }
    let url = Url::parse(raw).map_err(|_| SourceConnectorError::InvalidConfiguration)?;
    if url.scheme() != "https"
        || url.host_str().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return Err(SourceConnectorError::InvalidConfiguration);
    }
    Ok(url)
}

fn frame(digest: &mut Sha256, value: &str) {
    digest.update((value.len() as u64).to_be_bytes());
    digest.update(value.as_bytes());
}

impl Snapshot {
    /// Provider-independent canonical encoding specified in the connector
    /// protocol. Subjects are sorted by exact UTF-8 bytes, never case folded.
    fn digest(&self) -> String {
        let h = &self.header;
        let mut digest = Sha256::new();
        digest.update(b"souldex-source-snapshot-v1");
        frame(&mut digest, &h.remote_source_id);
        frame(&mut digest, &h.issuer);
        digest.update(h.generation.to_be_bytes());
        frame(
            &mut digest,
            match h.state {
                SourceState::Active => "active",
                SourceState::Deleted => "deleted",
            },
        );
        frame(&mut digest, h.version.as_deref().unwrap_or(""));
        digest.update(h.bytes.unwrap_or(0).to_be_bytes());
        digest.update((h.total_grants as u64).to_be_bytes());
        for grant in &self.grants {
            frame(&mut digest, &grant.subject);
            digest.update([
                u8::from(grant.read),
                u8::from(grant.analyze),
                u8::from(grant.export),
            ]);
        }
        format!("{:x}", digest.finalize())
    }
}

struct Connector {
    client: reqwest::Client,
    collection: Url,
    authorization: HeaderValue,
    config: SourceConnectorConfig,
    binding_sha256: String,
}

impl Connector {
    fn new(config: SourceConnectorConfig) -> Result<Self> {
        if ![
            &config.tenant,
            &config.workspace,
            &config.source_id,
            &config.remote_source_id,
        ]
        .into_iter()
        .all(|value| valid_id(value))
            || matches!(config.remote_source_id.as_str(), "." | "..")
            || !(1..=500).contains(&config.page_size)
            || !(1..=MAX_DIRECTORY_FRESHNESS_SECONDS).contains(&config.freshness_seconds)
            || !(1..=MAX_CONTENT_BYTES).contains(&config.max_source_bytes)
        {
            return Err(SourceConnectorError::InvalidConfiguration);
        }
        approved_https(&config.issuer)?;
        let mut base = approved_https(&config.base_url)?;
        base.path_segments_mut()
            .map_err(|_| SourceConnectorError::InvalidConfiguration)?
            .pop_if_empty()
            .push("");
        let binding_sha256 = format!(
            "{:x}",
            Sha256::digest(
                serde_json::to_vec(&(
                    "enterprise-source-connector-binding-v1",
                    &config.tenant,
                    &config.workspace,
                    &config.source_id,
                    &config.issuer,
                    base.as_str(),
                    &config.remote_source_id,
                ))
                .map_err(|_| SourceConnectorError::InvalidConfiguration)?
            )
        );
        let mut collection = base;
        collection
            .path_segments_mut()
            .map_err(|_| SourceConnectorError::InvalidConfiguration)?
            .pop_if_empty()
            .push("sources")
            .push(&config.remote_source_id)
            .push("");
        Ok(Self {
            client: private_https_client(&config.ca_certificate_file)
                .ok_or(SourceConnectorError::InvalidConfiguration)?,
            authorization: private_bearer(&config.bearer_token_file)
                .ok_or(SourceConnectorError::InvalidConfiguration)?,
            collection,
            config,
            binding_sha256,
        })
    }

    fn endpoint(&self, name: &str) -> Result<Url> {
        self.collection
            .join(name)
            .map_err(|_| SourceConnectorError::InvalidConfiguration)
    }

    fn validate_header(&self, h: &SnapshotHeader) -> Result<()> {
        let content_valid = match h.state {
            SourceState::Active => {
                h.version.as_deref().is_some_and(opaque_digest)
                    && h.bytes
                        .is_some_and(|bytes| bytes <= self.config.max_source_bytes)
            }
            SourceState::Deleted => h.version.is_none() && h.bytes.is_none() && h.total_grants == 0,
        };
        if !content_valid
            || h.schema != SNAPSHOT_SCHEMA
            || h.remote_source_id != self.config.remote_source_id
            || h.issuer != self.config.issuer
            || h.generation == 0
            || h.generation > i64::MAX as u64
            || !h.complete
            || h.total_grants > MAX_GRANTS
            || !opaque_digest(&h.snapshot_sha256)
        {
            return Err(SourceConnectorError::Incomplete);
        }
        Ok(())
    }

    async fn page(&self, start: usize, received: &mut usize) -> Result<SnapshotPage> {
        let mut url = self.endpoint("snapshot")?;
        url.query_pairs_mut()
            .append_pair("start_index", &start.to_string())
            .append_pair("limit", &self.config.page_size.to_string());
        let mut response = self
            .client
            .get(url)
            .header(AUTHORIZATION, self.authorization.clone())
            .header(ACCEPT, "application/json")
            .header(CACHE_CONTROL, "no-cache")
            .send()
            .await
            .map_err(|_| SourceConnectorError::Transport)?;
        if response.status() != reqwest::StatusCode::OK {
            return Err(SourceConnectorError::Transport);
        }
        if !media_type(&response, "application/json")
            || response.headers().contains_key(CONTENT_RANGE)
            || response
                .content_length()
                .is_some_and(|length| length > MAX_PAGE_BYTES as u64)
        {
            return Err(SourceConnectorError::Incomplete);
        }
        let mut bytes = Vec::new();
        while let Some(chunk) = response
            .chunk()
            .await
            .map_err(|_| SourceConnectorError::Transport)?
        {
            if chunk.len() > MAX_PAGE_BYTES - bytes.len()
                || chunk.len() > MAX_OBSERVATION_BYTES - *received
            {
                return Err(SourceConnectorError::Incomplete);
            }
            *received += chunk.len();
            bytes.extend_from_slice(&chunk);
        }
        serde_json::from_slice(&bytes).map_err(|_| SourceConnectorError::Incomplete)
    }

    async fn observe(&self) -> Result<Snapshot> {
        let mut header: Option<SnapshotHeader> = None;
        let mut grants = Vec::new();
        let mut received = 0;
        for _ in 0..MAX_PAGES {
            let page = self.page(grants.len(), &mut received).await?;
            self.validate_header(&page.snapshot)?;
            if header
                .as_ref()
                .is_some_and(|expected| expected != &page.snapshot)
            {
                return Err(SourceConnectorError::ObservationChanged);
            }
            let total = page.snapshot.total_grants;
            if page.start_index != grants.len()
                || page.grants.len() > self.config.page_size
                || grants.len() + page.grants.len() > total
                || page.grants.is_empty() && grants.len() != total
            {
                return Err(SourceConnectorError::Incomplete);
            }
            if header.is_none() {
                header = Some(page.snapshot);
            }
            grants.extend(page.grants);
            if grants.len() == total {
                if grants.iter().any(|grant| {
                    !grant.read || actor_id(&self.config.issuer, &grant.subject).is_err()
                }) {
                    return Err(SourceConnectorError::Incomplete);
                }
                grants.sort_unstable_by(|a, b| a.subject.cmp(&b.subject));
                if grants
                    .windows(2)
                    .any(|pair| pair[0].subject == pair[1].subject)
                {
                    return Err(SourceConnectorError::Incomplete);
                }
                let snapshot = Snapshot {
                    header: header.ok_or(SourceConnectorError::Incomplete)?,
                    grants,
                };
                if snapshot.digest() != snapshot.header.snapshot_sha256 {
                    return Err(SourceConnectorError::Incomplete);
                }
                return Ok(snapshot);
            }
        }
        Err(SourceConnectorError::Incomplete)
    }

    async fn download(
        &self,
        snapshot: &Snapshot,
        object: &mut PreparedConnectorObject,
    ) -> Result<()> {
        if !object.requires_download() {
            return Ok(());
        }
        let h = &snapshot.header;
        let version = h
            .version
            .as_deref()
            .ok_or(SourceConnectorError::Incomplete)?;
        let bytes = h.bytes.ok_or(SourceConnectorError::Incomplete)?;
        let mut url = self.endpoint("content")?;
        url.query_pairs_mut()
            .append_pair("generation", &h.generation.to_string())
            .append_pair("version", version);
        let mut response = self
            .client
            .get(url)
            .header(AUTHORIZATION, self.authorization.clone())
            .header(ACCEPT, "application/octet-stream")
            .header(CACHE_CONTROL, "no-cache")
            .timeout(Duration::from_secs(120))
            .send()
            .await
            .map_err(|_| SourceConnectorError::Transport)?;
        if response.status() != reqwest::StatusCode::OK {
            return Err(SourceConnectorError::Transport);
        }
        let expected_etag = format!("\"{version}\"");
        if !media_type(&response, "application/octet-stream")
            || response
                .headers()
                .get(ETAG)
                .and_then(|value| value.to_str().ok())
                != Some(expected_etag.as_str())
            || response
                .headers()
                .get("x-souldex-snapshot-sha256")
                .and_then(|value| value.to_str().ok())
                != Some(h.snapshot_sha256.as_str())
            || response
                .headers()
                .get(CONTENT_ENCODING)
                .is_some_and(|encoding| encoding != "identity")
            || response.headers().contains_key(CONTENT_RANGE)
            || response
                .content_length()
                .is_some_and(|length| length != bytes)
        {
            return Err(SourceConnectorError::ContentChanged);
        }
        while let Some(chunk) = response
            .chunk()
            .await
            .map_err(|_| SourceConnectorError::Transport)?
        {
            object.write_chunk(&chunk)?;
        }
        object.seal()?;
        Ok(())
    }
}

fn media_type(response: &reqwest::Response, expected: &str) -> bool {
    response
        .headers()
        .get(CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.split(';').next())
        .is_some_and(|value| value.trim().eq_ignore_ascii_case(expected))
}

// Fetch, independently verify each pinned object, reread the authoritative
// snapshot, then apply exactly one version-bound policy transaction.
pub async fn synchronize(
    root: &Path,
    store: &mut PolicyStore,
    config: SourceConnectorConfig,
) -> Result<SourceConnectorImport> {
    let _lock = crate::connector_schedule::SyncLock::try_acquire(root)?
        .ok_or(SourceConnectorError::Busy)?;
    synchronize_guarded(root, store, config, None).await
}

pub(crate) fn validate_config(config: &SourceConnectorConfig) -> Result<()> {
    Connector::new(config.clone()).map(|_| ())
}

pub(crate) async fn synchronize_guarded(
    root: &Path,
    store: &mut PolicyStore,
    config: SourceConnectorConfig,
    schedule: Option<&crate::connector_schedule::ScheduleFence>,
) -> Result<SourceConnectorImport> {
    let connector = Connector::new(config)?;
    let c = &connector.config;
    let expected = store.source_connector_status(&c.tenant, &c.workspace, &c.source_id)?;
    if expected
        .connector
        .as_ref()
        .is_some_and(|old| old.binding_sha256 != connector.binding_sha256)
    {
        return Err(SourceConnectorError::AuthorizationChanged);
    }
    let observed_at = now_seconds()?;
    let valid_until = observed_at
        .checked_add(c.freshness_seconds)
        .ok_or(SourceConnectorError::InvalidConfiguration)?;
    let (snapshot, mut prepared) = tokio::time::timeout(Duration::from_secs(180), async {
        let first = connector.observe().await?;
        if expected.connector.as_ref().is_some_and(|old| {
            first.header.generation < old.provider_generation
                || first.header.generation == old.provider_generation
                    && first.header.snapshot_sha256 != old.provider_snapshot_sha256
        }) {
            return Err(SourceConnectorError::AuthorizationChanged);
        }
        let mut object =
            if let (Some(version), Some(bytes)) = (&first.header.version, first.header.bytes) {
                let mut object = PreparedConnectorObject::prepare(root, version, bytes)?;
                connector.download(&first, &mut object).await?;
                Some(object)
            } else {
                None
            };
        let second = connector.observe().await?;
        if first != second {
            return Err(SourceConnectorError::ObservationChanged);
        }
        Ok((second, object.take()))
    })
    .await
    .map_err(|_| SourceConnectorError::Transport)??;
    let grants = snapshot
        .grants
        .into_iter()
        .map(|grant| {
            Ok(SourceAclGrant {
                actor: actor_id(&c.issuer, &grant.subject)?,
                read: grant.read,
                analyze: grant.analyze,
                export: grant.export,
            })
        })
        .collect::<std::result::Result<Vec<_>, AuthError>>()?;
    let observation = SourceObservation {
        binding_sha256: connector.binding_sha256,
        provider_generation: snapshot.header.generation,
        provider_snapshot_sha256: snapshot.header.snapshot_sha256,
        version: snapshot.header.version,
        bytes: snapshot.header.bytes,
        observed_at,
        valid_until,
        grants,
    };
    let result = store.import_source_observation_guarded(
        &expected,
        &observation,
        || {
            prepared
                .as_mut()
                .ok_or(AuthError::Invalid)?
                .publish()
                .map_err(|error| match error {
                    ObjectError::Invalid => AuthError::Invalid,
                    ObjectError::Changed => AuthError::Stale,
                    ObjectError::Unavailable | ObjectError::Busy => AuthError::Storage,
                })
        },
        schedule,
    )?;
    Ok(result)
}
