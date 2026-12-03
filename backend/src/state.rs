use std::path::PathBuf;
use std::sync::Arc;

use sqlx::PgPool;

#[derive(Clone)]
pub struct AppState {
    pub db: PgPool,
    pub http: reqwest::Client,
    pub github_games: Arc<crate::github_games::GithubGames>,
    pub cfg: Arc<AppConfig>,
}

pub struct AppConfig {
    pub data_dir: PathBuf,
    pub frontend_dir: PathBuf,
    pub docs_dir: PathBuf,
    pub cookie_secure: bool,
}

impl AppState {
    pub fn games_dir(&self) -> PathBuf {
        self.cfg.data_dir.join("games")
    }

    pub fn covers_dir(&self) -> PathBuf {
        self.cfg.data_dir.join("covers")
    }
}
