//! Read-only SCIM 2.0 directory synchronization for an explicitly configured
//! internal provider. Only complete, matching observations may advance the
//! existing authoritative directory generation.
use crate::{
    auth::{
        actor_id,
        directory::{
            DirectoryImportResult, DirectoryMember, DirectorySnapshot,
            MAX_DIRECTORY_FRESHNESS_SECONDS, MAX_DIRECTORY_MEMBERSHIPS, MAX_DIRECTORY_SUBJECTS,
            MAX_GROUPS_PER_SUBJECT, MAX_GROUP_ID_BYTES,
        },
        now_seconds, valid_id, AuthError, PolicyStore,
    },
    connector_transport::{private_bearer, private_https_client},
};
use reqwest::header::{HeaderValue, ACCEPT, AUTHORIZATION, CONTENT_TYPE};
use serde::{de::DeserializeOwned, Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, BTreeSet},
    fmt,
    path::{Path, PathBuf},
    time::Duration,
};
use url::Url;

const LIST_SCHEMA: &str = "urn:ietf:params:scim:api:messages:2.0:ListResponse";
const USER_SCHEMA: &str = "urn:ietf:params:scim:schemas:core:2.0:User";
const GROUP_SCHEMA: &str = "urn:ietf:params:scim:schemas:core:2.0:Group";
const MAX_PAGE_BYTES: usize = 4 * 1024 * 1024;
const MAX_OBSERVATION_BYTES: usize = 64 * 1024 * 1024;
const MAX_PAGES: usize = 4096;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ScimError {
    InvalidConfiguration,
    Transport,
    Incomplete,
    ObservationChanged,
    AuthorizationChanged,
    Storage,
    Busy,
}
impl fmt::Display for ScimError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(match self {
            Self::InvalidConfiguration => "invalid SCIM connector configuration",
            Self::Transport => "SCIM HTTPS transport unavailable",
            Self::Incomplete => "SCIM directory observation incomplete or invalid",
            Self::ObservationChanged => "SCIM directory changed during synchronization",
            Self::AuthorizationChanged => "directory authorization changed or expired",
            Self::Storage => "directory store unavailable",
            Self::Busy => "connector synchronization already running",
        })
    }
}
impl std::error::Error for ScimError {}
impl ScimError {
    pub(crate) fn schedule_reason(self) -> &'static str {
        match self {
            Self::InvalidConfiguration => "configuration_invalid",
            Self::Transport => "transport_unavailable",
            Self::Incomplete => "incomplete_observation",
            Self::ObservationChanged => "observation_changed",
            Self::AuthorizationChanged => "authorization_changed",
            Self::Storage => "storage_unavailable",
            Self::Busy => "connector_busy",
        }
    }
}
impl From<AuthError> for ScimError {
    fn from(error: AuthError) -> Self {
        match error {
            AuthError::Invalid => Self::Incomplete,
            AuthError::Denied | AuthError::Stale => Self::AuthorizationChanged,
            AuthError::Storage => Self::Storage,
        }
    }
}
type Result<T> = std::result::Result<T, ScimError>;

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SubjectAttribute {
    Id,
    ExternalId,
}

/// The operator must explicitly identify which SCIM attribute contains the
/// exact stable subject issued by the bound OIDC provider.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ScimConfig {
    pub tenant: String,
    pub directory_id: String,
    pub issuer: String,
    pub base_url: String,
    pub ca_certificate_file: PathBuf,
    pub bearer_token_file: PathBuf,
    pub subject_attribute: SubjectAttribute,
    pub page_size: usize,
    pub freshness_seconds: u64,
}

