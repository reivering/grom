use argon2::{
    Argon2,
    password_hash::{PasswordHash, PasswordHasher, PasswordVerifier, SaltString},
};
use axum::{
    Json,
    extract::{FromRequestParts, Path, Request, State},
    http::{HeaderMap, Method, StatusCode, header, request::Parts},
    middleware::Next,
    response::Response,
};
use serde::{Deserialize, Serialize};
use std::{sync::OnceLock, time::Duration};

use crate::{
    AppState,
    db::{AdminDbStats, AdminUser, AuthUser, already_set_up},
    error::AppError,
    limits::{Limits, too_many},
    secret,
    server::ClientAddress,
};

/// For new passwords. Ones set before this was raised keep working.
const MIN_PASSWORD: usize = 10;
/// In bytes: hashing takes longer the longer the password is.
const MAX_PASSWORD: usize = 1024;
const MAX_EMAIL: usize = 254;

#[derive(Serialize)]
pub struct AuthMeResponse {
    pub user: Option<AuthUser>,
    pub has_users: bool,
    /// The first account needs the code this server printed when it started.
    pub setup_code_required: bool,
}

#[derive(Deserialize)]
pub struct RegisterBody {
    pub name: String,
    pub email: String,
    pub password: String,
    pub setup_code: Option<String>,
}

#[derive(Deserialize)]
pub struct LoginBody {
    pub email: String,
    pub password: String,
}

#[derive(Serialize)]
pub struct AuthSuccessResponse {
    pub token: String,
    pub user: AuthUser,
}

/// Who a request is from. Only there behind `require_auth` or `require_media_auth`; without
/// one of them a handler that asks for it answers "sign in" to everybody.
#[derive(Clone)]
pub struct User(pub AuthUser);

impl<S: Send + Sync> FromRequestParts<S> for User {
    type Rejection = AppError;

    async fn from_request_parts(parts: &mut Parts, _: &S) -> Result<Self, AppError> {
        parts.extensions.get::<User>().cloned().ok_or_else(|| AppError::Unauthorized("Sign in required".into()))
    }
}

/// Like `User`, for the server's admin only.
pub struct Admin(pub AuthUser);

impl<S: Send + Sync> FromRequestParts<S> for Admin {
    type Rejection = AppError;

    async fn from_request_parts(parts: &mut Parts, state: &S) -> Result<Self, AppError> {
        let User(user) = User::from_request_parts(parts, state).await?;
        if !user.is_admin {
            return Err(AppError::Forbidden("Only the server admin can manage accounts".into()));
        }
        Ok(Self(user))
    }
}

/// The token a song or cover was asked for with, for the links inside a playlist.
#[derive(Clone)]
pub struct LinkToken(pub String);

fn expired() -> AppError {
    AppError::Unauthorized("Your session has expired. Sign in again.".into())
}

/// Every API route except login and first-run setup goes through this or the one below.
pub async fn require_auth(
    State(state): State<AppState>,
    mut req: Request,
    next: Next,
) -> Result<Response, AppError> {
    let token = extract_bearer_token(req.headers())
        .ok_or_else(|| AppError::Unauthorized("Sign in required".into()))?;
    let mut user = state.db.get_user_by_token(&token)?.ok_or_else(expired)?;
    // Somebody can take their time sending, and be signed out meanwhile. So first take in all of
    // it, then ask again.
    if !matches!(*req.method(), Method::GET | Method::HEAD) {
        let (parts, body) = req.into_parts();
        let body = axum::body::to_bytes(body, crate::IMPORT_BODY)
            .await
            .map_err(|_| AppError::BadRequest("Too much was sent, or not all of it arrived".into()))?;
        req = Request::from_parts(parts, body.into());
        user = state.db.get_user_by_token(&token)?.ok_or_else(expired)?;
    }
    req.extensions_mut().insert(User(user));
    Ok(next.run(req).await)
}

