//! The real HTTP handler on an in-memory database, for the CLI's integration
//! tests (`cli/tests/compat.rs`). Prints its address, then serves until killed.
use std::sync::Arc;
use tokio_util::sync::CancellationToken;
use yopass_server::app::{self, App, Settings};
use yopass_server::db::Database;
use yopass_server::db::memory::MemoryDb;
use yopass_server::files::database::DatabaseFileStore;
use yopass_server::serve::{Limits, serve};

#[tokio::main]
async fn main() {
    let db: Arc<dyn Database> = Arc::new(MemoryDb::new());
    let settings = Settings {
        asset_path: String::new(),
        max_length: 10 << 20,
        max_file_size: 10 << 20,
        argon2: std::env::args().any(|arg| arg == "--argon2"),
        ..Settings::default()
    };
    let files = Arc::new(DatabaseFileStore::new(db.clone()));
    let app = Arc::new(App::new(settings, db, Some(files)));
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    println!("{}", listener.local_addr().unwrap());
    serve(
        listener,
        app::router(app),
        None,
        Limits::default(),
        CancellationToken::new(),
    )
    .await;
}
