//! Shared enterprise service primitives. Desktop IPC remains a single-user boundary.
pub mod admission;
pub mod approvals;
pub mod audit;
pub mod auth;
pub mod browser_auth;
mod connector_transport;
pub mod connector_schedule;
pub mod document_reader;
pub mod jsonl_schema;
pub mod finance_runner;
pub mod gateway;
pub mod data_runner;
#[path="../../data_python.rs"]
mod data_python;
pub mod identity;
pub mod identity_keys;
pub mod metrics;
pub mod model_planner;
pub mod pdf_reader;
pub mod record_runner;
pub mod runtime_probe;
pub mod schema_runner;
pub mod scim_directory;
pub mod source_objects;
pub mod source_connector;
mod saved_comparison;
pub mod spill;
#[cfg(test)]
mod policy_tests;