/// For songs and covers. `<audio>` and `<img>` can't send headers, so these also take a `token`
/// in the address: one from `media_token`, which is good for nothing else and only for a day.
/// Apps from before those existed still send their sign-in here.
pub async fn require_media_auth(
    State(state): State<AppState>,
    mut req: Request,
    next: Next,
) -> Result<Response, AppError> {
    let linked = req.uri().query().and_then(|q| {
        url::form_urlencoded::parse(q.as_bytes()).find(|(k, _)| k == "token").map(|(_, v)| v.into_owned())
    });
    let (token, user) = match (extract_bearer_token(req.headers()), linked) {
        (Some(token), _) => {
            let user = state.db.get_user_by_token(&token)?;
            (token, user)
        }
        (None, Some(token)) if token.starts_with("m_") => {
            let user = state.db.get_user_by_media_token(&token)?;
            (token, user)
        }
        (None, Some(token)) => {
            let user = state.db.get_user_by_token(&token)?;
            (token, user)
        }
        (None, None) => return Err(AppError::Unauthorized("Sign in required".into())),
    };
    let user = user.ok_or_else(expired)?;
    req.extensions_mut().insert(User(user));
    req.extensions_mut().insert(LinkToken(token));
    Ok(next.run(req).await)
}

pub fn extract_bearer_token(headers: &HeaderMap) -> Option<String> {
    let raw = headers.get(header::AUTHORIZATION)?.to_str().ok()?;
    raw.strip_prefix("Bearer ").map(|s| s.trim().to_string())
}

#[derive(Serialize)]
pub struct MediaTokenResponse {
    pub token: String,
    pub expires_at: i64,
}

/// A token for links to songs and covers, so the sign-in itself never ends up in an address.
pub async fn media_token(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<MediaTokenResponse>, AppError> {
    let session = extract_bearer_token(&headers).ok_or_else(expired)?;
    let (token, expires_at) = state.db.create_media_token(&session)?;
    Ok(Json(MediaTokenResponse { token, expires_at }))
}

/// Another website open in somebody's browser must not try passwords on a server that browser can
/// reach. Browsers say which page a request is from; apps and scripts outside one say nothing.
fn check_origin(state: &AppState, headers: &HeaderMap) -> Result<(), AppError> {
    let text = |name: &str| headers.get(name).and_then(|v| v.to_str().ok());
    let Some(origin) = text("origin") else { return Ok(()) };
    let host = origin.split_once("://").map_or(origin, |(_, host)| host);
    let own = |name: &str| text(name).is_some_and(|h| h.eq_ignore_ascii_case(host));
    if text("sec-fetch-site") == Some("same-origin")
        || own("host")
        || own("x-forwarded-host")
        || state.config.allowed_origins.iter().any(|o| o == origin)
    {
        return Ok(());
    }
    Err(AppError::Forbidden(format!(
        "This server doesn't accept sign-ins from {origin}. Its admin can allow that with GROM_ALLOWED_ORIGINS."
    )))
}

/// One try at a password. It counts against the limits from the start, so many at once don't get
/// past them, and is taken back if the password was right.
struct Attempt<'a> {
    limits: &'a Limits,
    pair: String,
    address: String,
    account: String,
}

impl<'a> Attempt<'a> {
    fn start(limits: &'a Limits, address: &str, account: &str) -> Result<Self, AppError> {
        let (address, account) = (address.to_string(), account.trim().to_lowercase());
        let pair = format!("{address} {account}");
        let full = |wait| too_many("Too many tries", wait);
        limits.login_pair.take(&pair).map_err(full)?;
        limits.login_address.take(&address).map_err(full)?;
        limits.login_account.take(&account).map_err(full)?;
        Ok(Self { limits, pair, address, account })
    }

    fn succeeded(self) {
        self.limits.login_pair.forget(&self.pair);
        self.limits.login_address.give_back(&self.address);
        self.limits.login_account.give_back(&self.account);
    }
}