#[derive(Debug, Serialize)]
pub struct ScimSyncResult {
    #[serde(flatten)]
    pub import: DirectoryImportResult,
    pub verified_observations: u8,
    pub observed_users: usize,
    pub inactive_users: usize,
    pub observed_groups: usize,
    pub observed_direct_memberships: usize,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", bound(deserialize = "T: DeserializeOwned"))]
struct ListResponse<T> {
    schemas: Vec<String>,
    total_results: usize,
    start_index: Option<usize>,
    items_per_page: Option<usize>,
    #[serde(rename = "Resources", default)]
    resources: Option<Vec<T>>,
}

#[derive(Deserialize)]
struct MemberRef {
    value: String,
    #[serde(rename = "type")]
    relation_type: Option<String>,
    #[serde(rename = "$ref")]
    reference: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ScimUser {
    schemas: Vec<String>,
    id: String,
    external_id: Option<String>,
    active: bool,
    // A missing list cannot be distinguished from an ACL-filtered omission.
    groups: Vec<MemberRef>,
}

#[derive(Deserialize)]
struct ScimGroup {
    schemas: Vec<String>,
    id: String,
    members: Vec<MemberRef>,
}

#[derive(PartialEq, Eq)]
struct ObservedUser {
    subject: String,
    active: bool,
    groups: BTreeSet<String>,
}
#[derive(PartialEq, Eq)]
struct Observation {
    users: BTreeMap<String, ObservedUser>,
    groups: BTreeMap<String, BTreeSet<String>>,
}

fn base_url(raw: &str) -> Result<Url> {
    if raw.len() > 2048 || raw.chars().any(|c| c.is_control() || c.is_whitespace()) {
        return Err(ScimError::InvalidConfiguration);
    }
    let mut url = Url::parse(raw).map_err(|_| ScimError::InvalidConfiguration)?;
    if url.scheme() != "https"
        || url.host_str().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return Err(ScimError::InvalidConfiguration);
    }
    url.path_segments_mut()
        .map_err(|_| ScimError::InvalidConfiguration)?
        .pop_if_empty()
        .push("");
    Ok(url)
}

fn has_schema(schemas: &[String], expected: &str) -> bool {
    schemas
        .iter()
        .filter(|schema| schema.as_str() == expected)
        .count()
        == 1
}

fn opaque_id(value: &str) -> bool {
    !value.is_empty() && value.len() <= MAX_GROUP_ID_BYTES && !value.chars().any(char::is_control)
}

struct Connector {
    client: reqwest::Client,
    base: Url,
    authorization: HeaderValue,
    page_size: usize,
    subject_attribute: SubjectAttribute,
}
impl Connector {
    fn new(config: &ScimConfig) -> Result<Self> {
        if !valid_id(&config.tenant)
            || !valid_id(&config.directory_id)
            || !(1..=500).contains(&config.page_size)
            || !(1..=MAX_DIRECTORY_FRESHNESS_SECONDS).contains(&config.freshness_seconds)
        {
            return Err(ScimError::InvalidConfiguration);
        }
        Ok(Self {
            client: private_https_client(&config.ca_certificate_file)
                .ok_or(ScimError::InvalidConfiguration)?,
            base: base_url(&config.base_url)?,
            authorization: private_bearer(&config.bearer_token_file)
                .ok_or(ScimError::InvalidConfiguration)?,
            page_size: config.page_size,
            subject_attribute: config.subject_attribute,
        })
    }

    fn resource_url(&self, resource: &str) -> Result<Url> {
        self.base
            .join(resource)
            .map_err(|_| ScimError::InvalidConfiguration)
    }

    fn check_reference(&self, member: &MemberRef, resource: &str) -> Result<()> {
        if !opaque_id(&member.value) {
            return Err(ScimError::Incomplete);
        }
        if let Some(raw) = &member.reference {
            if raw.len() > 4096 || raw.chars().any(|c| c.is_control() || c.is_whitespace()) {
                return Err(ScimError::Incomplete);
            }
            let actual = self.base.join(raw).map_err(|_| ScimError::Incomplete)?;
            let mut expected = self.resource_url(resource)?;
            expected
                .path_segments_mut()
                .map_err(|_| ScimError::Incomplete)?
                .push(&member.value);
            if actual != expected {
                return Err(ScimError::Incomplete);
            }
        }
        Ok(())
    }

