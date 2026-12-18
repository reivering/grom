use argon2::{
    Argon2,
    password_hash::{PasswordHash, PasswordHasher, PasswordVerifier, SaltString},
};
use uuid::Uuid;
use axum::{
    Json,
    extract::State,
    http::{HeaderMap, StatusCode, header},
};
use serde::{Deserialize, Serialize};

use crate::{AppState, db::AuthUser, error::AppError};

#[derive(Serialize)]
pub struct AuthMeResponse {
    pub user: Option<AuthUser>,
    pub has_users: bool,
}

#[derive(Deserialize)]
pub struct RegisterBody {
    pub name: String,
    pub email: String,
    pub password: String,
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

pub fn extract_bearer_token(headers: &HeaderMap) -> Option<String> {
    let raw = headers.get(header::AUTHORIZATION)?.to_str().ok()?;
    raw.strip_prefix("Bearer ").map(|s| s.trim().to_string())
}

pub fn resolve_user_id(state: &AppState, headers: &HeaderMap) -> Result<String, AppError> {
    if let Some(token) = extract_bearer_token(headers)
        && let Some(user) = state.db.get_user_by_token(&token)?
    {
        return Ok(user.id);
    }
    Ok("default".to_string())
}

pub async fn me(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<AuthMeResponse>, AppError> {
    let has_users = state.db.has_users()?;
    let user = if let Some(token) = extract_bearer_token(&headers) {
        state.db.get_user_by_token(&token)?
    } else {
        None
    };
    Ok(Json(AuthMeResponse { user, has_users }))
}

pub async fn register(
    State(state): State<AppState>,
    Json(body): Json<RegisterBody>,
) -> Result<Json<AuthSuccessResponse>, AppError> {
    let name = body.name.trim();
    let email = body.email.trim();
    if name.len() < 2 {
        return Err(AppError::BadRequest(
            "Please enter your name (at least 2 characters)".into(),
        ));
    }
    if !email.contains('@') || !email.contains('.') {
        return Err(AppError::BadRequest(
            "Please enter a valid email address".into(),
        ));
    }
    if body.password.len() < 6 {
        return Err(AppError::BadRequest(
            "Password must be at least 6 characters".into(),
        ));
    }

    let salt = SaltString::encode_b64(Uuid::new_v4().as_bytes())
        .map_err(|e| AppError::Internal(format!("Salt generation failed: {e}")))?;
    let hash = Argon2::default()
        .hash_password(body.password.as_bytes(), &salt)
        .map_err(|e| AppError::Internal(format!("Password hashing failed: {e}")))?
        .to_string();

    let user = state.db.create_user(name, email, &hash)?;
    let token = state.db.create_session(&user.id)?;

    Ok(Json(AuthSuccessResponse { token, user }))
}

pub async fn login(
    State(state): State<AppState>,
    Json(body): Json<LoginBody>,
) -> Result<Json<AuthSuccessResponse>, AppError> {
    let Some((user, stored_hash)) = state.db.get_user_with_hash_by_email(&body.email)? else {
        return Err(AppError::Unauthorized("Invalid email or password".into()));
    };

    let parsed = PasswordHash::new(&stored_hash)
        .map_err(|_| AppError::Internal("Stored password hash is invalid".into()))?;
    Argon2::default()
        .verify_password(body.password.as_bytes(), &parsed)
        .map_err(|_| AppError::Unauthorized("Invalid email or password".into()))?;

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
    headers: HeaderMap,
) -> Result<StatusCode, AppError> {
    let token = extract_bearer_token(&headers)
        .ok_or_else(|| AppError::Unauthorized("Sign in required".into()))?;
    let user = state
        .db
        .get_user_by_token(&token)?
        .ok_or_else(|| AppError::Unauthorized("Invalid session".into()))?;
    state.db.complete_onboarding(&user.id)?;
    Ok(StatusCode::NO_CONTENT)
}