/// Runs password work on its own thread, a few at a time.
async fn hashing<T: Send + 'static>(
    state: &AppState,
    work: impl FnOnce() -> Result<T, AppError> + Send + 'static,
) -> Result<T, AppError> {
    let wait = Duration::from_secs(10);
    let permit = tokio::time::timeout(wait, state.limits.hashing.clone().acquire_owned())
        .await
        .map_err(|_| too_many("Too many people are signing in", wait))?
        .map_err(|e| AppError::Internal(e.to_string()))?;
    tokio::task::spawn_blocking(move || {
        let _permit = permit;
        work()
    })
    .await
    .map_err(|e| AppError::Internal(format!("Password check failed: {e}")))?
}

fn hash_now(password: &str) -> Result<String, AppError> {
    let salt = secret::random::<16>().map_err(AppError::Internal)?;
    let salt = SaltString::encode_b64(&salt)
        .map_err(|e| AppError::Internal(format!("Salt generation failed: {e}")))?;
    Ok(Argon2::default()
        .hash_password(password.as_bytes(), &salt)
        .map_err(|e| AppError::Internal(format!("Password hashing failed: {e}")))?
        .to_string())
}

/// Takes as long without an account (`stored` is none) as with one, so nobody can tell from the
/// time which emails have accounts here.
async fn check_password(state: &AppState, password: String, stored: Option<String>) -> Result<bool, AppError> {
    static NOBODY: OnceLock<String> = OnceLock::new();
    hashing(state, move || {
        let nobody = match NOBODY.get() {
            Some(hash) => hash,
            None => {
                let hash = hash_now(&secret::code::<32>().map_err(AppError::Internal)?)?;
                NOBODY.get_or_init(|| hash)
            }
        };
        let real = stored.as_deref().and_then(|s| PasswordHash::new(s).ok());
        let is_real = real.is_some();
        let hash = match real {
            Some(hash) => hash,
            None => PasswordHash::new(nobody).map_err(|e| AppError::Internal(e.to_string()))?,
        };
        Ok(Argon2::default().verify_password(password.as_bytes(), &hash).is_ok() && is_real)
    })
    .await
}

async fn hash_password(state: &AppState, password: String) -> Result<String, AppError> {
    if password.chars().count() < MIN_PASSWORD {
        return Err(AppError::BadRequest(format!("Password must be at least {MIN_PASSWORD} characters")));
    }
    if password.len() > MAX_PASSWORD {
        return Err(AppError::BadRequest("That password is too long".into()));
    }
    hashing(state, move || hash_now(&password)).await
}

fn check_email(email: &str) -> Result<(), AppError> {
    if !email.contains('@') || !email.contains('.') || email.len() > MAX_EMAIL {
        return Err(AppError::BadRequest("Please enter a valid email address".into()));
    }
    Ok(())
}