    async fn page<T: DeserializeOwned>(
        &self,
        url: Url,
        received_bytes: &mut usize,
    ) -> Result<ListResponse<T>> {
        let mut response = self
            .client
            .get(url)
            .header(ACCEPT, "application/scim+json")
            .header(AUTHORIZATION, self.authorization.clone())
            .send()
            .await
            .map_err(|_| ScimError::Transport)?;
        if response.status() != reqwest::StatusCode::OK {
            return Err(ScimError::Transport);
        }
        let mime = response
            .headers()
            .get(CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .and_then(|v| v.split(';').next())
            .map(str::trim);
        if !mime.is_some_and(|v| {
            v.eq_ignore_ascii_case("application/scim+json")
                || v.eq_ignore_ascii_case("application/json")
        }) || response
            .content_length()
            .is_some_and(|length| length > MAX_PAGE_BYTES as u64)
        {
            return Err(ScimError::Incomplete);
        }
        let mut bytes = Vec::new();
        while let Some(chunk) = response.chunk().await.map_err(|_| ScimError::Transport)? {
            if chunk.len() > MAX_PAGE_BYTES - bytes.len()
                || chunk.len() > MAX_OBSERVATION_BYTES - *received_bytes
            {
                return Err(ScimError::Incomplete);
            }
            bytes.extend_from_slice(&chunk);
            *received_bytes += chunk.len();
        }
        serde_json::from_slice(&bytes).map_err(|_| ScimError::Incomplete)
    }

    async fn list<T: DeserializeOwned>(
        &self,
        resource: &str,
        attributes: &str,
        received_bytes: &mut usize,
    ) -> Result<Vec<T>> {
        let mut resources = Vec::new();
        let mut total = None;
        for _ in 0..MAX_PAGES {
            let start = resources.len() + 1;
            let mut url = self.resource_url(resource)?;
            url.query_pairs_mut()
                .append_pair("startIndex", &start.to_string())
                .append_pair("count", &self.page_size.to_string())
                .append_pair("attributes", attributes);
            let page = self.page::<T>(url, received_bytes).await?;
            let records = page.resources.unwrap_or_default();
            let count = records.len();
            let partial = start > 1 || page.total_results > count;
            if !has_schema(&page.schemas, LIST_SCHEMA)
                || page.total_results > MAX_DIRECTORY_SUBJECTS
                || total.is_some_and(|previous| previous != page.total_results)
                || page.start_index.is_some_and(|index| index != start)
                || page.items_per_page.is_some_and(|length| length != count)
                || partial && (page.start_index.is_none() || page.items_per_page.is_none())
                || count > self.page_size
                || resources.len() + count > page.total_results
                || count == 0 && page.total_results != resources.len()
            {
                return Err(ScimError::Incomplete);
            }
            total = Some(page.total_results);
            resources.extend(records);
            if resources.len() == page.total_results {
                return Ok(resources);
            }
        }
        Err(ScimError::Incomplete)
    }

    async fn observe(&self, issuer: &str) -> Result<Observation> {
        let mut received_bytes = 0;
        let attributes = match self.subject_attribute {
            SubjectAttribute::Id => "schemas,id,active,groups",
            SubjectAttribute::ExternalId => "schemas,id,externalId,active,groups",
        };
        let users = self
            .list::<ScimUser>("Users", attributes, &mut received_bytes)
            .await?;
        let groups = self
            .list::<ScimGroup>("Groups", "schemas,id,members", &mut received_bytes)
            .await?;
        self.normalize(issuer, users, groups)
    }

    fn normalize(
        &self,
        issuer: &str,
        users: Vec<ScimUser>,
        groups: Vec<ScimGroup>,
    ) -> Result<Observation> {
        let mut observed_users = BTreeMap::new();
        let mut subjects = BTreeSet::new();
        let mut user_edges = 0usize;
        for user in users {
            if !has_schema(&user.schemas, USER_SCHEMA)
                || !opaque_id(&user.id)
                || user.groups.len() > MAX_GROUPS_PER_SUBJECT
            {
                return Err(ScimError::Incomplete);
            }
            let subject = match self.subject_attribute {
                SubjectAttribute::Id => user.id.clone(),
                SubjectAttribute::ExternalId => user.external_id.ok_or(ScimError::Incomplete)?,
            };
            let actor = actor_id(issuer, &subject).map_err(|_| ScimError::Incomplete)?;
            if !subjects.insert(actor) {
                return Err(ScimError::Incomplete);
            }
            let mut memberships = BTreeSet::new();
            for group in user.groups {
                self.check_reference(&group, "Groups")?;
                if group
                    .relation_type
                    .as_deref()
                    .is_some_and(|kind| !kind.eq_ignore_ascii_case("direct"))
                    || !memberships.insert(group.value)
                {
                    return Err(ScimError::Incomplete);
                }
            }
            user_edges += memberships.len();
            if user_edges > MAX_DIRECTORY_MEMBERSHIPS
                || observed_users
                    .insert(
                        user.id,
                        ObservedUser {
                            subject,
                            active: user.active,
                            groups: memberships,
                        },
                    )
                    .is_some()
            {
                return Err(ScimError::Incomplete);
            }
        }
        let mut observed_groups = BTreeMap::new();
        let mut group_edges = 0usize;
        for group in groups {
            if !has_schema(&group.schemas, GROUP_SCHEMA)
                || !opaque_id(&group.id)
                || observed_users.contains_key(&group.id)
            {
                return Err(ScimError::Incomplete);
            }
            let mut members = BTreeSet::new();
            for member in group.members {
                self.check_reference(&member, "Users")?;
                if member
                    .relation_type
                    .as_deref()
                    .is_some_and(|kind| !kind.eq_ignore_ascii_case("User"))
                    || !observed_users
                        .get(&member.value)
                        .is_some_and(|user| user.groups.contains(&group.id))
                    || !members.insert(member.value)
                {
                    // Unknown, nested, duplicated or one-sided membership
                    // is ambiguous and therefore cannot change authority.
                    return Err(ScimError::Incomplete);
                }
            }
            group_edges += members.len();
            if group_edges > MAX_DIRECTORY_MEMBERSHIPS
                || observed_groups.insert(group.id, members).is_some()
            {
                return Err(ScimError::Incomplete);
            }
        }
        // Every group-side edge has already been checked against its user.
        // Equality in cardinality proves there are no extra user-side edges.
        if user_edges != group_edges {
            return Err(ScimError::Incomplete);
        }
        Ok(Observation {
            users: observed_users,
            groups: observed_groups,
        })
    }
}

/// Read two complete, reciprocal Users/Groups observations over the approved
/// private TLS connection. Only then replace the exact directory generation
/// inside the existing policy transaction, using its pre-fetch status as CAS.
pub(crate) fn validate_config(config: &ScimConfig) -> Result<()> {
    Connector::new(config).map(|_| ())
}

pub async fn synchronize(
    root: &Path,
    store: &mut PolicyStore,
    config: ScimConfig,
) -> Result<ScimSyncResult> {
    let _lock = crate::connector_schedule::SyncLock::try_acquire(root)?.ok_or(ScimError::Busy)?;
    synchronize_guarded(store, config, None).await
}

pub(crate) async fn synchronize_guarded(
    store: &mut PolicyStore,
    config: ScimConfig,
    schedule: Option<&crate::connector_schedule::ScheduleFence>,
) -> Result<ScimSyncResult> {
    let connector = Connector::new(&config)?;
    let expected = store.directory_status(&config.tenant, &config.directory_id)?;
    let issuer_sha256 = format!("{:x}", Sha256::digest(config.issuer.as_bytes()));
    if !expected.enabled || expected.issuer_sha256 != issuer_sha256 {
        return Err(ScimError::AuthorizationChanged);
    }
    let generation = expected
        .generation
        .checked_add(1)
        .ok_or(ScimError::AuthorizationChanged)?;
    let observed_at = now_seconds()?;
    let valid_until = observed_at
        .checked_add(config.freshness_seconds)
        .ok_or(ScimError::InvalidConfiguration)?;
    let observation = tokio::time::timeout(Duration::from_secs(120), async {
        let first = connector.observe(&config.issuer).await?;
        let second = connector.observe(&config.issuer).await?;
        if first != second {
            return Err(ScimError::ObservationChanged);
        }
        Ok(second)
    })
    .await
    .map_err(|_| ScimError::Transport)??;
    let observed_users = observation.users.len();
    let inactive_users = observation
        .users
        .values()
        .filter(|user| !user.active)
        .count();
    let observed_groups = observation.groups.len();
    let observed_direct_memberships = observation.groups.values().map(BTreeSet::len).sum();
    let members = observation
        .users
        .into_values()
        .filter(|user| user.active)
        .map(|user| DirectoryMember {
            subject: user.subject,
            groups: user.groups.into_iter().collect(),
        })
        .collect();
    let snapshot = DirectorySnapshot {
        directory_id: config.directory_id,
        issuer: config.issuer,
        generation,
        observed_at,
        valid_until,
        complete: true,
        members,
    };
    let import =
        store.import_directory_observation(&config.tenant, &snapshot, &expected, schedule)?;
    Ok(ScimSyncResult {
        import,
        verified_observations: 2,
        observed_users,
        inactive_users,
        observed_groups,
        observed_direct_memberships,
    })
}
