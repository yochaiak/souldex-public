//! Same-origin browser shell and OAuth authorization-code routes. The
//! browser receives only a session cookie and CSRF token; the typed API uses
//! the verified access token internally, exactly as the bearer entry point.
use super::{response, App};
use axum::{
    extract::{RawQuery, State},
    http::{header, HeaderMap, HeaderValue, StatusCode},
    response::{IntoResponse, Response},
};
use serde_json::{json, Value};
use souldex_enterprise::{
    browser_auth::{BrowserAuth, BrowserError},
    gateway::GatewayError,
};

const INDEX: &str = include_str!("workspace/index.html");
const STYLES: &str = include_str!("workspace/workspace.css");
const SCRIPT: &str = include_str!("workspace/workspace.js");

pub(super) fn auth_error(error: BrowserError) -> GatewayError {
    match error {
        BrowserError::Invalid => GatewayError::Invalid,
        BrowserError::Unauthenticated => GatewayError::Unauthenticated,
        BrowserError::Denied => GatewayError::Forbidden,
        BrowserError::Unavailable => GatewayError::Unavailable,
    }
}
fn failure(error: GatewayError) -> Response {
    let mut reply = response::<Value>(Err(error));
    browser_headers(&mut reply);
    reply
}
fn browser(app: &App) -> Result<&BrowserAuth, GatewayError> {
    app.browser.as_deref().ok_or(GatewayError::Unavailable)
}

fn browser_headers(response: &mut Response) {
    let headers = response.headers_mut();
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    headers.insert(
        header::REFERRER_POLICY,
        HeaderValue::from_static("no-referrer"),
    );
    headers.insert(
        header::X_CONTENT_TYPE_OPTIONS,
        HeaderValue::from_static("nosniff"),
    );
    headers.insert(
        header::HeaderName::from_static("cross-origin-resource-policy"),
        HeaderValue::from_static("same-origin"),
    );
    headers.insert(header::X_FRAME_OPTIONS, HeaderValue::from_static("DENY"));
}
fn redirect(location: &str, cookies: &[&str]) -> Response {
    let Ok(location) = HeaderValue::from_str(location) else {
        return failure(GatewayError::Unavailable);
    };
    let mut reply = StatusCode::SEE_OTHER.into_response();
    reply.headers_mut().insert(header::LOCATION, location);
    for cookie in cookies {
        let Ok(value) = HeaderValue::from_str(cookie) else {
            return failure(GatewayError::Unavailable);
        };
        reply.headers_mut().append(header::SET_COOKIE, value);
    }
    browser_headers(&mut reply);
    reply
}

fn asset(
    app: &App,
    headers: &HeaderMap,
    content: &'static str,
    mime: &'static str,
    html: bool,
) -> Response {
    let browser = match browser(app) {
        Ok(browser) => browser,
        Err(error) => return failure(error),
    };
    if let Err(error) = browser.page_access(headers) {
        return failure(auth_error(error));
    }
    let mut reply = (StatusCode::OK, content).into_response();
    reply
        .headers_mut()
        .insert(header::CONTENT_TYPE, HeaderValue::from_static(mime));
    browser_headers(&mut reply);
    if html {
        // A same-origin browser form must retain its Origin header. The
        // authorization callback and redirects still use no-referrer.
        reply.headers_mut().insert(
            header::REFERRER_POLICY,
            HeaderValue::from_static("same-origin"),
        );
        // The authorization form posts to this service. Its only external
        // redirect target is the exact administrator-approved IdP origin.
        let policy=format!("default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; font-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self' {}",browser.authorization_origin());
        let Ok(policy) = HeaderValue::from_str(&policy) else {
            return failure(GatewayError::Unavailable);
        };
        reply
            .headers_mut()
            .insert(header::CONTENT_SECURITY_POLICY, policy);
    }
    reply
}
pub(super) async fn workspace(State(app): State<App>, headers: HeaderMap) -> Response {
    asset(&app, &headers, INDEX, "text/html; charset=utf-8", true)
}
pub(super) async fn stylesheet(State(app): State<App>, headers: HeaderMap) -> Response {
    asset(&app, &headers, STYLES, "text/css; charset=utf-8", false)
}
pub(super) async fn script(State(app): State<App>, headers: HeaderMap) -> Response {
    asset(
        &app,
        &headers,
        SCRIPT,
        "text/javascript; charset=utf-8",
        false,
    )
}

pub(super) async fn login(State(app): State<App>, headers: HeaderMap) -> Response {
    let browser = match browser(&app) {
        Ok(browser) => browser,
        Err(error) => return failure(error),
    };
    match browser.start_login(&headers) {
        Ok(login) => redirect(&login.redirect, &[&login.set_cookie]),
        Err(error) => failure(auth_error(error)),
    }
}
pub(super) async fn callback(
    State(app): State<App>,
    headers: HeaderMap,
    RawQuery(query): RawQuery,
) -> Response {
    let browser = match browser(&app) {
        Ok(browser) => browser,
        Err(error) => return failure(error),
    };
    let Some(query) = query else {
        return failure(GatewayError::Invalid);
    };
    // Bound in-flight authentication exchanges independently of the IdP's
    // behavior. The pending-state ledger also permits each code only once.
    let _permit = match app.requests.clone().try_acquire_owned() {
        Ok(permit) => permit,
        Err(_) => return failure(GatewayError::Unavailable),
    };
    match browser
        .finish_login(&headers, &query, |token, client| {
            app.gateway.authenticate_browser_token(token, client)
        })
        .await
    {
        Ok(login) => redirect(
            login.redirect,
            &[&login.session_cookie, &login.clear_pending_cookie],
        ),
        Err(error) => failure(auth_error(error)),
    }
}
pub(super) async fn session(State(app): State<App>, headers: HeaderMap) -> Response {
    let browser = match browser(&app) {
        Ok(browser) => browser,
        Err(error) => return failure(error),
    };
    let mut reply = response(browser.session_info(&headers).map_err(auth_error));
    browser_headers(&mut reply);
    reply
}
pub(super) async fn logout(State(app): State<App>, headers: HeaderMap) -> Response {
    let browser = match browser(&app) {
        Ok(browser) => browser,
        Err(error) => return failure(error),
    };
    match browser.logout(&headers) {
        Ok(logout) => {
            let mut reply = response(Ok(json!({"ok":true})));
            for cookie in [&logout.clear_session_cookie, &logout.clear_pending_cookie] {
                let Ok(value) = HeaderValue::from_str(cookie) else {
                    return failure(GatewayError::Unavailable);
                };
                reply.headers_mut().append(header::SET_COOKIE, value);
            }
            browser_headers(&mut reply);
            reply
        }
        Err(error) => failure(auth_error(error)),
    }
}