pub async fn me(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<AuthMeResponse>, AppError> {
    let has_users = state.db.has_users()?;
    let user = match extract_bearer_token(&headers) {
        Some(token) => state.db.get_user_by_token(&token)?,
        None => None,
    };
    let setup_code_required = !has_users && state.setup_code.is_some();
    Ok(Json(AuthMeResponse { user, has_users, setup_code_required }))
}

/// Only the first account (the admin) can sign itself up; the admin adds everyone else.
pub async fn register(
    State(state): State<AppState>,
    ClientAddress(address): ClientAddress,
    headers: HeaderMap,
    Json(body): Json<RegisterBody>,
) -> Result<Json<AuthSuccessResponse>, AppError> {
    // Before anything that costs time.
    if state.db.has_users()? {
        return Err(already_set_up());
    }
    check_origin(&state, &headers)?;
    if let Some(code) = &state.setup_code {
        let attempt = Attempt::start(&state.limits, &address, "setup code")?;
        if !secret::same(&secret::read_code(body.setup_code.as_deref().unwrap_or_default()), code) {
            tracing::warn!("Wrong setup code from {address}");
            return Err(AppError::Forbidden(
                "Enter the setup code this server printed when it started. It's in the server's log.".into(),
            ));
        }
        attempt.succeeded();
    }
    let (name, email) = (body.name.trim().to_string(), body.email.trim().to_string());
    check_email(&email)?;
    let hash = hash_password(&state, body.password).await?;
    let user = state.db.create_user(&name, &email, &hash, true)?;
    let token = state.db.create_session(&user.id)?;
    Ok(Json(AuthSuccessResponse { token, user }))
}

pub async fn login(
    State(state): State<AppState>,
    ClientAddress(address): ClientAddress,
    headers: HeaderMap,
    Json(body): Json<LoginBody>,
) -> Result<Json<AuthSuccessResponse>, AppError> {
    check_origin(&state, &headers)?;
    let wrong = || AppError::Unauthorized("Invalid email or password".into());
    if body.password.len() > MAX_PASSWORD || body.email.len() > MAX_EMAIL {
        return Err(wrong());
    }
    let attempt = Attempt::start(&state.limits, &address, &body.email)?;
    let (user, stored) = state.db.get_user_with_hash_by_email(&body.email)?.unzip();
    let right = check_password(&state, body.password, stored).await?;
    let Some(user) = user.filter(|_| right) else {
        // Not the email: people type their password into the wrong box.
        tracing::warn!("Failed sign-in from {address}");
        return Err(wrong());
    };
    attempt.succeeded();
    let token = state.db.create_session(&user.id)?;
    Ok(Json(AuthSuccessResponse { token, user }))
}

pub async fn logout(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<StatusCode, AppError> {
    if let Some(token) = extract_bearer_token(&headers) {
        state.db.delete_session(&token)?;
    }
    Ok(StatusCode::NO_CONTENT)
}

pub async fn complete_onboarding(
    State(state): State<AppState>,
    User(user): User,
) -> Result<StatusCode, AppError> {
    state.db.complete_onboarding(&user.id)?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize)]
pub struct ChangeOwnPasswordBody {
    pub current_password: String,
    pub new_password: String,
}

#[derive(Serialize)]
pub struct ChangeOwnPasswordResponse {
    pub token: String,
}

pub async fn change_own_password(
    State(state): State<AppState>,
    ClientAddress(address): ClientAddress,
    User(user): User,
    Json(body): Json<ChangeOwnPasswordBody>,
) -> Result<Json<ChangeOwnPasswordResponse>, AppError> {
    let wrong = || AppError::Unauthorized("Current password is incorrect".into());
    if body.current_password.len() > MAX_PASSWORD {
        return Err(wrong());
    }
    let attempt = Attempt::start(&state.limits, &address, &user.email)?;
    let stored = state.db.get_user_with_hash_by_id(&user.id)?.map(|(_, hash)| hash);
    if !check_password(&state, body.current_password, stored).await? {
        tracing::warn!("Wrong current password from {address}");
        return Err(wrong());
    }
    attempt.succeeded();
    let hash = hash_password(&state, body.new_password).await?;
    state.db.set_password(&user.id, &hash)?;
    let token = state.db.create_session(&user.id)?;
    Ok(Json(ChangeOwnPasswordResponse { token }))
}

// ---------- account management (admin only) ----------

pub async fn list_users(
    State(state): State<AppState>,
    _: Admin,
) -> Result<Json<Vec<AdminUser>>, AppError> {
    Ok(Json(state.db.list_users()?))
}

#[derive(Deserialize)]
pub struct UpdateUserBody {
    pub name: Option<String>,
    pub email: Option<String>,
    pub is_admin: Option<bool>,
}

pub async fn update_user(
    State(state): State<AppState>,
    Admin(admin): Admin,
    Path(id): Path<String>,
    Json(body): Json<UpdateUserBody>,
) -> Result<Json<AuthUser>, AppError> {
    if let Some(email) = &body.email {
        check_email(email.trim())?;
    }
    if admin.id == id && body.is_admin == Some(false) {
        return Err(AppError::BadRequest(
            "You can't remove your own admin role".into(),
        ));
    }
    let Some(updated) = state.db.update_user(
        &id,
        body.name.as_deref(),
        body.email.as_deref(),
        body.is_admin,
    )?
    else {
        return Err(AppError::NotFound("No such account".into()));
    };
    Ok(Json(updated))
}

#[derive(Serialize)]
pub struct RevokeSessionsResponse {
    pub revoked: usize,
}

pub async fn revoke_user_sessions(
    State(state): State<AppState>,
    _: Admin,
    Path(id): Path<String>,
) -> Result<Json<RevokeSessionsResponse>, AppError> {
    let revoked = state.db.revoke_user_sessions(&id)?;
    Ok(Json(RevokeSessionsResponse { revoked }))
}

#[derive(Serialize)]
pub struct AdminOverviewResponse {
    pub version: &'static str,
    pub uptime_secs: u64,
    pub stats: AdminDbStats,
    pub stream_cache_entries: usize,
    pub discovery_cache_entries: usize,
    pub db_size_bytes: u64,
    pub db_path: String,
    pub ytdlp_path: String,
    pub stream_url_ttl_secs: u64,
    pub host: String,
    pub port: u16,
}

pub async fn admin_overview(
    State(state): State<AppState>,
    _: Admin,
) -> Result<Json<AdminOverviewResponse>, AppError> {
    let stats = state.db.admin_stats()?;
    let stream_cache_entries = state.stream_cache.read().await.len();
    let discovery_cache_entries = state.discovery_cache.read().await.len();
    let db_size_bytes = std::fs::metadata(&state.config.db_path)
        .map(|m| m.len())
        .unwrap_or(0);
    Ok(Json(AdminOverviewResponse {
        version: env!("CARGO_PKG_VERSION"),
        uptime_secs: state.started_at.elapsed().as_secs(),
        stats,
        stream_cache_entries,
        discovery_cache_entries,
        db_size_bytes,
        db_path: state.config.db_path.clone(),
        ytdlp_path: state.config.ytdlp_path.clone(),
        stream_url_ttl_secs: state.config.stream_url_ttl_secs,
        host: state.config.host.clone(),
        port: state.config.port,
    }))
}

#[derive(Serialize)]
pub struct ClearCacheResponse {
    pub stream_entries_cleared: usize,
    pub discovery_entries_cleared: usize,
    pub matches_cleared: usize,
    pub covers_cleared: usize,
}

pub async fn clear_caches(
    State(state): State<AppState>,
    _: Admin,
) -> Result<Json<ClearCacheResponse>, AppError> {
    let stream_entries_cleared = {
        let mut cache = state.stream_cache.write().await;
        let n = cache.len();
        cache.clear();
        n
    };
    let discovery_entries_cleared = {
        let mut cache = state.discovery_cache.write().await;
        let n = cache.len();
        cache.clear();
        n
    };
    let (matches_cleared, covers_cleared) = state.db.run(|db| db.clear_lookups()).await?;
    Ok(Json(ClearCacheResponse {
        stream_entries_cleared,
        discovery_entries_cleared,
        matches_cleared,
        covers_cleared,
    }))
}

pub async fn create_user(
    State(state): State<AppState>,
    _: Admin,
    Json(body): Json<RegisterBody>,
) -> Result<Json<AuthUser>, AppError> {
    let name = body.name.trim();
    let email = body.email.trim();
    check_email(email)?;
    let hash = hash_password(&state, body.password).await?;
    Ok(Json(state.db.create_user(name, email, &hash, false)?))
}

pub async fn delete_user(
    State(state): State<AppState>,
    Admin(admin): Admin,
    Path(id): Path<String>,
) -> Result<StatusCode, AppError> {
    if admin.id == id {
        return Err(AppError::BadRequest("You can't delete your own admin account".into()));
    }
    if !state.db.delete_user(&id)? {
        return Err(AppError::NotFound("No such account".into()));
    }
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize)]
pub struct PasswordBody {
    pub password: String,
}

pub async fn reset_password(
    State(state): State<AppState>,
    _: Admin,
    Path(id): Path<String>,
    Json(body): Json<PasswordBody>,
) -> Result<StatusCode, AppError> {
    let hash = hash_password(&state, body.password).await?;
    if !state.db.set_password(&id, &hash)? {
        return Err(AppError::NotFound("No such account".into()));
    }
    Ok(StatusCode::NO_CONTENT)
}
