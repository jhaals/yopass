//! Emailed one-time codes for restricted recipients: asking for a code, and
//! trading it for a short grant to open that one secret.

use super::{AppState, Key, auditor, db_unavailable, json_error, json_ok, no_store, read_json};
use crate::app::App;
use crate::codes::{self, Requested, Verified};
use crate::lifecycle::Kind;
use axum::extract::Request;
use axum::http::StatusCode;
use axum::http::header::{CONTENT_TYPE, SET_COOKIE};
use axum::response::{IntoResponse, Response};
use serde::Deserialize;
use serde_json::json;

/// Both bodies are one short field.
const BODY_LIMIT: u64 = 1024;

/// The same answer whether or not a code went out, so the address a secret is
/// restricted to cannot be probed.
const REQUESTED: &str = "If this address may open the secret, a code was sent to it";

fn events(kind: Kind) -> (&'static str, &'static str, &'static str) {
    match kind {
        Kind::Text => (
            "secret.code_requested",
            "secret.code_verified",
            "secret.code_failed",
        ),
        Kind::File => (
            "file.code_requested",
            "file.code_verified",
            "file.code_failed",
        ),
    }
}

/// Where the grant cookie is sent: the secret's own routes.
fn route(kind: Kind, key: &str) -> String {
    format!("/{}/{key}", kind.webhook_kind())
}

async fn body<T: for<'de> Deserialize<'de>>(
    app: &App,
    request: Request,
) -> Result<(axum::http::request::Parts, T), Response> {
    let (parts, body) = request.into_parts();
    // A cross-site form can only send form or plain-text bodies; JSON needs
    // a preflight that CORS decides on.
    let json = parts
        .headers
        .get(CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.split(';').next())
        .is_some_and(|v| v.trim().eq_ignore_ascii_case("application/json"));
    if !json {
        return Err(json_error(
            StatusCode::UNSUPPORTED_MEDIA_TYPE,
            "Content-Type must be application/json",
        ));
    }
    let value = read_json(app, body, BODY_LIMIT)
        .await
        .map_err(|error| error.response())?;
    Ok((parts, value))
}

async fn request_code(state: AppState, key: String, request: Request, kind: Kind) -> Response {
    #[derive(Deserialize)]
    struct Body {
        email: String,
    }
    let app = state.0;
    let (parts, Body { email }) = match body(&app, request).await {
        Ok(parsed) => parsed,
        Err(response) => return response,
    };
    let mut audit = auditor(&app, &parts, events(kind).0, None);
    audit.set_secret_id(&key);
    match codes::request(&app, kind, &key, &email).await {
        Requested::Sent => audit.success(Default::default()),
        Requested::NotEligible => audit.failure("not an eligible recipient"),
        Requested::RateLimited => audit.failure("too many codes requested"),
        // Not shown to the visitor: the answer must not depend on the address.
        Requested::MailUnavailable => audit.failure("code mail not sent"),
        Requested::DbUnavailable => audit.failure("database unavailable"),
    }
    no_store(
        (
            StatusCode::ACCEPTED,
            axum::Json(json!({ "message": REQUESTED })),
        )
            .into_response(),
    )
}

async fn verify_code(state: AppState, key: String, request: Request, kind: Kind) -> Response {
    #[derive(Deserialize)]
    struct Body {
        email: String,
        code: String,
    }
    let app = state.0;
    let (parts, Body { email, code }) = match body(&app, request).await {
        Ok(parsed) => parsed,
        Err(response) => return response,
    };
    let (_, verified_event, failed_event) = events(kind);
    let mut audit = auditor(&app, &parts, failed_event, None);
    audit.set_secret_id(&key);
    let email = match codes::verify(&app, kind, &key, &email, code.trim()).await {
        Verified::Granted(email) => email,
        Verified::Wrong => {
            audit.failure("wrong code");
            return json_error(StatusCode::FORBIDDEN, "Invalid or expired code");
        }
        Verified::NoCode => {
            audit.failure("no live code");
            return json_error(StatusCode::FORBIDDEN, "Invalid or expired code");
        }
        Verified::DbUnavailable => {
            audit.failure("database unavailable");
            return db_unavailable();
        }
    };
    let mut audit = audit.with_event(verified_event);
    audit.set_user(&email, "");
    let Some(cookie) = app.grant_cookie(&parts, &route(kind, &key), &kind.db_key(&key), &email)
    else {
        audit.failure("failed to seal grant");
        return json_error(StatusCode::INTERNAL_SERVER_ERROR, "Failed to verify code");
    };
    audit.success(Default::default());
    let mut response = no_store(json_ok(&json!({ "message": "Code accepted" })));
    response.headers_mut().append(SET_COOKIE, cookie);
    response
}

pub async fn request_secret_code(state: AppState, Key(key): Key, request: Request) -> Response {
    request_code(state, key, request, Kind::Text).await
}

pub async fn request_file_code(state: AppState, Key(key): Key, request: Request) -> Response {
    request_code(state, key, request, Kind::File).await
}

pub async fn verify_secret_code(state: AppState, Key(key): Key, request: Request) -> Response {
    verify_code(state, key, request, Kind::Text).await
}

pub async fn verify_file_code(state: AppState, Key(key): Key, request: Request) -> Response {
    verify_code(state, key, request, Kind::File).await
}
